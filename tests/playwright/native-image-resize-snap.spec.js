/**
 * Native canvas — resizing an image snaps to other shapes and matches sizes.
 *
 * Regression: images resize aspect-locked, and resize snapping was skipped for
 * every aspect-locked drag, so an image never snapped while scaling. Making two
 * images the same size was guesswork.
 */

import { test, expect } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

let page

const swatch = (fill) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="${fill}"/></svg>`,
  )}`

async function setupTwoImages() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(150)
  return page.evaluate(async ({ srcA, srcB }) => {
    const { useCanvasStore } = await import('/src/canvas-engine/core/store.js')
    const store = useCanvasStore.getState()
    store.deleteShapes(Object.keys(store.shapes))
    store.setCamera({ x: 0, y: 0, z: 1 })
    const pageId = store.currentPageId
    const image = (x, y, w, h, src) => ({
      type: 'image',
      pageId,
      x,
      y,
      w,
      h,
      props: { src, alt: '', naturalW: 300, naturalH: 200 },
    })
    const a = store.addShape(image(100, 150, 240, 160, srcA))
    const b = store.addShape(image(500, 150, 150, 100, srcB))
    store.setSelection([b])
    return { a, b }
  }, { srcA: swatch('#F2A65A'), srcB: swatch('#5A8DF2') })
}

const shapeBox = (id) =>
  page.evaluate((sid) => {
    const s = window.__canvasStore().shapes[sid]
    return { x: s.x, y: s.y, w: s.w, h: s.h }
  }, id)

async function grabCorner() {
  const handle = page.locator('[data-resize-anchor="se"]')
  await expect(handle).toBeVisible()
  const hb = await handle.boundingBox()
  const start = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  return start
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto('/canvas-bench', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForTimeout(300)
})

test.afterAll(async () => {
  await page.close()
})

test('dragging an image corner near another image width ends exactly the same size', async () => {
  const { a, b } = await setupTwoImages()
  const start = await grabCorner()
  // Diagonal drag to ~236 × 157 — inside the 8px snap threshold of 240 × 160.
  await page.mouse.move(start.x + 43, start.y + 29, { steps: 4 })
  await page.mouse.move(start.x + 86, start.y + 57, { steps: 4 })

  await expect(page.locator('[data-snap-guide="size"]').first()).toBeVisible()
  await expect(page.locator('[data-snap-guide]')).not.toHaveCount(0)

  await page.mouse.up()

  const target = await shapeBox(a)
  const resized = await shapeBox(b)
  expect(resized.w).toBeCloseTo(target.w, 6)
  expect(resized.h).toBeCloseTo(target.h, 6)
  expect(resized.w / resized.h).toBeCloseTo(1.5, 6)
  expect(resized.x).toBe(500)
  expect(resized.y).toBe(150)

  await expect(page.locator('[data-snap-guide]')).toHaveCount(0)
})

test('holding Ctrl/Cmd while resizing turns snapping off', async () => {
  const { a, b } = await setupTwoImages()
  const start = await grabCorner()
  await page.keyboard.down('Control')
  await page.mouse.move(start.x + 43, start.y + 29, { steps: 4 })
  await page.mouse.move(start.x + 86, start.y + 57, { steps: 4 })

  await expect(page.locator('[data-snap-guide]')).toHaveCount(0)

  await page.mouse.up()
  await page.keyboard.up('Control')

  const target = await shapeBox(a)
  const resized = await shapeBox(b)
  expect(Math.abs(resized.w - target.w)).toBeGreaterThan(1)
  expect(resized.w / resized.h).toBeCloseTo(1.5, 6)
})
