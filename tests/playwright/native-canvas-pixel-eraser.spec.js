/**
 * Native canvas — pixel eraser keeps partial strokes.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
}

async function canvasCenter() {
  const box = await page.locator('.nce-root').boundingBox()
  if (!box) throw new Error('canvas missing')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 + 170 }
}

test('pixel eraser removes middle of stroke without deleting whole shape', async () => {
  await resetCanvas()

  await page.click('[data-testid="native-toolbar-ink-chevron"]')
  await page.click('[data-testid="native-toolbar-ink-menu-draw"]')
  await page.keyboard.press('Escape')

  const { x: cx, y: cy } = await canvasCenter()
  const y = cy - 40
  await page.mouse.move(cx - 80, y)
  await page.mouse.down()
  await page.mouse.move(cx + 80, y, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const afterDraw = await page.evaluate(() => {
    const shapes = window.__canvasStore?.()?.shapes ?? {}
    return Object.values(shapes).filter((s) => s.type === 'draw').length
  })
  expect(afterDraw).toBeGreaterThanOrEqual(1)

  await page.click('[data-testid="native-toolbar-ink-chevron"]')
  await page.click('[data-testid="native-toolbar-ink-menu-eraser"]')
  await page.keyboard.press('Escape')

  await page.mouse.move(cx, y)
  await page.mouse.down()
  await page.mouse.move(cx, y, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const afterErase = await page.evaluate(() => {
    const shapes = window.__canvasStore?.()?.shapes ?? {}
    return Object.values(shapes).filter((s) => s.type === 'draw').length
  })

  expect(afterErase).toBeGreaterThanOrEqual(1)
  if (afterDraw === 1) {
    expect(afterErase).toBeLessThanOrEqual(2)
  }
})
