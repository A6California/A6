/**
 * Canvas ink lands exactly where it was drawn (docs/ARCHITECTURE.md → Canvas ink).
 *
 * Pen, highlighter, and the pieces the pixel eraser leaves behind must stay on
 * the line the pointer drew. Layout rules (snapping, guides) belong to moving
 * and editing, never to the first mark.
 *
 * The bug this guards: the committed stroke's <svg> was inline, so it sat on
 * the text baseline of its box. A flat stroke's box is only a few px tall, so
 * the ink dropped ~15px the moment the pen lifted. Slanted strokes hid it.
 *
 * Run: npx playwright test tests/playwright/native-draw-flat-stroke-offset.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

async function emptyCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes || {}))
  })
  await page.waitForTimeout(150)
  const root = await page.locator('.nce-root').boundingBox()
  return { x: root.x + root.width / 2, y: root.y + root.height / 2 }
}

async function stroke(tool, from, to) {
  await page.evaluate((t) => window.__canvasStore().setCurrentTool(t), tool)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 16 })
  await page.mouse.up()
  await page.waitForTimeout(250)
}

/** Vertical middle of each committed ink path, in screen px. */
function inkMiddles() {
  return page.evaluate(() => [...document.querySelectorAll('[data-type="draw"] path')].map((el) => {
    const r = el.getBoundingClientRect()
    return (r.top + r.bottom) / 2
  }))
}

for (const tool of ['draw', 'highlight']) {
  test(`${tool}: a horizontal stroke stays on the line the pointer drew`, async () => {
    const c = await emptyCanvas()
    await stroke(tool, { x: c.x - 120, y: c.y }, { x: c.x + 120, y: c.y })
    const middles = await inkMiddles()
    expect(middles).toHaveLength(1)
    expect(Math.abs(middles[0] - c.y)).toBeLessThan(2)
  })
}

test('eraser: the pieces left after erasing a flat stroke stay on its line', async () => {
  const c = await emptyCanvas()
  await stroke('draw', { x: c.x - 120, y: c.y }, { x: c.x + 120, y: c.y })
  await stroke('eraser', { x: c.x, y: c.y - 30 }, { x: c.x, y: c.y + 30 })
  const middles = await inkMiddles()
  expect(middles.length).toBeGreaterThanOrEqual(2)
  for (const m of middles) expect(Math.abs(m - c.y)).toBeLessThan(2)
})

for (const size of [{ w: 240, h: 1 }, { w: 240, h: 6 }, { w: 1, h: 240 }]) {
  test(`${size.w}×${size.h} ink renders from its box's top-left`, async () => {
    const { dx, dy } = await page.evaluate(async (s) => {
      const store = window.__canvasStore()
      store.deleteShapes(Object.keys(store.shapes || {}))
      store.addShape({
        id: 'ink',
        type: 'draw',
        pageId: store.currentPageId,
        parentId: null,
        rotation: 0,
        x: 100, y: 100, w: s.w, h: s.h,
        props: {
          tool: 'draw',
          points: [{ x: 0, y: 0, pressure: 0.5 }, { x: s.w, y: s.h, pressure: 0.5 }],
        },
      })
      await new Promise(r => setTimeout(r, 250))
      const box = document.querySelector('[data-id="ink"]').getBoundingClientRect()
      const svg = document.querySelector('[data-id="ink"] svg').getBoundingClientRect()
      return { dx: svg.left - box.left, dy: svg.top - box.top }
    }, size)
    expect(Math.abs(dx)).toBeLessThan(0.5)
    expect(Math.abs(dy)).toBeLessThan(0.5)
  })
}
