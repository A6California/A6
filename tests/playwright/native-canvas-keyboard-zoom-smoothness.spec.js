/**
 * Native Canvas — A6-368 keyboard zoom smoothness + A6-369 deselect≠zoom.
 *
 * Keyboard +/- must accumulate on the pending zoom target (no mid-lerp restarts)
 * and ignore OS key-repeat. Empty double-click after a deselect must not walk
 * the double-tap zoom ladder.
 */
import { test, expect } from '@playwright/test'
import { nextZoomByStep } from '../../src/canvas-engine/utils/zoomPresets.js'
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

async function waitForZoomSettle() {
  let last = null
  for (let i = 0; i < 50; i++) {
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

/** Focus empty canvas so window keydown handlers receive events (not a typing target). */
async function focusCanvas() {
  const { sx, sy } = await emptyCanvasScreenPoint()
  await page.mouse.click(sx, sy)
  await page.waitForTimeout(50)
  await page.evaluate(() => {
    document.querySelector('.nce-root')?.focus?.()
  })
}

/**
 * Dispatch a Ctrl zoom keydown on window (CanvasRoot listens on window).
 * Playwright keyboard.press does not set event.repeat — pass it explicitly.
 */
async function dispatchZoomKey(direction, { repeat = false } = {}) {
  await page.evaluate(({ direction, repeat }) => {
    const key = direction < 0 ? '=' : '-'
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key,
      code: direction < 0 ? 'Equal' : 'Minus',
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      metaKey: false,
      repeat,
    }))
  }, { direction, repeat })
}

function expectedZoomAfterSteps(startZ, direction, steps) {
  let z = startZ
  for (let i = 0; i < steps; i++) z = nextZoomByStep(z, direction)
  return z
}

async function startZoomSampling() {
  await page.evaluate(() => {
    window.__zoomSamples = []
    window.__zoomSampling = true
    const store = window.__canvasStore()
    const tick = () => {
      if (!window.__zoomSampling) return
      window.__zoomSamples.push(store.camera.z)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function stopZoomSampling() {
  return page.evaluate(async () => {
    window.__zoomSampling = false
    await new Promise((r) => requestAnimationFrame(r))
    window.__zoomSamples.push(window.__canvasStore().camera.z)
    return window.__zoomSamples.slice()
  })
}

test('A6-368: rapid keyboard zoom-in is monotonic and accumulates full steps', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.clearSelection()
    store.setEditingId(null)
    store.setCamera({ x: 20, y: 20, z: 1 })
  })
  await focusCanvas()

  const startZ = 1
  const steps = 5
  const expectedZ = expectedZoomAfterSteps(startZ, -1, steps)

  await startZoomSampling()
  // Genuine discrete presses (repeat:false). Rapid enough to overlap the 325ms ease.
  for (let i = 0; i < steps; i++) {
    await dispatchZoomKey(-1, { repeat: false })
    await page.waitForTimeout(40)
  }
  await page.waitForTimeout(500)
  const samples = await stopZoomSampling()

  expect(samples.length).toBeGreaterThan(5)
  for (let i = 1; i < samples.length; i++) {
    expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1] - 1e-9)
  }
  expect(samples[samples.length - 1]).toBeCloseTo(expectedZ, 3)
})

test('A6-368: rapid keyboard zoom-out is monotonic and accumulates full steps', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.clearSelection()
    store.setEditingId(null)
    store.setCamera({ x: 20, y: 20, z: 2 })
  })
  await focusCanvas()

  const startZ = 2
  const steps = 5
  const expectedZ = expectedZoomAfterSteps(startZ, 1, steps)

  await startZoomSampling()
  for (let i = 0; i < steps; i++) {
    await dispatchZoomKey(1, { repeat: false })
    await page.waitForTimeout(40)
  }
  await page.waitForTimeout(500)
  const samples = await stopZoomSampling()

  for (let i = 1; i < samples.length; i++) {
    expect(samples[i]).toBeLessThanOrEqual(samples[i - 1] + 1e-9)
  }
  expect(samples[samples.length - 1]).toBeCloseTo(expectedZ, 3)
})

test('A6-368: keydown with repeat:true does not change zoom', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.clearSelection()
    store.setEditingId(null)
    store.setCamera({ x: 20, y: 20, z: 1 })
  })
  await focusCanvas()

  // One real press, then synthetic repeats must not advance further.
  await dispatchZoomKey(-1, { repeat: false })
  await waitForZoomSettle()
  const afterFirst = await page.evaluate(() => window.__canvasStore().camera.z)
  expect(afterFirst).toBeCloseTo(nextZoomByStep(1, -1), 3)

  for (let i = 0; i < 8; i++) {
    await dispatchZoomKey(-1, { repeat: true })
  }
  await page.waitForTimeout(100)
  const afterRepeats = await page.evaluate(() => window.__canvasStore().camera.z)
  expect(afterRepeats).toBeCloseTo(afterFirst, 5)
})

test('A6-369: empty click deselect then quick second click does not zoom', async () => {
  await resetCanvas()
  const shapeId = await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.36 })
    // Place a small note in the upper area so empty clicks below stay clear.
    const id = store.addShape({
      type: 'note',
      x: 80,
      y: 80,
      w: 160,
      h: 120,
      props: { content: 'deselect-me', variant: 'card', color: '#F5CA49' },
    })
    store.setSelection([id])
    return id
  })
  await page.waitForTimeout(50)

  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([shapeId])

  const { sx, sy } = await emptyCanvasScreenPoint()
  // Double-click empty while selected: first click deselects; must not ladder-zoom.
  await page.mouse.dblclick(sx, sy)
  await page.waitForTimeout(400)

  const after = await page.evaluate(() => ({
    selected: window.__canvasStore().selectedIds.size,
    z: window.__canvasStore().camera.z,
  }))
  expect(after.selected).toBe(0)
  expect(after.z).toBeCloseTo(0.36, 2)
})

test('A6-369: deliberate empty double-click still walks zoom ladder', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 20, y: 20, z: 0.36 })
    store.clearSelection()
  })
  await page.waitForTimeout(50)

  const { sx, sy } = await emptyCanvasScreenPoint()
  await page.mouse.dblclick(sx, sy)
  await waitForZoomSettle()

  expect(await page.evaluate(() => window.__canvasStore().camera.z)).toBeCloseTo(1, 2)
})
