/**
 * A glance right after Em's own edit, in the same turn, sees that edit.
 *
 * Test run 2026-11-22: after change_board added shapes, glance answered
 * "nothing changed on the board since your last reply", "none of those shape
 * ids are on the board", or (target view) the browser's cached picture from
 * before the edit, because the turn planned every glance from the board it
 * started with: same plan, same fingerprint, same cached image.
 *
 * The turn's glance logic (server/agent-v2/memory/boardGlance.js) runs here as
 * in Em's turn. It draws through the browser's real glance renderer and its
 * fingerprint cache (src/services/glancePrerender.js), and reads the board
 * back from the window after the edit (src/runtime/glance.js
 * glanceBoardReader). The edit goes through the client's action executor.
 */
import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { proofPath } from './helpers/proof.js'
import { createGlanceTurn } from '../../server/agent-v2/memory/boardGlance.js'
import { glanceBoardReader } from '../../src/runtime/glance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../../src/runtime/store-state.js'

const boardNow = async (page) => buildBoardIndex(buildStoreState({ shapes: await page.evaluate(() => Object.values(window.__canvasStore().shapes)) }))

/** The browser draws a plan, from its cache when it has the same fingerprint. */
const drawIn = (page) => (plan) => page.evaluate(async (p) => {
  const { drawGlanceForRuntime } = await import('/src/services/glancePrerender.js')
  return drawGlanceForRuntime(p)
}, plan)

async function openBoard(page) {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    store.addShape({ id: 'n1', type: 'note', x: 120, y: 120, w: 220, h: 160, props: { content: 'Trip to Lisbon', color: 'yellow', variant: 'sticky' } })
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setSelection([])
  })
  await expect.poll(() => page.locator('.nce-shape[data-id="n1"]').count()).toBe(1)
}

/** Em's edit: a blue note beside the first, through the executor, the way a batch lands. */
async function emAddsANote(page) {
  const result = await page.evaluate(() => window.__executeEmAction('batch', { batch: { id: 'em-proof', goal: 'Add a budget note', operations: [
    { id: 'c1', actionType: 'create', params: { type: 'note', config: { id: 'em-budget', content: 'Budget', x: 420, y: 120, w: 220, h: 160, color: 'blue', variant: 'sticky' } } },
  ] } }))
  expect(result.success).toBe(true)
  await expect.poll(() => page.locator('.nce-shape[data-id="em-budget"]').count()).toBe(1)
}

async function saveImage(dataUrl, name) {
  await writeFile(proofPath(name), Buffer.from(dataUrl.split(',')[1], 'base64'))
}

/** One turn's glance, reading the board back from the window after an edit (as Em's turn does). */
function glanceTurn(page, start) {
  const refresh = glanceBoardReader({
    readBoard: async () => buildStoreState({ shapes: await page.evaluate(() => Object.values(window.__canvasStore().shapes)) }).shapes,
    getStoreState: () => buildStoreState({ shapes: [] }),
    buildIndex: buildBoardIndex,
  })
  return createGlanceTurn({ enabled: true, previous: start, current: start, viewport: VIEW, render: drawIn(page), refresh })
}

const VIEW = { x: 0, y: 0, width: 900, height: 500 }
const imageOf = (result) => result[Symbol.for('a6.glanceImage')].dataUrl

test('after Em adds a note, a glance in the same turn sees it, with a fresh picture', async ({ page }) => {
  await openBoard(page)
  const start = await boardNow(page)
  const turn = glanceTurn(page, start)

  const before = await turn.tool({ target: 'view' })
  expect(before.ok).toBe(true)
  await saveImage(imageOf(before), 'em-glance-own-edit-before.png')

  await emAddsANote(page)
  turn.noteBoardChanged()

  const view = await turn.tool({ target: 'view' })
  expect(view.ok, view.reason).toBe(true)
  // A new picture, not the one the browser cached from before the edit.
  expect(imageOf(view)).not.toBe(imageOf(before))
  expect(view.key).toContain('id em-budget')
  await saveImage(imageOf(view), 'em-glance-own-edit-after.png')
})

test('after Em adds a note, glance on the changes and on the new id finds it', async ({ page }) => {
  await openBoard(page)
  const start = await boardNow(page)
  const turn = glanceTurn(page, start)
  await emAddsANote(page)
  turn.noteBoardChanged()

  const changes = await turn.tool({ target: 'changes' })
  expect(changes.ok, changes.reason).toBe(true)
  expect(changes.key).toContain('(added) — id em-budget')
  const byId = await turn.tool({ target: 'shapeIds', shapeIds: ['em-budget'] })
  expect(byId.ok, byId.reason).toBe(true)
})

test('the same edit with the old turn (board from turn start) shows why it was blind', async ({ page }) => {
  await openBoard(page)
  const start = await boardNow(page)
  const turn = createGlanceTurn({ enabled: true, previous: start, current: start, viewport: VIEW, render: drawIn(page) })
  const first = await turn.tool({ target: 'view' })
  await emAddsANote(page)
  turn.noteBoardChanged()
  // No way to read the board again: the plan is the one from before the edit.
  expect((await turn.tool({ target: 'changes' })).reason).toBe('nothing changed on the board since your last reply')
  expect((await turn.tool({ target: 'shapeIds', shapeIds: ['em-budget'] })).ok).toBe(false)
  // And the view is the browser's cached picture from before the edit.
  expect(first.ok).toBe(true)
  const again = await turn.tool({ target: 'view' })
  expect(imageOf(again)).toBe(imageOf(first))
})
