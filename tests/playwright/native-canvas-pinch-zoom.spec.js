/**
 * Native Canvas — trackpad pinch zoom (ctrl+wheel).
 *
 * Browsers synthesize trackpad pinch as wheel events with ctrlKey.
 * Locks: rapid pinch accumulates (not laggy one-step), and the page point
 * under the cursor stays put so you can zoom into what you're aiming at.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(200)
}

async function readCameraAndFocus(sx, sy) {
  return page.evaluate(({ sx, sy }) => {
    const store = window.__canvasStore()
    const root = document.querySelector('.nce-root')
    const rect = root.getBoundingClientRect()
    const ox = sx - rect.left
    const oy = sy - rect.top
    const { x, y, z } = store.camera
    return {
      z,
      pageX: ox / z - x,
      pageY: oy / z - y,
    }
  }, { sx, sy })
}

/**
 * Wait until the smooth zoom has landed: the camera is the same for 5 drawn
 * frames. Counted in frames, not milliseconds: the zoom moves once per frame,
 * so on a slow machine two reads close in time can fall in the same frame.
 */
async function waitForZoomSettle() {
  await page.waitForFunction(() => {
    const { x, y, z } = window.__canvasStore().camera
    const now = `${x},${y},${z}`
    const seen = window.__zoomSettle
    window.__zoomSettle = { now, frames: seen?.now === now ? seen.frames + 1 : 0 }
    if (window.__zoomSettle.frames < 5) return false
    delete window.__zoomSettle
    return true
  }, null, { polling: 'raf', timeout: 10_000 })
}

async function dispatchPinch(sx, sy, deltaY, count) {
  await page.evaluate(({ sx, sy, deltaY, count }) => {
    const root = document.querySelector('.nce-root')
    for (let i = 0; i < count; i++) {
      root.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: sx,
        clientY: sy,
        deltaY,
        deltaMode: 0,
        ctrlKey: true,
      }))
    }
  }, { sx, sy, deltaY, count })
}

test('ctrl+wheel pinch zooms in quickly toward the cursor', async () => {
  await resetCanvas()
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  const sx = box.x + box.width * 0.4
  const sy = box.y + box.height * 0.35

  await page.mouse.move(sx, sy)
  const before = await readCameraAndFocus(sx, sy)

  // Playwright's mouse.wheel cannot set ctrlKey — dispatch real pinch WheelEvents.
  await dispatchPinch(sx, sy, -40, 12)
  await waitForZoomSettle()

  const after = await readCameraAndFocus(sx, sy)

  expect(after.z).toBeGreaterThan(before.z * 1.8)
  expect(after.pageX).toBeCloseTo(before.pageX, 1)
  expect(after.pageY).toBeCloseTo(before.pageY, 1)
})

test('ctrl+wheel pinch zooms out from the cursor', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 20, y: 20, z: 2.5 })
  })
  await page.waitForTimeout(50)

  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  const sx = box.x + box.width * 0.55
  const sy = box.y + box.height * 0.45
  const before = await readCameraAndFocus(sx, sy)

  await dispatchPinch(sx, sy, 40, 10)
  await waitForZoomSettle()

  const after = await readCameraAndFocus(sx, sy)

  expect(after.z).toBeLessThan(before.z * 0.7)
  expect(after.pageX).toBeCloseTo(before.pageX, 1)
  expect(after.pageY).toBeCloseTo(before.pageY, 1)
})
