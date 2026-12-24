/**
 * After any visible change, Em gets the picture of what it changed and the
 * problems the board can measure, whichever kind of change it was.
 *
 * The promise (emboard-7, docs/code-health/promises.json): "After any visible
 * change, Em looks at the live result and judges for herself what is wrong
 * (alongside board checks like cut-off text), then fixes it before saying
 * done." Em trim, step 5: one check runs after every change Em makes
 * (src/runtime/em-turn-tools.js landChange). Before it, a layout built with
 * change_board's compose, a copy, a group and a delete came back with no
 * picture, and an image or a document Em made skipped the check altogether.
 *
 * Each test runs the turn's real check in the real app: the change tool wired
 * to the board, the board read back from the window (scene/editResult.js),
 * and the picture drawn by the browser's own glance renderer
 * (server/agent-v2/memory/boardGlance.js, src/services/glancePrerender.js).
 * No model is called: the spec checks what Em is shown, not what she does.
 */
import { writeFile } from 'node:fs/promises'
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, card, stickyNote } from './helpers/emBoard.js'
import { proofPath } from './helpers/proof.js'
import { handler as changeBoardTool } from '../../server/agent-v2/tools/changeBoard.js'
import { createEditResultTracker, editResultLines } from '../../server/agent-v2/scene/editResult.js'
import { createGlanceTurn, GLANCE_IMAGE } from '../../server/agent-v2/memory/boardGlance.js'
import { createEditLedger } from '../../server/agent-v2/memory/editsLanded.js'
import { glanceBoardReader } from '../../src/runtime/glance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../../src/runtime/store-state.js'
import { landChange } from '../../src/runtime/em-turn-tools.js'
import { empoweredTurn } from '../../src/runtime/empowered-turn.js'
import { EM_PROFILES } from '../../src/runtime/em-profiles.js'
import { T7_TRIP } from '../../src/runtime/contract/oracles/t7.js'

const VIEW = { x: 0, y: 0, w: 1280, h: 800 }

const LONG = 'We met the team on Tuesday and agreed to ship the first version of the planner by the end of the month, '
  + 'with the calendar view, the shared notes, the reminders and the export to a printable page.'

