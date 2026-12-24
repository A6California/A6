/**
 * Em's mind map actions go through the board engine, and the board and her
 * answer are what they were before.
 *
 * Each case makes up a board with one or two mind maps on it, a selection, a
 * zoom, and a chain of 1 to 4 mind map calls. The chain is played through the
 * door as it was (test/support/windowMindmapBeforeEngine.js: straight on the
 * store, one write at a time), and then, from the same start, as Em's tool sends
 * it now (test/support/mindmapStepOnBoard.js: a list with one mindmap step of the
 * board engine). After every call the two must have given the same answer and
 * hold the same shapes, selection and open group.
 *
 * What is new, and held here for the way it goes now:
 *  - A call that changed the board is one undo step. Undo puts the shapes, the
 *    selection and the open group back exactly, and redo brings the change back
 *    exactly. Before, undo left the selection as the action had made it.
 *  - A call that changed nothing leaves no undo step. Before, every action that
 *    came through left one, changed or not.
 *
 * There is no canvas in these tests, so both size nodes by the estimate.
 * The clock stands still, and new ids are counted from the same start each time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { forgetGroupMemory } from '../src/canvas-engine/core/boardRules.js'
import { MINDMAP_STEP_ACTIONS } from '../src/canvas-engine/core/boardSteps.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { createMap, createNode } from '../src/canvas-engine/mindmap/graph.js'
import { measureNodeSize } from '../src/canvas-engine/mindmap/measure.js'
import { engineEnv } from '../src/services/canvas-actions/engineCommit.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'
import { choicesFor, madeUpMindMapShapes, madeUpMindMapStepCall } from './support/madeUpMindMaps.js'
import { mindmapStepOnBoard } from './support/mindmapStepOnBoard.js'
import { mindmapActionBeforeEngine } from './support/windowMindmapBeforeEngine.js'

const madeIds = vi.hoisted(() => ({ count: 0 }))
vi.mock('../src/canvas-engine/utils/nanoid', async (original) => ({ ...(await original()), nanoid: () => `made${++madeIds.count}` }))

const BOARDS = 3000
/** How often each action must come through, and fail, for the comparison to mean something. */
const AT_LEAST = 40

const store = () => useCanvasStore.getState()
const plain = (value) => JSON.parse(JSON.stringify(value))
/** The board as plain values, to compare. */
const facts = ({ shapes, currentPageId, selectedIds, activeGroupId } = store()) => plain({ shapes, currentPageId, selectedIds: [...selectedIds], activeGroupId: activeGroupId ?? null })
const text = (value) => JSON.stringify(value)
const undoSteps = () => history.pointer + 1

/** toEqual, with a quick way through for the many that are the same text. */
function same(a, b, what) {
  if (text(a) !== text(b)) expect(a, what).toEqual(b)
}

/** A made-up board. On some, items are selected, a group is open, and the view is zoomed. */
function madeUpBoard(t) {
  const shapes = madeUpMindMapShapes(t)
  const ids = Object.keys(shapes)
  return {
    shapes,
    currentPageId: 'page-1',
    selectedIds: new Set(t.chance(0.6) ? [t.pick(ids), t.pick(ids)] : []),
    activeGroupId: shapes.group && t.chance(0.5) ? 'group' : null,
    camera: { x: 0, y: 0, z: t.pick([1, 1, 0.4, 2.5]) },
  }
}

/** The same board, the same ids to come, an empty undo list. */
function startOn(board) {
  madeIds.count = 0
  forgetGroupMemory()
  history.clear()
  useCanvasStore.setState({ ...board, shapes: structuredClone(board.shapes), selectedIds: new Set(board.selectedIds) })
}

/** The chain through the door as it was. Each call is made up from the board as it is by then. */
function playAsItWas(t, board) {
  startOn(board)
  return Array.from({ length: t.int(1, 4) }, () => {
    const [action, params] = plain(madeUpMindMapStepCall(t, store().shapes))
    const before = facts()
    const steps = undoSteps()
    const answer = plain(mindmapActionBeforeEngine(createCanvasAdapter(null), action, params))
    return { action, params, answer, before, after: facts(), madeAStep: undoSteps() > steps }
  })
}

const newReach = () => ({ came: {}, failed: {}, changed: 0, unchanged: 0, stepForNothing: 0, selectionPutBack: 0, zoomed: 0 })
const count = (list, key) => { list[key] = (list[key] || 0) + 1 }

