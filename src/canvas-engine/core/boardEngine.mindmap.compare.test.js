/**
 * Em's mind map tool as it reaches the board today, against the board engine's
 * mindmap step.
 *
 * Each case makes up a board with one or two mind maps on it and a chain of 1
 * to 4 mind map calls. The calls go through the window's door as it was before
 * it switched to the engine (test/support/windowMindmapBeforeEngine.js), on the
 * real store, one store write at a time. The same calls then go through
 * the engine as mindmap steps, on a plain copy of the board, one after the
 * other. After every call the two must hold the same shapes, selection and open
 * group, and the step's line must carry the answer the window gave. The window
 * puts `action` and `success` around the action's own answer. Those two are
 * taken off and held to the line's `success`, and the rest must be the line's
 * `mindmap`.
 *
 * Also held, after every step: the engine's undo gives back the board from
 * before, a call that fails changes nothing, the ids on the receipt are true, and
 * the board the engine was given is as it was. And the whole chain sent as one
 * batch ends with the same board as the steps one by one.
 *
 * Both sides size nodes by the estimate (measureCore.js): there is no canvas in
 * these tests. A test of its own checks that a measure passed in `env` is used.
 * The clock stands still, and new ids are counted from the same start on each side.
 *
 * Not compared: the window's undo list, and where a new map goes when nobody
 * said (the window fills in the middle of the view before the step is made).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { getLayoutMode, getMapIds } from '../mindmap/graphCore.js'
import { MINDMAP_ACTIONS, applyMindmapAction } from '../mindmap/mapActions.js'
import { mapOnBoard } from '../mindmap/mapBoard.js'
import { estimatedNodeMeasure } from '../mindmap/measureCore.js'
import { choicesFor, madeUpMindMapShapes, madeUpMindMapStepCall } from '../../../test/support/madeUpMindMaps.js'
import { mindmapActionBeforeEngine } from '../../../test/support/windowMindmapBeforeEngine.js'
import { ENGINE_STEPS, applyBoardBatch, revertBoardBatch } from './boardEngine.js'
import { forgetGroupMemory } from './boardRules.js'
import { MINDMAP_STEP_ACTIONS, STEP_KINDS, STEP_RECEIPT_FIELDS, batchShapeProblems, stepName } from './boardSteps.js'
import { history } from './history.js'
import { useCanvasStore } from './store.js'

const madeIds = vi.hoisted(() => ({ count: 0 }))
vi.mock('../utils/nanoid', async (original) => ({ ...(await original()), nanoid: () => `made${++madeIds.count}` }))

const BOARDS = 3000
/** How often each action must come through, and fail, for the comparison to mean something. */
const AT_LEAST = 40
const ENV = { measureNodeSize: estimatedNodeMeasure.measureNodeSize }

const plain = (value) => JSON.parse(JSON.stringify(value))
/** The board as plain values, to compare. */
const facts = ({ shapes, currentPageId, selectedIds, activeGroupId }) => plain({ shapes, currentPageId, selectedIds: [...selectedIds], activeGroupId: activeGroupId ?? null })
const stepOf = (action, params, id = 'step') => ({ id, actionType: 'mindmap', params: { action, ...params } })

/** toEqual, with a quick way through for the many that are the same text. */
function same(a, b, what) {
  if (JSON.stringify(a) !== JSON.stringify(b)) expect(a, what).toEqual(b)
}

/** Nothing in it can be changed any more. A Set cannot be frozen: its values are compared instead. */
function frozen(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(frozen)
  }
  return value
}

/** Every string in a value. Field names are not in it. */
function stringsOf(value) {
  const found = new Set()
  JSON.parse(JSON.stringify(value), (_key, each) => {
    if (typeof each === 'string') found.add(each)
    return each
  })
  return found
}

/** A made-up board. On some, items are selected and a group is open. */
function madeUpBoard(t) {
  const shapes = madeUpMindMapShapes(t)
  const ids = Object.keys(shapes)
  return {
    shapes,
    currentPageId: 'page-1',
    selectedIds: new Set(t.chance(0.6) ? [t.pick(ids), t.pick(ids)] : []),
    activeGroupId: shapes.group && t.chance(0.5) ? 'group' : null,
  }
}

/** Each side starts with the same ids to come and no group remembered from another board. */
function freshStart() {
  madeIds.count = 0
  forgetGroupMemory()
}

