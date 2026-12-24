/**
 * A6-366 — Note visual uniformity: shared defaults, match-size, align/distribute.
 *
 * Em create-via-__executeEmAction cases are omitted — local /canvas-bench
 * has no Em executor. Toolbar placement uses the same NOTE_SIZE_DEFAULTS.
 */
import { test, expect } from '@playwright/test'
import { activateMarkTool } from './helpers/toolbar.js'
import { BENCH_PATH } from './helpers/bench.js'
import { NOTE_SIZE_DEFAULTS } from '../../src/canvas-engine/utils/noteSizeDefaults.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(400)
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
  await page.waitForTimeout(80)
}

async function clickPlacementPoint(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.click(
    box.x + box.width / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
}

async function activateTool(ariaLabel) {
  if (['Card', 'Sticky', 'Document'].includes(ariaLabel)) return activateMarkTool(page, ariaLabel)
  const btn = page.locator(`button.nce-toolbar__btn[aria-label="${ariaLabel}"]`)
  await expect(btn).toBeVisible({ timeout: 5000 })
  await btn.click()
  await page.waitForTimeout(80)
}

async function placeToolbarNote(ariaLabel, offsetX = 0) {
  const beforeIds = await page.evaluate(() => Object.keys(window.__canvasStore().shapes))
  await activateTool(ariaLabel)
  await clickPlacementPoint(offsetX, 170)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  return page.evaluate((prior) => {
    const shapes = Object.values(window.__canvasStore().shapes)
    const note = shapes.find(s => s.type === 'note' && !prior.includes(s.id))
    return note ? { id: note.id, w: note.w, h: note.h, variant: note.props?.variant } : null
  }, beforeIds)
}

test('toolbar sticky uses the shared default size', async () => {
  await resetCanvas()
  const ui = await placeToolbarNote('Sticky', -80)
  expect(ui).toBeTruthy()
  expect(ui.w).toBe(NOTE_SIZE_DEFAULTS.sticky.w)
  expect(ui.h).toBe(NOTE_SIZE_DEFAULTS.sticky.h)
})

test('toolbar card uses the shared default size', async () => {
  await resetCanvas()
  const ui = await placeToolbarNote('Card', 40)
  expect(ui).toBeTruthy()
  expect(ui.w).toBe(NOTE_SIZE_DEFAULTS.card.w)
  expect(ui.h).toBe(NOTE_SIZE_DEFAULTS.card.h)
})

test('match size to largest equalizes a 3-shape selection; undo restores all', async () => {
  await resetCanvas()
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    const a = store.addShape({ type: 'note', x: 100, y: 100, w: 120, h: 100, props: { content: 'a', variant: 'card' } })
    const b = store.addShape({ type: 'note', x: 280, y: 140, w: 200, h: 160, props: { content: 'b', variant: 'card' } })
    const c = store.addShape({ type: 'note', x: 520, y: 180, w: 280, h: 200, props: { content: 'c', variant: 'card' } })
    store.setSelection([a, b, c])
    return [a, b, c]
  })

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 160, box.y + 160, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await expect(page.locator('[data-testid="nce-ctx-match-size"]')).toBeVisible()
  await page.locator('[data-testid="nce-ctx-match-size"]').click()
  await page.waitForTimeout(80)

  const after = await page.evaluate((shapeIds) => {
    const store = window.__canvasStore()
    return shapeIds.map(id => {
      const s = store.shapes[id]
      return { id, w: s.w, h: s.h }
    })
  }, ids)
  expect(after.every(s => s.w === 280 && s.h === 200)).toBe(true)

  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(80)

  const restored = await page.evaluate((shapeIds) => {
    const store = window.__canvasStore()
    return shapeIds.map(id => {
      const s = store.shapes[id]
      return { id, w: s.w, h: s.h }
    })
  }, ids)
  expect(restored).toEqual([
    { id: ids[0], w: 120, h: 100 },
    { id: ids[1], w: 200, h: 160 },
    { id: ids[2], w: 280, h: 200 },
  ])
})

