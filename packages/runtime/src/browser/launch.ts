import { chromium, type Page, type BrowserContext, type ElementHandle } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fail, type Act, type LinuxConfig, type Observation } from '@rb/protocol'
import { mkdir, writeFile } from 'node:fs/promises'
import type { Display } from './display.ts'

export async function launch(dir: string, config: LinuxConfig, screen: Display) {
  // Never offer to save the lab login in a newly created remote profile.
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
    serviceWorkers: 'block',
    timeout: 25000,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  try {
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      return config.origins.includes(url.origin) && !url.username && !url.password
        ? route.continue()
        : route.abort('blockedbyclient')
    })
    await ctx.routeWebSocket('**/*', (ws) => ws.close())
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    for (const extra of ctx.pages().slice(1)) await extra.close()
    // M1 deliberately owns one tab; never implicitly follow a new popup.
    ctx.on('page', (other) => {
      if (other !== page) void other.close().catch(() => {})
    })
    if (page.url() !== 'about:blank') await page.goto('about:blank')
    return new Browser(ctx, page, config.origins)
  } catch (error) {
    await ctx.close()
    throw error
  }
}

export class Browser {
  readonly instanceId = randomUUID()
  readonly tabId = randomUUID()
  revision = 0
  private snapshotId?: string
  private handles = new Map<string, ElementHandle>()
  constructor(
    readonly context: BrowserContext,
    private page: Page,
    private origins: string[],
  ) {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) this.invalidate()
    })
    page.setDefaultTimeout(2500)
  }
  invalidate() {
    this.revision++
    this.snapshotId = undefined
    for (const el of this.handles.values()) void el.dispose().catch(() => {})
    this.handles.clear()
  }
  private currentOrigin() {
    const origin = new URL(this.page.url()).origin
    if (!this.origins.includes(origin)) fail('DENIED')
    return origin
  }
  async open(url: string) {
    if (!this.origins.includes(new URL(url).origin)) fail('DENIED')
    this.invalidate()
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 })
    this.currentOrigin()
  }
  async observe(signal: AbortSignal): Promise<Observation> {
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
    this.currentOrigin()
    await this.page.keyboard.insertText(text)
  }
  async close() {
    this.invalidate()
    await this.context.close()
  }
}