/** The chain through the window's door. Each call is made up from the board as it is by then. */
function playInTheWindow(t, board) {
  freshStart()
  history.clear()
  useCanvasStore.setState({ ...board, shapes: structuredClone(board.shapes), selectedIds: new Set(board.selectedIds) })
  return Array.from({ length: t.int(1, 4) }, () => {
    const [action, params] = plain(madeUpMindMapStepCall(t, useCanvasStore.getState().shapes))
    const { action: said, success, ...answer } = mindmapActionBeforeEngine(createCanvasAdapter(null), action, params)
    expect(said).toBe(action)
    return { action, params, success, answer: plain(answer), after: facts(useCanvasStore.getState()) }
  })
}

/** What the lists on a step's line must hold, worked out here from the two boards. */
function trueIds(before, after, step, answer) {
  const named = stringsOf([step.params, answer])
  // Moving a whole map names the map, so every node in it.
  const nodes = Object.values(after).filter((shape) => shape.type === 'mindnode')
  if (step.params.action === 'move_map') for (const node of nodes) if (node.meta?.mindmap?.mapId === answer.mapId) named.add(node.id)
  const changed = Object.keys(after).filter((id) => before[id] && !isSame(before[id], after[id]))
  // A grid address only restates x and y: a shape that gained one and nothing else is not listed as updated.
  const toSee = changed.filter((id) => !isSame(butGridAddress(before[id]), butGridAddress(after[id])))
  return {
    createdIds: Object.keys(after).filter((id) => !before[id]).sort(),
    updatedIds: toSee.filter((id) => named.has(id)).sort(),
    deletedIds: Object.keys(before).filter((id) => !after[id]).sort(),
    unnamed: changed.filter((id) => !named.has(id)),
  }
}

const sortedFields = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedFields(value[key])]))
  : value)
const isSame = (a, b) => JSON.stringify(sortedFields(a)) === JSON.stringify(sortedFields(b))
const butGridAddress = ({ meta, ...rest }) => ({ ...rest, meta: { ...meta, gridAddress: null } })

/** Hold the lists on a line, and in the whole receipt, to what happened. Returns what happened. */
function checkIds(before, after, step, { receipt }, where) {
  const line = receipt.operationResults[0]
  const { unnamed, ...lists } = trueIds(before.shapes, after.shapes, step, line.mindmap)
  for (const [key, ids] of Object.entries(lists)) {
    if (line.success) same([...line[key]].sort(), ids, `${key}, ${where}`)
    else expect(line[key], `${key} of a failed step, ${where}`).toBeUndefined()
    same([...receipt[key]].sort(), ids, `${key} of the batch, ${where}`)
  }
  expect(line.manipulatedIds, where).toBeUndefined()
  const all = [...receipt.createdIds, ...receipt.updatedIds, ...receipt.deletedIds]
  expect(new Set(all).size, `no id in two lists, ${where}`).toBe(all.length)
  return { ...lists, unnamed }
}

const newReach = () => ({ came: {}, failed: {}, locked: 0, lockedRefusals: 0, putBack: 0, failedOn: [], flow: 0, links: 0, linesDrawn: 0, linesGone: 0, unnamed: 0, updated: 0, selectionChanged: 0 })
const count = (list, key) => { list[key] = (list[key] || 0) + 1 }

/** True when an action that fails had already written a part of its work. */
function leavesHalfDone(board, { action, params }) {
  const at = mapOnBoard(board)
  applyMindmapAction(at, action, params)
  return at.board !== board
}

/** Note what one step reached, for the test's own floor. */
function noteReach(reach, call, before, after, ids) {
  count(call.success ? reach.came : reach.failed, call.action)
  if (call.answer.locked) reach[call.success ? 'locked' : 'lockedRefusals'] += 1
  if (!call.success) {
    reach.failedOn.push([before, call])
    return
  }
  // A locked node that was moved and put back is a new object with the same values.
  if ((call.answer.locked || []).some((id) => before.shapes[id] !== after.shapes[id] && isSame(before.shapes[id], after.shapes[id]))) reach.putBack += 1
  const isArrow = (shapes) => (id) => shapes[id].type === 'arrow'
  if (getMapIds(after.shapes).some((id) => getLayoutMode(after.shapes, id) === 'flow')) reach.flow += 1
  if (call.answer.links) reach.links += 1
  if (call.action !== 'link' && ids.createdIds.some(isArrow(after.shapes))) reach.linesDrawn += 1
  if (ids.deletedIds.some(isArrow(before.shapes))) reach.linesGone += 1
  if (ids.unnamed.length) reach.unnamed += 1
  if (ids.updatedIds.length) reach.updated += 1
  if (before.selectedIds.size !== after.selectedIds.size) reach.selectionChanged += 1
}

