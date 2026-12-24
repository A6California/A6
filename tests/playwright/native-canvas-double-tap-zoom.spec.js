/**
 * Native Canvas — empty double-click/tap meaningful zoom-in.
 *
 * Empty canvas: jump to next stop (25% → 100% → 200%) toward the tap.
 * At/above 200%: no-op. Shapes: double-click still enters edit.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const NOTE_ID = 'bench-note-yellow'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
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

/** Wait until camera animation has landed (z stable across samples). */
async function waitForZoomSettle() {
  let last = null
  for (let i = 0; i < 40; i++) {
    const z = await page.evaluate(() => window.__canvasStore().camera.z)
    if (last != null && Math.abs(z - last) < 1e-4) return
    last = z
    await page.waitForTimeout(25)
  }
}

/** Safe empty area below fixtures — page ~(700, 600) per bench conventions. */
async function emptyCanvasScreenPoint() {
  const box = await page.locator('.nce-root').boundingBox()
  return {
    sx: box.x + box.width / 2,
    sy: box.y + box.height / 2 + 170,
  }
}

test('double-click empty canvas jumps to next meaningful zoom stop toward cursor', async () => {
  await resetCanvas()
  // Start below 25% — first stop is 25%.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.11 })
  })
  await page.waitForTimeout(50)

  const { sx, sy } = await emptyCanvasScreenPoint()
  const before = await readCameraAndFocus(sx, sy)
  expect(before.z).toBeCloseTo(0.11, 3)

  await page.mouse.dblclick(sx, sy)
  await waitForZoomSettle()

  const after = await readCameraAndFocus(sx, sy)
  expect(after.z).toBeCloseTo(0.25, 2)
  expect(after.pageX).toBeCloseTo(before.pageX, 1)
  expect(after.pageY).toBeCloseTo(before.pageY, 1)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
})

test('double-click from mid zoom jumps to 100%, then 200%, then no-ops', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.43 })
  })
  await page.waitForTimeout(50)

  const { sx, sy } = await emptyCanvasScreenPoint()

  await page.mouse.dblclick(sx, sy)
  await waitForZoomSettle()
  expect(await page.evaluate(() => window.__canvasStore().camera.z)).toBeCloseTo(1, 2)

  await page.mouse.dblclick(sx, sy)
  await waitForZoomSettle()
  expect(await page.evaluate(() => window.__canvasStore().camera.z)).toBeCloseTo(2, 2)

  const atCap = await readCameraAndFocus(sx, sy)
  await page.mouse.dblclick(sx, sy)
  await page.waitForTimeout(400)
  const still = await readCameraAndFocus(sx, sy)
  expect(still.z).toBeCloseTo(atCap.z, 3)
  expect(still.pageX).toBeCloseTo(atCap.pageX, 1)
  expect(still.pageY).toBeCloseTo(atCap.pageY, 1)
})

test('double-click note still enters edit (no zoom steal)', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    window.__canvasStore().setCurrentTool('select')
  })

  const zBefore = await page.evaluate(() => window.__canvasStore().camera.z)

  const note = page.locator(`.nce-shape[data-id="${NOTE_ID}"]`)
  await expect(note).toBeVisible()
  const box = await note.boundingBox()
  expect(box).toBeTruthy()

  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(100)

  const state = await page.evaluate(() => {
    const store = window.__canvasStore()
    return { editingId: store.editingId, z: store.camera.z }
  })

  expect(state.editingId).toBe(NOTE_ID)
  expect(state.z).toBeCloseTo(zBefore, 3)
})

/**
 * Exiting text/note edit via empty canvas must not jump zoom to 100%.
 * Repro: zoom to 50%/66%, enter edit, double-click empty (first click exits edit;
 * without the fix the synthetic dblclick fires the zoom ladder → next stop 100%).
 */
test('exit edit via empty double-click preserves zoom', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.5 })
  })
  await page.waitForTimeout(50)

  const note = page.locator(`.nce-shape[data-id="${NOTE_ID}"]`)
  await expect(note).toBeVisible()
  const box = await note.boundingBox()
  expect(box).toBeTruthy()

  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(NOTE_ID)

  const { sx, sy } = await emptyCanvasScreenPoint()
  const zBefore = await page.evaluate(() => window.__canvasStore().camera.z)
  expect(zBefore).toBeCloseTo(0.5, 2)

  // Double-click empty: first click exits edit; must NOT advance zoom ladder.
  await page.mouse.dblclick(sx, sy)
  await page.waitForTimeout(400)

  const after = await page.evaluate(() => {
    const store = window.__canvasStore()
    return { editingId: store.editingId, z: store.camera.z }
  })
  expect(after.editingId).toBeNull()
  expect(after.z).toBeCloseTo(0.5, 2)
})

test('single empty click exits edit and preserves zoom', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.66 })
  })
  await page.waitForTimeout(50)

  const note = page.locator(`.nce-shape[data-id="${NOTE_ID}"]`)
  const box = await note.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(NOTE_ID)

  const { sx, sy } = await emptyCanvasScreenPoint()
  await page.mouse.click(sx, sy)
  await page.waitForTimeout(200)

  const after = await page.evaluate(() => {
    const store = window.__canvasStore()
    return { editingId: store.editingId, z: store.camera.z }
  })
  expect(after.editingId).toBeNull()
  expect(after.z).toBeCloseTo(0.66, 2)
})

test('empty double-tap zoom still works after edit exit settles', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.5 })
  })
  await page.waitForTimeout(50)

  const note = page.locator(`.nce-shape[data-id="${NOTE_ID}"]`)
  const box = await note.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(100)

  const { sx, sy } = await emptyCanvasScreenPoint()
  // Single click exits edit, then wait past dblclick window before intentional zoom.
  await page.mouse.click(sx, sy)
  await page.waitForTimeout(600)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  // Empty dblclick after a deselect is suppressed — clear leftover selection
  // so this is a deliberate zoom on truly empty canvas (nothing selected).
  await page.evaluate(() => window.__canvasStore().clearSelection())
  await page.waitForTimeout(50)

  await page.mouse.dblclick(sx, sy)
  await waitForZoomSettle()
  expect(await page.evaluate(() => window.__canvasStore().camera.z)).toBeCloseTo(1, 2)
})
