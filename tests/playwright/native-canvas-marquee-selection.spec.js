/**
 * Native canvas — marquee selection across viewport panning.
 *
 * Regression: PDF-imported page images were removed from the live selection when
 * Amanda scroll-panned the canvas while still dragging a marquee and the images
 * moved out of view.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const IMAGE_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
}

async function selectedIds() {
  return page.evaluate(() => [...window.__canvasStore().selectedIds].sort())
}

test('marquee selection keeps already-selected images while scroll-panning', async () => {
  await resetCanvas()
  await page.evaluate((src) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({ id: 'pdf-page-1', type: 'image', x: 100, y: 100, w: 100, h: 100, props: { src } })
    store.addShape({ id: 'pdf-page-2', type: 'image', x: 240, y: 100, w: 100, h: 100, props: { src } })
    store.addShape({ id: 'pdf-page-3', type: 'image', x: 700, y: 100, w: 100, h: 100, props: { src } })
  }, IMAGE_SRC)

  const box = await page.locator('.nce-root').boundingBox()
  const sx = box.x
  const sy = box.y

  await page.mouse.move(sx + 80, sy + 80)
  await page.mouse.down()
  await page.mouse.move(sx + 330, sy + 220)
  await expect.poll(selectedIds).toEqual(['pdf-page-1', 'pdf-page-2'])

  await page.mouse.wheel(450, 0)

  // Selection must update from the wheel-pan itself, without waiting for a
  // follow-up pointermove to refresh camera-derived coordinates.
  await expect.poll(selectedIds).toEqual(['pdf-page-1', 'pdf-page-2', 'pdf-page-3'])
  await page.mouse.up()
})
