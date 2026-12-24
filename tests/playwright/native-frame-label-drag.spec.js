/**
 * Native Canvas — Frame label-row drag + label edit
 *
 * Same chrome hazard as document titles: the frame label sits above the
 * body. pointerdown must bubble so the canvas can move the frame (and its
 * children). Label rename stays on double-click.
 *
 * Shared-page pattern: navigate once, reset via window.__resetCanvas().
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const FRAME_ID = 'label-drag-frame'
const CHILD_ID = 'label-drag-child'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    if (typeof window.__resetCanvas === 'function') {
      window.__resetCanvas()
    }
  })
  await page.waitForTimeout(200)
}

/** Lone frame + optional child; no fixtures (avoids snap / hit noise). */
async function placeFrameWithChild({ withChild = true } = {}) {
  await page.evaluate(({ frameId, childId, withChild }) => {
    const store = window.__canvasStore()
    store.reset()
    store.addShape({
      id: frameId,
      type: 'frame',
      x: 520,
      y: 420,
      w: 320,
      h: 240,
      zIndex: 1,
      props: { label: 'Drag Me', background: '#ffffff' },
    })
    if (withChild) {
      store.addShape({
        id: childId,
        type: 'note',
        x: 560,
        y: 480,
        w: 160,
        h: 120,
        zIndex: 5,
        parentId: frameId,
        props: { content: 'Child note' },
      })
    }
    store.setCamera({ x: 20, y: 20, z: 1 })
    store.setCurrentTool('select')
    store.setEditingId(null)
    store.setSelection([])
  }, { frameId: FRAME_ID, childId: CHILD_ID, withChild })
  await page.waitForSelector(`.nce-shape[data-id="${FRAME_ID}"] .nce-frame__label`, {
    timeout: 5000,
  })
  await page.waitForTimeout(150)
}

async function frameLabelScreenPoint() {
  return page.evaluate((id) => {
    const label = document.querySelector(`.nce-shape[data-id="${id}"] .nce-frame__label`)
    if (!label) return null
    const r = label.getBoundingClientRect()
    return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 }
  }, FRAME_ID)
}

async function shapePos(id) {
  return page.evaluate((sid) => {
    const s = window.__canvasStore().shapes[sid]
    return s ? { x: s.x, y: s.y, parentId: s.parentId ?? null } : null
  }, id)
}

test('drag from frame label moves the frame', async () => {
  await resetCanvas()
  await placeFrameWithChild({ withChild: false })

  const before = await shapePos(FRAME_ID)
  const pt = await frameLabelScreenPoint()
  expect(pt).toBeTruthy()

  await page.mouse.move(pt.x, pt.y)
  await page.mouse.down()
  await page.mouse.move(pt.x + 60, pt.y + 40, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await shapePos(FRAME_ID)
  expect(after.x - before.x).toBeCloseTo(60, 0)
  expect(after.y - before.y).toBeCloseTo(40, 0)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
})

test('drag from frame label moves frame children with the frame', async () => {
  await resetCanvas()
  await placeFrameWithChild({ withChild: true })

  const frameBefore = await shapePos(FRAME_ID)
  const childBefore = await shapePos(CHILD_ID)
  expect(childBefore.parentId).toBe(FRAME_ID)

  const pt = await frameLabelScreenPoint()
  expect(pt).toBeTruthy()

  await page.mouse.move(pt.x, pt.y)
  await page.mouse.down()
  await page.mouse.move(pt.x + 50, pt.y + 30, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const frameAfter = await shapePos(FRAME_ID)
  const childAfter = await shapePos(CHILD_ID)
  expect(frameAfter.x - frameBefore.x).toBeCloseTo(50, 0)
  expect(frameAfter.y - frameBefore.y).toBeCloseTo(30, 0)
  expect(childAfter.x - childBefore.x).toBeCloseTo(50, 0)
  expect(childAfter.y - childBefore.y).toBeCloseTo(30, 0)
  expect(childAfter.parentId).toBe(FRAME_ID)
})

test('double-click frame label still enters label editing', async () => {
  await resetCanvas()
  await placeFrameWithChild({ withChild: false })

  const pt = await frameLabelScreenPoint()
  expect(pt).toBeTruthy()

  // File-rename: first click selects, second click (already selected, no drag)
  // opens label edit on pointerup (viewport capture blocks reliable dblclick).
  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(80)
  await page.mouse.click(pt.x, pt.y)
  await expect(page.locator('.nce-frame__label-input')).toBeVisible({ timeout: 5000 })

  const input = page.locator('.nce-frame__label-input')
  await input.fill('Renamed Frame')
  // Commit via blur (click empty canvas) — same path as leaving the label field.
  await page.mouse.click(60, 60)
  await expect(page.locator('.nce-frame__label-input')).toHaveCount(0, { timeout: 5000 })
  const label = await page.evaluate((id) => {
    return window.__canvasStore().shapes[id]?.props?.label ?? null
  }, FRAME_ID)
  expect(label).toBe('Renamed Frame')
})

test('label pointerdown selects the frame, not a child below', async () => {
  await resetCanvas()
  await placeFrameWithChild({ withChild: true })

  const pt = await frameLabelScreenPoint()
  expect(pt).toBeTruthy()

  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(150)

  const selected = await page.evaluate(() => [...window.__canvasStore().selectedIds])
  expect(selected).toEqual([FRAME_ID])
})

test('select then immediate label drag still moves the frame', async () => {
  await resetCanvas()
  await placeFrameWithChild({ withChild: false })

  const pt = await frameLabelScreenPoint()
  expect(pt).toBeTruthy()

  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(80)

  const before = await shapePos(FRAME_ID)
  const dragPt = await frameLabelScreenPoint()
  await page.mouse.move(dragPt.x, dragPt.y)
  await page.mouse.down()
  await page.mouse.move(dragPt.x + 60, dragPt.y + 40, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await shapePos(FRAME_ID)
  expect(after.x - before.x).toBeCloseTo(60, 0)
  expect(after.y - before.y).toBeCloseTo(40, 0)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  await expect(page.locator('.nce-frame__label-input')).toHaveCount(0)
})