/** One call as it goes now, held to the door as it was and to its own undo. */
async function callNow(call, where, reach) {
  const before = facts()
  const steps = undoSteps()
  const answer = plain(await mindmapStepOnBoard(createCanvasAdapter(null), call.action, plain(call.params)))
  const after = facts()

  same(answer, call.answer, `answer, ${where}`)
  same(after, call.after, `board, ${where}`)
  same(before, call.before, `board before, ${where}`)

  const changed = text(before) !== text(after)
  expect(undoSteps() - steps, `undo steps, ${where}`).toBe(changed ? 1 : 0)
  if (changed) {
    history.undo()
    same(facts(), before, `undo, ${where}`)
    history.redo()
    same(facts(), after, `redo, ${where}`)
  }

  count(answer.success ? reach.came : reach.failed, call.action)
  reach[changed ? 'changed' : 'unchanged'] += 1
  if (!changed && call.madeAStep) reach.stepForNothing += 1
  if (changed && text(before.selectedIds) !== text(after.selectedIds)) reach.selectionPutBack += 1
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['Date'] })
  store().reset()
  history.clear()
  forgetGroupMemory()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("Em's mind map actions through the board engine", () => {
  it(`same answer and same board as before the switch, and an exact undo, on ${BOARDS} made-up boards`, async () => {
    const reach = newReach()
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const t = choicesFor(seed)
      const board = madeUpBoard(t)
      const calls = playAsItWas(t, board)
      startOn(board)
      if (board.camera.z !== 1) reach.zoomed += 1
      for (const [i, call] of calls.entries()) await callNow(call, `board ${seed}, call ${i + 1} (${call.action})`, reach)
    }

    for (const action of MINDMAP_STEP_ACTIONS) {
      expect(reach.came[action], `${action} came through`).toBeGreaterThanOrEqual(AT_LEAST)
      expect(reach.failed[action], `${action} failed`).toBeGreaterThanOrEqual(AT_LEAST)
    }
    expect(reach.changed).toBeGreaterThan(3000)
    expect(reach.unchanged).toBeGreaterThan(1500)
    expect(reach.stepForNothing).toBeGreaterThan(20)
    expect(reach.selectionPutBack).toBeGreaterThan(50)
    expect(reach.zoomed).toBeGreaterThan(1000)
  }, 240_000)

  // read_map had an answer through the old door. Nothing sent it there: Em's read_map is answered by the
  // runtime from her copy of the board, and read_map's own answer is held in museActions.test.js.
  it.each([
    ['read_map', '"read_map" changes nothing, so it is not a step.'],
    ['tidy_everything', 'Unsupported batch mindmap action "tidy_everything"'],
  ])('%s is not a step: it is answered with an error and leaves the board and the undo list alone', async (action, error) => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    createNode({ mapId, parentId: rootId, label: 'A' })
    history.clear()
    const before = store().shapes

    expect(await mindmapStepOnBoard(createCanvasAdapter(null), action, { mapId })).toEqual({ action, success: false, error })

    expect(store().shapes).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('a mind map action on its own, outside a list, is not one of the window\'s actions any more', async () => {
    const { rootId } = createMap({ label: 'Root' })
    history.clear()
    const before = store().shapes
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    for (const action of ['read_map', ...MINDMAP_STEP_ACTIONS]) {
      const answer = await executeEmCanvasAction(createCanvasAdapter(null), action, { nodeId: rootId, label: 'New', labels: ['A'] })
      expect(answer).toEqual({ action, success: false })
    }

    expect(store().shapes).toBe(before)
    expect(history.canUndo()).toBe(false)
  })

  it('a new map with no place of its own goes to the middle of what the person sees, as before', async () => {
    const view = { getViewportPageBounds: () => ({ x: 1000, y: 2000, w: 800, h: 600 }) }
    const placeOfRoot = async (door, params) => {
      startOn({ shapes: {}, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
      const answer = await door({ ...createCanvasAdapter(null), ...view }, 'create_map', params)
      expect(answer.success).toBe(true)
      const { x, y } = store().shapes[answer.rootId]
      return { x, y }
    }
    const now = await placeOfRoot(mindmapStepOnBoard, { label: 'Here' })
    expect(now).toEqual(await placeOfRoot(mindmapActionBeforeEngine, { label: 'Here' }))
    expect(now).toEqual(await placeOfRoot(mindmapStepOnBoard, { label: 'Here', x: 1400, y: 2300 }))
    expect(now).not.toEqual(await placeOfRoot(mindmapStepOnBoard, { label: 'Here', x: 0, y: 0 }))
  })

  it("the engine sizes a node with the window's own measure, the one the keyboard uses", () => {
    expect(engineEnv(createCanvasAdapter(null)).measureNodeSize).toBe(measureNodeSize)
  })
})