const shapesNow = async (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
const indexOf = (shapes) => buildBoardIndex(buildStoreState({ shapes: Object.values(shapes) }))

/**
 * Em's turn on this board: the parts of her turn that run after a change, as
 * the app wires them (src/runtime/em-turn-setup.js), reading the open window.
 */
async function emTurnOn(page) {
  const start = indexOf(await shapesNow(page))
  const run = (action, params) => page.evaluate(([type, args]) => window.__executeEmAction(type, args), [action, params])
  const readShapes = async () => {
    // The window lays out and refits text a frame or two after a batch: read after it has drawn them.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))))
    return shapesNow(page)
  }
  const glance = createGlanceTurn({
    enabled: true,
    previous: start,
    current: start,
    viewport: { x: 0, y: 0, width: VIEW.w, height: VIEW.h },
    render: (plan) => page.evaluate(async (p) => {
      const { drawGlanceForRuntime } = await import('/src/services/glancePrerender.js')
      return drawGlanceForRuntime(p)
    }, plan),
    refresh: glanceBoardReader({
      readBoard: async () => buildStoreState({ shapes: Object.values(await shapesNow(page)) }).shapes,
      getStoreState: () => buildStoreState({ shapes: [] }),
      buildIndex: buildBoardIndex,
    }),
  })
  const profile = EM_PROFILES.empowered
  const deps = {
    state: { edits: createEditLedger({ index: start }), glance },
    editResults: createEditResultTracker({ readBoard: readShapes }),
    empowered: empoweredTurn(profile, { glanceCap: 6 }),
    canGlance: true,
  }
  return {
    /** Em sends one change_board call; gives back the answer she reads. */
    async changes(changes, goal = 'proof') {
      const toolCall = { id: `c-${Date.now()}`, name: 'change_board', arguments: { goal, changes } }
      deps.editResults.saw(toolCall)
      const shapes = await shapesNow(page)
      return landChange(toolCall, () => changeBoardTool(toolCall.arguments, {
        getStoreState: () => ({ shapes }),
        viewport: VIEW,
        clientBridge: {
          applyCanvasBatch: (batch) => run('batch', { batch }),
          selectShapes: (ids) => run('manipulate', { operation: 'select', targets: ids }),
          navigate: (operation, params) => run('navigate', { operation, ...params }),
        },
      }), deps)
    },
  }
}

/** What Em is shown with an answer: the picture, its key, and the board read back, in her words. */
function shown(answer) {
  const lines = answer.result ? editResultLines(answer.result) : []
  return {
    picture: answer[GLANCE_IMAGE]?.dataUrl || null,
    key: String(answer.key || ''),
    lines,
    problems: (answer.result?.problems || []).map((problem) => problem.message),
    noPicture: answer.visualReceipt && !answer[GLANCE_IMAGE] ? answer.visualReceipt : null,
  }
}

async function savePicture(dataUrl, name) {
  await writeFile(proofPath(name), Buffer.from(dataUrl.split(',')[1], 'base64'))
}

// ── Changes that had no picture before step 5 ───────────────────────────────

test('Em builds a whole timeline with compose: she gets the picture of it, and the board read back', async ({ page }) => {
  await openBoard(page)
  const turn = await emTurnOn(page)

  const answer = await turn.changes([{ op: 'compose', recipe: 'timeline', inputs: T7_TRIP, ref: 'trip' }], 'Plan the trip')
  const seen = shown(answer)

  expect(answer.confirmed).toBe(true)
  const timeline = (await readBoard(page)).all.find((s) => s.type === 'frame' && !s.parentId && s.meta?.recipe)
  expect(seen.picture, seen.noPicture || 'a picture came').toMatch(/^data:image\//)
  expect(seen.key).toContain(`id ${timeline.id}`)
  expect(seen.lines.join('\n')).toContain('Day 3')
  expect(seen.problems).toEqual([])
  await savePicture(seen.picture, 'em-sees-compose.png')
})

test('Em deletes a note: she gets the picture, with the place it was', async ({ page }) => {
  await openBoard(page, [stickyNote('keep', 'Keep', 0, 0), stickyNote('drop', 'Drop me', 260, 0)])
  const turn = await emTurnOn(page)

  const seen = shown(await turn.changes([{ op: 'delete', ids: ['drop'] }]))

  expect((await readBoard(page)).has('drop')).toBe(false)
  expect(seen.picture, seen.noPicture || 'a picture came').toMatch(/^data:image\//)
  expect(seen.key).toMatch(/drop.*removed|removed.*drop/)
  await savePicture(seen.picture, 'em-sees-delete.png')
})

test('Em copies a note and groups two: each change comes back with its picture', async ({ page }) => {
  await openBoard(page, [stickyNote('a', 'Flights', 0, 0), stickyNote('b', 'Hotels', 260, 0)])
  const turn = await emTurnOn(page)

  const copied = shown(await turn.changes([{ op: 'duplicate', ids: ['a'] }]))
  expect(copied.picture, copied.noPicture || 'a picture came').toMatch(/^data:image\//)

  const grouped = shown(await turn.changes([{ op: 'group', ids: ['a', 'b'], label: 'Bookings' }]))
  expect(grouped.picture, grouped.noPicture || 'a picture came').toMatch(/^data:image\//)
  expect(grouped.key).toContain('Bookings')
})

// ── The picture and the board's own checks, together ────────────────────────

test('Em makes a card bigger type than it can hold: she gets the picture and is told the text is cut off', async ({ page }) => {
  await openBoard(page, [card('plan', 'Plan', 0, 0, 240, 120)])
  const turn = await emTurnOn(page)

  const seen = shown(await turn.changes([{ op: 'update', id: 'plan', text: LONG, fontSize: 28 }]))

  expect(seen.picture, seen.noPicture || 'a picture came').toMatch(/^data:image\//)
  expect(seen.problems).toEqual([expect.stringMatching(/^plan note ".*" has more text than its box can show$/)])
  expect(seen.lines.at(-1)).toBe('fix these in your next change, or say why they are as meant')
  await savePicture(seen.picture, 'em-sees-cut-off.png')
})

// ── What gets no picture ────────────────────────────────────────────────────

test('Em changes only words, or only shows an item: the board is read back, and no picture is sent', async ({ page }) => {
  await openBoard(page, [stickyNote('a', 'Flights', 0, 0)])
  const turn = await emTurnOn(page)

  const words = await turn.changes([{ op: 'update', id: 'a', text: 'Flights booked' }])
  expect(words.confirmed).toBe(true)
  expect(shown(words).lines.join('\n')).toContain('Flights booked')
  expect(words[GLANCE_IMAGE]).toBeUndefined()
  expect(words.visualReceipt).toBeUndefined()

  const show = await turn.changes([{ op: 'show', ids: ['a'] }])
  expect(show[GLANCE_IMAGE]).toBeUndefined()
  expect(show.visualReceipt).toBeUndefined()
})