/** One call through the engine, held to what the window did with it. Returns the next board. */
function stepLikeTheWindow(board, call, where, reach) {
  const step = frozen(stepOf(call.action, call.params))
  const before = facts(board)
  const applied = applyBoardBatch(frozen(board), { operations: [step] }, ENV)
  const line = applied.receipt.operationResults[0]

  same(facts(applied.board), call.after, `board, ${where}`)
  same(plain(line.mindmap), call.answer, `answer, ${where}`)
  expect({ success: line.success, action: line.action, error: line.error }, where).toEqual({ success: call.success, action: 'mindmap', error: call.answer.error })
  expect(line.locked, where).toEqual(call.answer.locked ? [...new Set(call.answer.locked)] : undefined)
  if (!call.success) {
    expect(applied.board.shapes, `a failed step changes nothing, ${where}`).toBe(board.shapes)
    same(call.after, before, `a failed call changes nothing in the window, ${where}`)
  }

  same(facts(revertBoardBatch(applied.board, applied.inverse)), before, `undo, ${where}`)
  same(facts(board), before, `the board given, ${where}`)
  noteReach(reach, call, board, applied.board, checkIds(board, applied.board, step, applied, where))
  return applied.board
}

function checkReach(reach) {
  // Asked only now: running an action again uses up new ids.
  const halfDone = reach.failedOn.filter(([board, call]) => leavesHalfDone(board, call)).length
  for (const action of MINDMAP_STEP_ACTIONS) {
    expect(reach.came[action], `${action} came through`).toBeGreaterThanOrEqual(AT_LEAST)
    expect(reach.failed[action], `${action} failed`).toBeGreaterThanOrEqual(AT_LEAST)
  }
  expect(reach.locked).toBeGreaterThan(400)
  expect(reach.lockedRefusals).toBeGreaterThan(200)
  expect(reach.putBack).toBeGreaterThan(100)
  expect(halfDone).toBeGreaterThan(50)
  expect(reach.flow).toBeGreaterThan(1500)
  expect(reach.links).toBeGreaterThan(50)
  expect(reach.linesDrawn).toBeGreaterThan(300)
  expect(reach.linesGone).toBeGreaterThan(100)
  expect(reach.unnamed).toBeGreaterThan(1500)
  expect(reach.updated).toBeGreaterThan(1000)
  expect(reach.selectionChanged).toBeGreaterThan(50)
}

describe('a mindmap step does what the window does for Em', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['Date'] })
    useCanvasStore.getState().reset()
    history.clear()
    freshStart()
  })
  afterEach(() => vi.useRealTimers())

  it(`same board and answer after every call, an exact undo and true ids, on ${BOARDS} made-up boards`, () => {
    const reach = newReach()
    for (let seed = 1; seed <= BOARDS; seed += 1) {
      const t = choicesFor(seed)
      const start = madeUpBoard(t)
      const calls = playInTheWindow(t, start)

      freshStart()
      let board = start
      calls.forEach((call, i) => {
        board = stepLikeTheWindow(board, call, `board ${seed}, call ${i + 1}: ${call.action} ${JSON.stringify(call.params)}`, reach)
      })

      freshStart()
      const whole = applyBoardBatch(start, { operations: calls.map(({ action, params }, i) => stepOf(action, params, `s${i}`)) }, ENV)
      same(facts(whole.board), facts(board), `board ${seed}: the chain as one batch`)
      same(facts(revertBoardBatch(whole.board, whole.inverse)), facts(start), `board ${seed}: undo of the chain`)
      expect(whole.receipt.applied).toBe(calls.filter((call) => call.success).length)
    }
    checkReach(reach)
  }, 240_000)
})

// ── Plain cases ───────────────────────────────────────────────────────────────

