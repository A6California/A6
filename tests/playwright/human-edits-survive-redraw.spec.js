/**
 * What a person rewrote or copied on a page Em drew is theirs when she draws
 * the page again: she asks before it goes (A6-661).
 *
 * Real here: typing, Option-drag, duplicate, the save to the vault and the reload,
 * the change tool, the rule that decides when to ask, and the board. The
 * person's answer is given the way the card's buttons give it. No model is
 * called.
 */
import { expect, test } from '@playwright/test'
import { handler as changeBoardTool } from '../../server/agent-v2/tools/changeBoard.js'
import { isPersonsWork } from '../../src/canvas-engine/core/ownership.js'
import { resolveApproval, withBulkApproval } from '../../src/runtime/bulk-approval.js'

const STEPS = [{ label: 'Mon', items: ['Pack bags', 'Book taxi'] }, { label: 'Tue', items: ['Fly out'] }]

async function openProject(page, id) {
  await page.goto(`/project/${id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
}

const board = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
const saying = async (page, words) => Object.values(await board(page)).filter((shape) => shape.props?.content === words)
/** The words of the parts that count as the person's. */
const personsParts = async (page) => Object.values(await board(page)).filter(isPersonsWork).map((shape) => shape.props.content).toSorted()
const element = (page, id) => page.locator(`.nce-shape[data-id="${id}"]`)

/** Em's change list, applied by the window's own code. */
const applyInWindow = (page, batch) => page.evaluate(async (list) => {
  const { createCanvasAdapter } = await import('/src/canvas-engine/adapters/canvasActionsAdapter.js')
  const { executeLocalAction } = await import('/src/services/museLocalClient.js')
  return executeLocalAction(createCanvasAdapter(null), 'batch', { batch: list })
}, batch)

/** Em redraws or draws the timeline in a turn of her own. Returns what she asked. */
async function emDraws(page, change, answer = 'cancel') {
  const shapes = await board(page)
  const asks = []
  const toolCtx = { getStoreState: () => ({ shapes }) }
  const turn = withBulkApproval(async () => ({}), {
    toolCtx,
    rule: 'deletes',
    sseWriter: { write(event) {
      if (event.type !== 'approval_request') return
      asks.push(event)
      setTimeout(() => resolveApproval(event.approvalId, answer === 'apply'), 0)
    } },
  })
  await changeBoardTool({ goal: 'Trip', changes: [{ op: 'compose', recipe: 'timeline', ...change }] }, {
    ...toolCtx,
    viewport: { x: 0, y: 0, w: 1280, h: 800 },
    clientBridge: turn.guardBridge({
      applyCanvasBatch: (batch) => applyInWindow(page, batch),
    }),
  })
  return asks
}

async function drawTimeline(page) {
  await emDraws(page, { inputs: { title: 'Trip', steps: STEPS } })
  await expect.poll(async () => (await saying(page, 'Pack bags')).length).toBe(1)
  const page0 = Object.values(await board(page)).find((shape) => shape.type === 'frame' && !shape.parentId)
  await page.evaluate(() => window.__canvasStore().zoomToFit())
  await expect(element(page, page0.id)).toBeVisible()
  return page0.id
}

async function openEditor(page, words) {
  const [{ id }] = await saying(page, words)
  await page.evaluate((shapeId) => {
    window.__canvasStore().setSelection([shapeId])
    window.__canvasStore().setEditingId(shapeId)
  }, id)
  await element(page, id).locator('.ProseMirror').click()
  return id
}

async function closeEditor(page) {
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
}

async function rewrite(page, words, next) {
  await openEditor(page, words)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(next)
  await closeEditor(page)
  await expect.poll(async () => (await saying(page, next)).length).toBe(1)
}

/** Wait until the vault has the board as the window has it. */
async function saved(page, id) {
  const said = (shapes) => Object.values(shapes || {}).map((shape) => `${shape.id}:${shape.props?.content || ''}`).toSorted()
  await expect.poll(async () => {
    const answer = await page.request.get(`/api/canvas/load?canvasId=project-${id}`)
    return said((await answer.json()).snapshot?.shapes)
  }, { timeout: 15_000 }).toEqual(said(await board(page)))
}

/** Drag from the middle of an item with Option down, by a little. */
async function optionDrag(page, id) {
  const box = await element(page, id).boundingBox()
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(at.x + 12, at.y + 40, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
}

test('a page nobody touched is redrawn without asking, also after its editors were opened and the board reloaded', async ({ page }) => {
  const id = `redraw-plain-${Date.now().toString(36)}`
  await openProject(page, id)
  const drawn = await drawTimeline(page)
  // Opening a text and leaving it is not an edit. Neither is what the canvas measures and fits.
  await openEditor(page, 'Pack bags')
  await closeEditor(page)
  await openEditor(page, 'Fly out')
  await closeEditor(page)
  await saved(page, id)
  await openProject(page, id)
  await page.evaluate(() => window.__canvasStore().zoomToFit())

  expect(await personsParts(page)).toEqual([])
  expect(await emDraws(page, { replace: drawn, inputs: { steps: STEPS.slice(0, 1) } })).toEqual([])
  await expect.poll(async () => (await saying(page, 'Fly out')).length).toBe(0)
})

test('after typing, an Option-drag and a duplicate, and a reload, Em asks before a redraw takes them', async ({ page }) => {
  const id = `redraw-mine-${Date.now().toString(36)}`
  await openProject(page, id)
  const drawn = await drawTimeline(page)

  await rewrite(page, 'Pack bags', 'Pack the red bag')
  await rewrite(page, 'Fly out', 'Fly out at noon')
  const [taxi] = await saying(page, 'Book taxi')
  await optionDrag(page, taxi.id)
  await expect.poll(async () => (await saying(page, 'Book taxi')).length).toBe(2)
  const dragged = (await saying(page, 'Book taxi')).find((shape) => shape.id !== taxi.id)
  expect(dragged.parentId, 'the copy was dropped on the page').toBeTruthy()
  // A duplicate lands on the board, not on the page: the redraw has no business with it.
  await page.evaluate((shapeId) => window.__canvasStore().setSelection([shapeId]), taxi.id)
  await page.keyboard.press('ControlOrMeta+d')
  await expect.poll(async () => (await saying(page, 'Book taxi')).length).toBe(3)
  const duplicate = (await saying(page, 'Book taxi')).find((shape) => ![taxi.id, dragged.id].includes(shape.id))
  expect(duplicate.parentId).toBeNull()

  await saved(page, id)
  await openProject(page, id)
  await page.evaluate(() => window.__canvasStore().zoomToFit())
  const before = await board(page)
  expect(await personsParts(page)).toEqual(['Book taxi', 'Book taxi', 'Fly out at noon', 'Pack the red bag'])

  // Cancel: every word of it stays.
  const cancelled = await emDraws(page, { replace: drawn, inputs: { steps: STEPS } })
  expect(cancelled).toHaveLength(1)
  expect(cancelled[0].counts.delete).toBe(3)
  expect(cancelled[0].labels.slice(0, 3).toSorted()).toEqual(['Book taxi', 'Fly out at noon', 'Pack the red bag'])
  expect(await board(page)).toEqual(before)

  // Apply: the page is Em's again, the duplicate beside it stays, and one undo brings the rest back.
  expect(await emDraws(page, { replace: drawn, inputs: { steps: STEPS } }, 'apply')).toHaveLength(1)
  await expect.poll(async () => (await saying(page, 'Pack the red bag')).length).toBe(0)
  expect((await saying(page, 'Book taxi')).map((shape) => shape.id)).toContain(duplicate.id)
  expect((await board(page))[dragged.id]).toBeUndefined()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await saying(page, 'Pack the red bag')).length).toBe(1)
  expect((await board(page))[dragged.id]).toBeTruthy()
})