test('align left and distribute horizontally from context menu', async () => {
  await resetCanvas()
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    const a = store.addShape({ type: 'note', x: 100, y: 120, w: 100, h: 80, props: { content: 'a', variant: 'card' } })
    const b = store.addShape({ type: 'note', x: 260, y: 200, w: 100, h: 80, props: { content: 'b', variant: 'card' } })
    const c = store.addShape({ type: 'note', x: 480, y: 160, w: 100, h: 80, props: { content: 'c', variant: 'card' } })
    store.setSelection([a, b, c])
    return [a, b, c]
  })

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 160, box.y + 160, { button: 'right' })
  await expect(page.locator('[data-testid="nce-ctx-align-left"]')).toBeVisible()
  await page.locator('[data-testid="nce-ctx-align-left"]').click()
  await page.waitForTimeout(80)

  const aligned = await page.evaluate((shapeIds) => {
    const store = window.__canvasStore()
    return shapeIds.map(id => store.shapes[id].x)
  }, ids)
  expect(aligned[0]).toBe(100)
  expect(aligned[1]).toBe(100)
  expect(aligned[2]).toBe(100)

  await page.evaluate((shapeIds) => window.__canvasStore().setSelection(shapeIds), ids)
  await page.mouse.click(box.x + 160, box.y + 160, { button: 'right' })
  await expect(page.locator('[data-testid="nce-ctx-distribute-h"]')).toBeVisible()
  await page.locator('[data-testid="nce-ctx-distribute-h"]').click()
  await page.waitForTimeout(80)

  const distributed = await page.evaluate((shapeIds) => {
    const store = window.__canvasStore()
    return shapeIds.map(id => ({ id, x: store.shapes[id].x, y: store.shapes[id].y }))
  }, ids)
  const xs = distributed.map(d => d.x).sort((a, b) => a - b)
  expect(xs[0]).toBe(100)
  const gap1 = xs[1] - xs[0]
  const gap2 = xs[2] - xs[1]
  expect(Math.abs(gap1 - gap2)).toBeLessThan(1)
})

test('align/distribute menu entries hide when selection is too small', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const a = store.addShape({ type: 'note', x: 100, y: 100, w: 120, h: 100, props: { content: 'solo', variant: 'card' } })
    store.setSelection([a])
  })
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 160, box.y + 140, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await expect(page.locator('[data-testid="nce-ctx-match-size"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="nce-ctx-align-left"]')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.evaluate(() => {
    const store = window.__canvasStore()
    const ids = Object.keys(store.shapes).filter(id => store.shapes[id].type === 'note')
    const b = store.addShape({ type: 'note', x: 300, y: 120, w: 120, h: 100, props: { content: 'two', variant: 'card' } })
    store.setSelection([...ids, b])
  })
  await page.mouse.click(box.x + 160, box.y + 140, { button: 'right' })
  await expect(page.locator('[data-testid="nce-ctx-align-left"]')).toBeVisible()
  await expect(page.locator('[data-testid="nce-ctx-distribute-h"]')).toHaveCount(0)
})

const PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

test('match size leaves images and mindnodes alone', async () => {
  await resetCanvas()
  const ids = await page.evaluate((src) => {
    const store = window.__canvasStore()
    const note = store.addShape({ type: 'note', x: 100, y: 100, w: 120, h: 100, props: { content: 'n', variant: 'card' } })
    const wide = store.addShape({ type: 'note', x: 300, y: 100, w: 280, h: 200, props: { content: 'w', variant: 'card' } })
    const img = store.addShape({ type: 'image', x: 100, y: 340, w: 400, h: 120, props: { src } })
    const node = store.addShape({ type: 'mindnode', x: 620, y: 340, w: 90, h: 40, props: { label: 'node' } })
    store.setSelection([note, wide, img, node])
    return { note, wide, img, node }
  }, PIXEL_PNG)

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 160, box.y + 140, { button: 'right' })
  await expect(page.locator('[data-testid="nce-ctx-match-size"]')).toBeVisible()
  await page.locator('[data-testid="nce-ctx-match-size"]').click()
  await page.waitForTimeout(80)

  const after = await page.evaluate((s) => {
    const store = window.__canvasStore()
    const box = id => ({ w: store.shapes[id].w, h: store.shapes[id].h })
    return { note: box(s.note), wide: box(s.wide), img: box(s.img), node: box(s.node) }
  }, ids)

  expect(after.note).toEqual({ w: 280, h: 200 })
  expect(after.wide).toEqual({ w: 280, h: 200 })
  expect(after.img).toEqual({ w: 400, h: 120 })
  expect(after.node).toEqual({ w: 90, h: 40 })
})

test('match size is hidden when fewer than two shapes are eligible', async () => {
  await resetCanvas()
  await page.evaluate((src) => {
    const store = window.__canvasStore()
    const img = store.addShape({ type: 'image', x: 100, y: 100, w: 300, h: 200, props: { src } })
    const node = store.addShape({ type: 'mindnode', x: 460, y: 120, w: 90, h: 40, props: { label: 'node' } })
    const note = store.addShape({ type: 'note', x: 100, y: 360, w: 120, h: 100, props: { content: 'n', variant: 'card' } })
    store.setSelection([img, node, note])
  }, PIXEL_PNG)

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 160, box.y + 140, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await expect(page.locator('[data-testid="nce-ctx-match-size"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="nce-ctx-align-left"]')).toBeVisible()
})