const node = (id, parentId, extra = {}) => ({
  id, type: 'mindnode', pageId: 'page-1', parentId: null, x: 0, y: 0, w: 168, h: 44, rotation: 0, locked: false, zIndex: 1,
  props: { content: id }, meta: { mindmap: { mapId: 'map', parentId, order: 1000, layoutMode: 'tree', ...extra } },
})
const boardOf = (...shapes) => frozen({ shapes: Object.fromEntries(shapes.map((shape) => [shape.id, shape])), currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null })
const run = (board, params, env) => applyBoardBatch(board, { operations: [{ id: 's', actionType: 'mindmap', params }] }, env)

describe('a mindmap step', () => {
  const board = boardOf(node('root', null), node('a', 'root'), node('b', 'root'))

  it.each([
    ['an action nobody knows', { action: 'paint' }, 'Unsupported batch mindmap action "paint"'],
    ['a name every object has', { action: 'toString' }, 'Unsupported batch mindmap action "toString"'],
    ['read_map, which changes nothing', { action: 'read_map', mapId: 'map' }, '"read_map" changes nothing, so it is not a step.'],
    ['no action', { nodeId: 'a' }, 'A mindmap step needs an action.'],
    ['no params', undefined, 'A mindmap step needs an action.'],
  ])('refuses %s', (_what, params, error) => {
    const applied = run(board, params)
    expect(applied.board.shapes).toBe(board.shapes)
    expect(applied.receipt.operationResults).toEqual([{ id: 's', actionType: 'mindmap', action: 'mindmap', success: false, error }])
    expect(applied.receipt).toMatchObject({ success: false, applied: 0, errors: [error] })
  })

  it('sizes a node by the measure it is given, and by the estimate without one', () => {
    const rename = { action: 'rename_node', nodeId: 'a', label: 'Budget' }
    expect(run(board, rename, { measureNodeSize: () => ({ w: 251, h: 77 }) }).board.shapes.a).toMatchObject({ w: 251, h: 77 })
    expect(run(board, rename).board.shapes.a).toMatchObject(estimatedNodeMeasure.measureNodeSize('Budget'))
  })

  it('does not list a locked node that was only put back where it was', () => {
    // No grid address yet, as on an older board: the put-back gives it one, and that is no change to see.
    const held = boardOf(node('root', null), { ...node('a', 'root'), x: 400, y: 300, locked: true }, node('b', 'root'))
    expect(held.shapes.a.meta.gridAddress).toBeUndefined()
    const { receipt, board: after } = run(held, { action: 'set_direction', nodeId: 'a', direction: 'down' })
    const [line] = receipt.operationResults
    expect(line).toMatchObject({ success: true, locked: ['a'] })
    expect(after.shapes.a).toMatchObject({ x: 400, y: 300 })
    expect(line.updatedIds).not.toContain('a')
  })

  it('does list a locked node that was set free when the branch above it was deleted', () => {
    const held = boardOf(node('root', null), node('a', 'root'), { ...node('kept', 'a'), locked: true })
    const { receipt, board: after } = run(held, { action: 'confirm_delete', nodeId: 'a' })
    const [line] = receipt.operationResults
    expect(line).toMatchObject({ success: true, locked: ['kept'] })
    expect(after.shapes.a).toBeUndefined()
    expect(after.shapes.kept.meta.mindmap.parentId).not.toBe('a')
    expect(line.updatedIds).toContain('kept')
  })

  it('names a locked node it was asked to change, and does the steps after it', () => {
    const held = boardOf(node('root', null), { ...node('a', 'root'), locked: true })
    const { receipt, board: after } = applyBoardBatch(held, { operations: [stepOf('annotate', { nodeId: 'a', note: 'x' }, '1'), stepOf('annotate', { nodeId: 'root', note: 'y' }, '2')] })
    const error = 'Locked, so left alone: a'
    expect(receipt.operationResults[0]).toEqual({ id: '1', actionType: 'mindmap', action: 'mindmap', success: false, error, locked: ['a'], mindmap: { error, locked: ['a'] } })
    expect(receipt.operationResults[1]).toMatchObject({ success: true, updatedIds: ['root'] })
    expect(after.shapes.root.meta.mindmap.note).toBe('y')
  })

  it('names a locked item once, however often the action did', () => {
    const held = boardOf(node('root', null), node('a', 'root'), node('b', 'root'), {
      id: 'join', type: 'arrow', pageId: 'page-1', parentId: null, x: 0, y: 0, w: 1, h: 1, rotation: 0, locked: true, zIndex: 1, meta: {},
      props: { startX: 0, startY: 0, endX: 1, endY: 1, startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } },
    })
    const link = { fromId: 'a', toId: 'b', label: 'x' }
    const line = run(held, { action: 'link', links: [link, link] }).receipt.operationResults[0]
    expect(line.mindmap.locked).toEqual(['join', 'join'])
    expect(line.locked).toEqual(['join'])
  })

  it('a field name is not an item it names', () => {
    // Here `note` is the name of a field in the params, and also the id of an item.
    const withNote = boardOf(node('root', null), node('note', 'root'), node('a', 'root'))
    const { receipt, board: after } = run(withNote, { action: 'set_direction', mapId: 'map', direction: 'down', note: 1 })
    expect(after.shapes.note.y).not.toBe(withNote.shapes.note.y)
    expect(receipt.updatedIds).toEqual([])
  })

  it.each([
    ['its id', { mapId: 'map' }],
    ['one of its nodes', { nodeId: 'a' }],
  ])('moving a whole map, by %s, names every node that moved, and nothing else', (_by, target) => {
    const other = { ...node('other', null), meta: { mindmap: { mapId: 'map2', parentId: null, order: 0 } } }
    const flow = boardOf(node('root', null, { layoutMode: 'flow' }), node('a', 'root'), { ...node('b', 'a'), locked: true }, node('c', 'a'), other)
    // A Flow draws a line from each step to the next. They are not nodes, so they are not named.
    const drawn = run(flow, { action: 'set_direction', mapId: 'map', direction: 'flow' }).board
    expect(Object.values(drawn.shapes).some((shape) => shape.type === 'arrow')).toBe(true)
    const { receipt } = run(drawn, { action: 'move_map', ...target, dx: 40, dy: 7 })
    expect(receipt.updatedIds).toEqual(['root', 'a', 'c'])
    expect(receipt.operationResults[0]).toMatchObject({ updatedIds: ['root', 'a', 'c'], locked: ['b'] })
  })

  it('moving a map to where it is names no node', () => {
    // Moved once first: a first write also notes where on the board's grid a node is.
    const moved = run(board, { action: 'move_map', mapId: 'map', dx: 40, dy: 7 }).board
    const { receipt } = run(moved, { action: 'move_map', mapId: 'map', dx: 0, dy: 0 })
    expect(receipt.operationResults[0]).toMatchObject({ success: true, updatedIds: [] })
  })

  it('tidying a map does not name the nodes it moved', () => {
    const { receipt, board: after } = run(board, { action: 'set_spacing', mapId: 'map', gap: 200 })
    expect(after.shapes.a.x).not.toBe(board.shapes.a.x)
    expect(receipt.updatedIds).toEqual([])
  })

  it('without x and y, a new map is at the origin', () => {
    const { receipt, board: after } = run(boardOf(), { action: 'create_map', label: 'Plan' })
    expect(after.shapes[receipt.operationResults[0].mindmap.rootId]).toMatchObject({ x: 0, y: 0 })
  })
})

describe('the mindmap step in the vocabulary', () => {
  it('takes every mind map action but read_map', () => {
    expect([...MINDMAP_STEP_ACTIONS, 'read_map'].sort()).toEqual([...MINDMAP_ACTIONS].sort())
  })

  it('is a kind of step the engine applies, with a receipt field of its own', () => {
    expect(STEP_KINDS).toContain('mindmap')
    expect(ENGINE_STEPS).toContain('mindmap')
    expect(STEP_RECEIPT_FIELDS).toContain('mindmap')
  })

  it('is named by its kind, and only with an action a step can take', () => {
    for (const action of MINDMAP_STEP_ACTIONS) expect(stepName(stepOf(action, {}))).toBe('mindmap')
    expect(stepName(stepOf('read_map', {}))).toBe(null)
    expect(stepName({ actionType: 'mindmap' })).toBe(null)
    expect(batchShapeProblems({ operations: [stepOf('annotate', {}), stepOf('read_map', {})] })).toEqual(['Step 2 is mindmap "read_map", which is not a step a batch can take.'])
  })
})
