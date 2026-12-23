import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
declare const DSH_TEST_URL: string

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, locale: 'en-US' })
  page.setDefaultTimeout(9000)
  let direct = 0,
    errors = 0
  page.on('request', (req) => {
    if (new URL(req.url()).port === '18321') direct++
  })
  page.on('pageerror', () => errors++)
  await page.goto(DSH_TEST_URL).catch(() => {
    throw Error('DSH lab URL unavailable')
  })
  await page.waitForTimeout(2800)
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  for (const title of ['Continue', 'Close', 'Open right sidebar']) {
    if (await button(title).isVisible()) {
      await button(title).click()
      await page.waitForTimeout(600)
    }
  }
  await page.getByText('远程浏览器', { exact: true }).first().click()
  const panel = page.locator('.rb-shell')
  await panel.getByText('连接 VPS', { exact: true }).click()
  await panel.getByText('我来接管', { exact: true }).click()
  const canvas = panel.locator('canvas').first()
  await canvas.waitFor({ state: 'visible' })
  await page.waitForFunction(() => {
    const c = document.querySelector<HTMLCanvasElement>('.rb-shell canvas')
    return c && c.width > 400 && c.width < 1000 && c.height > 400
  })
  await page.waitForTimeout(800)
  // Focus explicitly even if Chromium has not yet autofocused the first field on startup.
  const [width, height] = await canvas.evaluate(
    (el) => [(el as HTMLCanvasElement).width, (el as HTMLCanvasElement).height] as const,
  )
  await canvas.click({ position: { x: width / 8 + 100, y: height / 10 + 195 } })
  await page.waitForTimeout(300)
  await panel.getByText('中文输入', { exact: true }).click()
  await panel.locator('input').fill('交接测试')
  await panel.getByText('发送', { exact: true }).click()
  await page.waitForTimeout(700)
  await canvas.focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1000)
  // Verify that a wheel event changes actual remote pixels below the Chromium toolbar.
  const pixels = () =>
    canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement
      const data = c.getContext('2d')!.getImageData(0, 140, c.width, c.height - 150).data
      let n = 0
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 140) n++
      return n
    })
  const start = await pixels()
  await canvas.hover()
  await page.mouse.wheel(0, 700)
  await page.waitForTimeout(850)
  assert(Math.abs(start - (await pixels())) > 100, 'remote scrolling failed')
  await page.mouse.wheel(0, -900)
  await page.waitForTimeout(850)
  await panel.getByText('交还 DSH').click()
  await panel.getByText('DSH 操作中').waitFor()
  await canvas.waitFor({ state: 'visible' })
  await page.waitForTimeout(1000)
  const png = await page.screenshot()
  await panel.getByText('断开', { exact: true }).click()
  await panel.getByText('连接 VPS', { exact: true }).waitFor()
  assert.equal(direct, 0)
  assert.equal(errors, 0)
  process.stdout.write(png)
} finally {
  await browser.close()
}
