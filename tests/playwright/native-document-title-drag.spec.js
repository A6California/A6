/**
 * Native Canvas — Document title-row drag + title edit
 *
 * Regression: pointerdown on the document title row must be able to start a
 * move drag (events bubble to the canvas interaction layer). Title rename is
 * via double-click, matching frame / primitive label conventions.
 *
 * Shared-page pattern: navigate once, reset via window.__resetCanvas().
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const DOC_ID = 'title-drag-doc'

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

/**
 * Place a lone titled document (no bench fixtures) so alignment-snap cannot
 * skew the world delta. Leave select tool active and not editing.
 */
async function placeTitledDocument({ x = 560, y = 640, z = 1 } = {}) {
  await page.evaluate(({ id, x, y, z }) => {
    const store = window.__canvasStore()
    // Drop fixtures — empty canvas avoids snap guides during the measured drag.
    store.reset()
    store.addShape({
      id,
      type: 'document',
      x,
      y,
      w: 280,
      h: 200,
      props: {
        title: 'Drag Title',
        content: '<p>Body copy for title-row drag.</p>',
      },
    })
    store.setCamera({ x: 20, y: 20, z })
    store.setCurrentTool('select')
    store.setEditingId(null)
    store.setSelection([])
  }, { id: DOC_ID, x, y, z })
  await page.waitForSelector(`.nce-shape[data-id="${DOC_ID}"] .nce-document__title-label`, {
    timeout: 5000,
  })
  await page.waitForTimeout(150)
}

/** Screen-space center of the title label (prefer coordinates over locator.dblclick). */
async function titleLabelScreenPoint() {
  return page.evaluate((id) => {
    const label = document.querySelector(
      `.nce-shape[data-id="${id}"] .nce-document__title-label`,
    )
    if (!label) return null
    const r = label.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, DOC_ID)
}

async function docPosition() {
  return page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return s ? { x: s.x, y: s.y } : null
  }, DOC_ID)
}

test('drag from title row moves the document', async () => {
  await resetCanvas()
  await placeTitledDocument({ z: 1 })

  const before = await docPosition()
  const pt = await titleLabelScreenPoint()
  expect(pt).toBeTruthy()

  const screenDx = 60
  const screenDy = 40
  await page.mouse.move(pt.x, pt.y)
  await page.mouse.down()
  await page.mouse.move(pt.x + screenDx, pt.y + screenDy, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await docPosition()
  expect(after.x - before.x).toBeCloseTo(screenDx, 0)
  expect(after.y - before.y).toBeCloseTo(screenDy, 0)

  // Must not be stuck in content or title edit after a drag.
  const editingId = await page.evaluate(() => window.__canvasStore().editingId)
  expect(editingId).toBeNull()
  await expect(page.locator('.nce-document__title-input')).toHaveCount(0)
})

test('title-row drag still moves at 36% zoom', async () => {
  await resetCanvas()
  const z = 0.36
  await placeTitledDocument({ z })

  const before = await docPosition()
  const pt = await titleLabelScreenPoint()
  expect(pt).toBeTruthy()

  const screenDx = 60
  const screenDy = 40
  await page.mouse.move(pt.x, pt.y)
  await page.mouse.down()
  await page.mouse.move(pt.x + screenDx, pt.y + screenDy, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await docPosition()
  const worldDx = screenDx / z
  const worldDy = screenDy / z
  expect(after.x - before.x).toBeCloseTo(worldDx, 0)
  expect(after.y - before.y).toBeCloseTo(worldDy, 0)
})

test('click title when selected enters title edit and updates store', async () => {
  await resetCanvas()
  await placeTitledDocument({ z: 1 })

  const pt = await titleLabelScreenPoint()
  expect(pt).toBeTruthy()

  // File-rename: first click selects, second click (already selected) opens title edit.
  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(120)
  await page.mouse.click(pt.x, pt.y)
  await expect(page.locator('.nce-document__title-input')).toBeVisible({ timeout: 5000 })

  // Title edit is local — must not leave the document in TipTap content edit.
  const editingId = await page.evaluate(() => window.__canvasStore().editingId)
  expect(editingId).toBeNull()

  await page.locator('.nce-document__title-input').fill('Renamed Doc')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)

  await expect(page.locator('.nce-document__title-input')).toHaveCount(0)
  const title = await page.evaluate((id) => {
    return window.__canvasStore().shapes[id]?.props?.title ?? null
  }, DOC_ID)
  expect(title).toBe('Renamed Doc')
})

test('single click on title row does not leave document stuck in edit', async () => {
  await resetCanvas()
  await placeTitledDocument({ z: 1 })

  const pt = await titleLabelScreenPoint()
  expect(pt).toBeTruthy()

  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(200)

  const state = await page.evaluate((id) => {
    const store = window.__canvasStore()
    return {
      editingId: store.editingId,
      selected: store.selectedIds.has(id),
      hasTitleInput: !!document.querySelector('.nce-document__title-input'),
    }
  }, DOC_ID)

  expect(state.selected).toBe(true)
  expect(state.editingId).not.toBe(DOC_ID)
  expect(state.editingId).toBeNull()
  expect(state.hasTitleInput).toBe(false)
  await expect(page.locator('.nce-document__title-input')).toHaveCount(0)

  // Wait past useInteraction's double-click window (500ms) so the next
  // pointerdown starts a move drag instead of body edit.
  await page.waitForTimeout(400)

  // From this selected-but-not-editing state, a title-row drag must still move.
  const before = await docPosition()
  // Re-read title coords (selection chrome can shift layout slightly).
  const dragPt = await titleLabelScreenPoint()
  await page.mouse.move(dragPt.x, dragPt.y)
  await page.mouse.down()
  await page.mouse.move(dragPt.x + 50, dragPt.y + 30, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await docPosition()
  expect(after.x - before.x).toBeCloseTo(50, 0)
  expect(after.y - before.y).toBeCloseTo(30, 0)
  // Drag must not leave title-edit armed either.
  await expect(page.locator('.nce-document__title-input')).toHaveCount(0)
})

test('select then immediate title drag still moves (no body edit steal)', async () => {
  await resetCanvas()
  await placeTitledDocument({ z: 1 })

  const pt = await titleLabelScreenPoint()
  expect(pt).toBeTruthy()

  // First tap selects; second pointerdown within the dblclick window must
  // start a move drag from the title — not TipTap body edit.
  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(80)

  const before = await docPosition()
  const dragPt = await titleLabelScreenPoint()
  await page.mouse.move(dragPt.x, dragPt.y)
  await page.mouse.down()
  await page.mouse.move(dragPt.x + 60, dragPt.y + 40, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await docPosition()
  expect(after.x - before.x).toBeCloseTo(60, 0)
  expect(after.y - before.y).toBeCloseTo(40, 0)
  const editingId = await page.evaluate(() => window.__canvasStore().editingId)
  expect(editingId).toBeNull()
  await expect(page.locator('.nce-document__title-input')).toHaveCount(0)
})
