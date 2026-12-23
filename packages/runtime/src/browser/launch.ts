import { chromium, type Page, type Frame, type BrowserContext, type ElementHandle } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fail, webUrl, type Act, type LinuxConfig, type Observation } from '@rb/protocol'
import { mkdir, writeFile } from 'node:fs/promises'
import type { Display } from './display.ts'

export function canBrowse(raw: string, origins: LinuxConfig['origins']) {
  const url = webUrl(raw)
  return !!url && (origins === 'web' || origins.includes(url.origin))
}

export async function launch(dir: string, config: LinuxConfig, screen: Display) {
  // Never offer to save credentials in a newly created remote profile.
  const profile = join(dir, 'profile')
  await mkdir(join(profile, 'Default'), { recursive: true, mode: 0o700 })
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
    }),
    { flag: 'wx', mode: 0o600 },
  ).catch((err) => {
    if (err.code !== 'EEXIST') throw err
  })
  const ctx = await chromium.launchPersistentContext(join(dir, 'profile'), {
    headless: false,
    chromiumSandbox: true,
    executablePath: config.executablePath,
    env: screen.env as Record<string, string>,
    viewport: null,
    acceptDownloads: false,
    args: ['--start-maximized', '--no-first-run', '--disable-session-crashed-bubble'],
    serviceWorkers: config.origins === 'web' ? 'allow' : 'block',
    ignoreDefaultArgs: config.origins === 'web' ? ['--disable-popup-blocking'] : undefined,
    timeout: 25000,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  try {
    const origins = config.origins
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    if (origins !== 'web') {
      // Only the explicit lab policy intercepts requests and enforces one tab.
      await ctx.route('**/*', (route) =>
        canBrowse(route.request().url(), origins) ? route.continue() : route.abort('blockedbyclient'),
      )
      await ctx.routeWebSocket('**/*', (ws) => ws.close())
      for (const extra of ctx.pages().slice(1)) await extra.close()
      ctx.on('page', (other) => {
        if (other !== page) void other.close().catch(() => {})
      })
    }
    if (page.url() !== 'about:blank') await page.goto('about:blank')
    return new Browser(ctx, page, config.origins)
  } catch (error) {
    await ctx.close()
    throw error
  }
}

export class Browser {
  readonly instanceId = randomUUID()
  tabId = randomUUID()
  revision = 0
  private snapshotId?: string
  private handles = new Map<string, ElementHandle>()
  constructor(
    readonly context: BrowserContext,
    private page: Page,
    private origins: LinuxConfig['origins'],
  ) {
    this.bind(page)
  }
  private navigated = (frame: Frame) => {
    if (frame === this.page.mainFrame()) this.invalidate()
  }
  private bind(page: Page) {
    this.page.off('framenavigated', this.navigated)
    this.page = page
    page.on('framenavigated', this.navigated)
    page.setDefaultTimeout(2500)
  }
  // Never silently retarget an AI action to a popup. Only a human handback
  // can make another tab the target, after remote input has stopped.
  private async focused(page: Page) {
    // Playwright emulates focus on every page. Ask Chromium for real focus
    // in an isolated world so page scripts cannot override hasFocus().
    const session = await this.context.newCDPSession(page)
    try {
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
      const { frameTree } = await session.send('Page.getFrameTree')
      const { executionContextId } = await session.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'dsh-browser-inside-focus',
      })
      const { result } = await session.send('Runtime.evaluate', {
        contextId: executionContextId,
        expression: 'document.hasFocus()',
        timeout: 1000,
      })
      return result.value === true
    } finally {
      await session.detach().catch(() => {})
    }
  }
  private async foreground() {
    const pages = this.context.pages()
    if (pages.length === 1) return pages[0]!
    const focused = await Promise.all(pages.map((page) => this.focused(page)))
    const current = pages.filter((_, i) => focused[i])
    if (current.length === 1) return current[0]!
    fail('STALE_TARGET')
  }
  async handback() {
    const page = await this.foreground()
    if (page !== this.page) {
      this.bind(page)
      this.tabId = randomUUID()
      this.invalidate()
    }
  }
  private async checkTab() {
    if (this.origins === 'web' && (await this.foreground()) !== this.page) fail('STALE_TARGET')
  }
  invalidate() {
    this.revision++
    this.snapshotId = undefined
    for (const el of this.handles.values()) void el.dispose().catch(() => {})
    this.handles.clear()
  }
  private currentOrigin(page = this.page) {
    if (!canBrowse(page.url(), this.origins)) fail('DENIED')
    return new URL(page.url()).origin
  }
  async open(url: string) {
    if (!canBrowse(url, this.origins)) fail('DENIED')
    await this.checkTab()
    this.invalidate()
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 })
    this.currentOrigin()
  }
  async observe(signal: AbortSignal): Promise<Observation> {
    await this.checkTab()
    const origin = this.currentOrigin()
    this.invalidate()
    const rev = this.revision
    const controls: Observation['controls'] = []
    const handles = await this.page.$$(
      'button,a[href],input:not([type=hidden]),textarea,select,[role=button]',
    )
    const keep = new Set<ElementHandle>()
    try {
      for (const el of handles.slice(0, 50)) {
        if (signal.aborted) fail('CANCELLED')
        if (!(await el.isVisible())) continue
        const info = await el.evaluate((e) => ({
          role: (e.getAttribute('role') || e.tagName.toLowerCase()).slice(0, 32),
          label: (
            e.getAttribute('aria-label') ||
            e.getAttribute('placeholder') ||
            (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? '' : e.textContent) ||
            ''
          )
            .trim()
            .slice(0, 150),
        }))
        const ref = 'e' + controls.length
        controls.push({ ref, ...info })
        keep.add(el)
      }
      const data = await this.page.evaluate(() => {
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        let text = ''
        for (let n = walk.nextNode(); n && text.length < 5000; n = walk.nextNode()) {
          const p = n.parentElement
          if (
            !p ||
            p.closest(
              'input,textarea,script,style,select,[contenteditable],noscript,[hidden],[aria-hidden=true]',
            ) ||
            !p.getClientRects().length
          )
            continue
          text += ' ' + (n.textContent || '').trim()
        }
        return { text: text.trim().slice(0, 5000), title: document.title.slice(0, 256) }
      })
      if (rev !== this.revision || origin !== this.currentOrigin() || signal.aborted) fail('STALE_TARGET')
      Array.from(keep).forEach((el, i) => this.handles.set('e' + i, el))
      this.snapshotId = randomUUID()
      return { origin, ...data, snapshotId: this.snapshotId, controls }
    } finally {
      for (const el of handles) if (!this.snapshotId || !keep.has(el)) void el.dispose().catch(() => {})
    }
  }
  async act(act: Act, signal: AbortSignal) {
    await this.checkTab()
    this.currentOrigin()
    const el = this.handles.get(act.ref)
    if (!el || act.snapshotId !== this.snapshotId) fail('STALE_SNAPSHOT')
    const rev = this.revision
    try {
      const blocked = await el.evaluate(
        (e) =>
          !!(e as Element).closest(
            'input[type=password],input[type=file],[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]',
          ),
      )
      if (blocked) fail('DENIED')
      if (!(await el.isVisible()) || !(await el.isEnabled())) fail('STALE_SNAPSHOT')
      if (signal.aborted || rev !== this.revision) fail('CANCELLED')
      // No auto-waiting locator retries that could dispatch after a takeover.
      if (act.action === 'click') await el.click({ timeout: 800, noWaitAfter: true })
      else await el.fill(act.value, { timeout: 800 })
    } finally {
      this.invalidate()
    }
  }
  async insert(text: string) {
    const page = await this.foreground()
    this.currentOrigin(page)
    await page.keyboard.insertText(text)
  }
  async close() {
    this.invalidate()
    await this.context.close()
  }
}
