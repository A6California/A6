/**
 * What Em is told when a list leaves locked items alone: the answer to the
 * tool, the turn's board check, and the line about it in her next turn. The
 * list runs on the real board store, through the bridge, as in a turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditLedger, describeEditsNotLanded } from '../server/agent-v2/memory/editsLanded.js'
import { createTurnEditCheck } from '../server/agent-v2/memory/editCheck.js'
import { createEditResultTracker, editAnswerForModel } from '../server/agent-v2/scene/editResult.js'
import { executeToolCall } from '../server/agent-v2/tools/index.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests } from '../src/runtime/action-registry.js'
import { summarizeBatch } from '../src/runtime/bulk-approval.js'
import { bridgeOnBoard, seedBoard } from './support/bridgeOnBoard.js'

const note = (id, x, y = 0, more = {}) => ({ id, type: 'note', x, y, w: 100, h: 100, props: { content: `Words ${id}` }, ...more })
const BOARD = [
  note('a', 0),
  note('b', 200, 30),
  note('c', 400, 60),
  note('budget', 600, 90, { locked: true, props: { content: 'Budget' } }),
  note('dates', 800, 10, { locked: true, props: { content: 'Dates' } }),
  { id: 'plan', type: 'frame', x: 0, y: 500, w: 600, h: 400, props: { label: 'Plan' } },
  note('kid', 20, 560, { parentId: 'plan' }),
  note('pinned', 300, 560, { parentId: 'plan', locked: true, props: { content: 'Pinned' } }),
]
const BUDGET = 'budget note "Budget"'
const LEFT_BUDGET = `Left alone because locked: ${BUDGET}. Nothing to fix or send again; the person can unlock it.`

/** One edit as in Em's turn: what she reads back, the board check, and the lines of her next turn. */
async function edit(name, args) {
  const { bridge, copy } = bridgeOnBoard()
  const index = buildBoardIndex({ shapes: copy.shapes })
  const ledger = createEditLedger({ index })
  const check = createTurnEditCheck({ index })
  const tracker = createEditResultTracker({ readBoard: (params) => bridge.readBoard(params), startShapes: copy.shapes })
  const toolCall = { name, arguments: args }
  tracker.saw(toolCall)
  const ctx = { clientBridge: bridge, getStoreState: () => copy, viewport: { x: 0, y: 0, w: 1440, h: 900 }, surfaceId: 'board', userId: 'local', userEmail: 'local', sseWriter: { write() {} }, localRuntime: true }
  const raw = await ledger.track(toolCall, () => tracker.run(toolCall, () => executeToolCall(toolCall, ctx)))
  const answer = editAnswerForModel(name, check.settle(toolCall, raw))
  const now = buildBoardIndex({ shapes: useCanvasStore.getState().shapes })
  return { answer, check: check.line(), next: describeEditsNotLanded(ledger.finish(), { mark: now, current: now }).lines }
}
const change = (...changes) => edit('change_board', { changes })
const shapes = () => useCanvasStore.getState().shapes
const place = (id) => [shapes()[id].x, shapes()[id].y]

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  seedBoard(BOARD)
})
afterEach(() => {
  vi.restoreAllMocks()
  __resetActionRegistryForTests()
})

describe('change_board', () => {
  it('a move with one locked item lands, counts what moved, and names the one it left', async () => {
    const { answer, check, next } = await change({ op: 'move', ids: ['a', 'budget'], dx: 50, dy: 0 })
    expect(answer).toMatchObject({ landed: true, applied: 1, counts: { move: 1 }, locked: [BUDGET], summary: `1 moved. One undo step. ${LEFT_BUDGET}` })
    expect([place('a'), place('budget')]).toEqual([[50, 0], [600, 90]])
    expect(check).toBe(null)
    expect(next).toEqual([])
  })

  it('a delete of only locked items is not done, and does not ask to be sent again', async () => {
    const { answer, check, next } = await change({ op: 'delete', ids: ['budget', 'dates'] })
    expect(answer).toMatchObject({ landed: false, confirmed: false, requested: 1, applied: 0 })
    expect(answer.reason).toBe(`Nothing was changed. Left alone because locked: ${BUDGET}, dates note "Dates". Nothing to fix or send again; the person can unlock them.`)
    expect(answer.reason).not.toMatch(/again, fixed|has a problem/)
    expect(check).toBe(`[Board check] 0 of 1 edit landed. a canvas program (1 change) not applied (locked, so left alone: ${BUDGET}, dates note "Dates").`)
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}; dates note "Dates"`])
    expect(Object.keys(shapes())).toHaveLength(BOARD.length)
  })

  it('a list where one step was all locked says what landed and what was left', async () => {
    const { answer, check, next } = await change({ op: 'delete', id: 'budget' }, { op: 'create', type: 'note', text: 'New' })
    expect(answer).toMatchObject({ landed: false, requested: 2, applied: 1, counts: { create: 1, delete: 0 }, reason: `1 of 2 changes applied; left alone because locked: ${BUDGET}`, summary: `1 created. One undo step. ${LEFT_BUDGET}` })
    expect(answer).not.toHaveProperty('errors')
    expect(check).toBe(`[Board check] 1 of 2 edits landed. "New" (1 of 2 changes) not applied (locked, so left alone: ${BUDGET}).`)
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}`])
  })

  it('a real failure beside a locked step is still the one to fix', async () => {
    const { answer, next } = await change({ op: 'delete', id: 'budget' }, { op: 'move', id: 'a', dx: 10, dy: 0 }, { op: 'update', id: 'b', color: 'notacolour' })
    expect(answer).toMatchObject({ landed: false, requested: 3, applied: 1, locked: [BUDGET] })
    expect(answer.errors).toEqual([expect.stringMatching(/^change 3 .*notacolour/)])
    expect(answer.summary).toBe(`1 of 3 steps landed; 1 did not (see errors). What landed stays. Send only the failed changes again, fixed. ${LEFT_BUDGET}`)
    expect(answer.reason).toMatch(/notacolour.*; left alone because locked: budget note "Budget"$/)
    expect(next[0]).toMatch(/^- From your last reply, 2 of your 3 edits are not on the board: .*notacolour.*left alone because locked/)
  })

  it.each([
    ['moved', { op: 'move', id: 'plan', dx: 1000, dy: 0 }, '1 moved'],
    ['deleted', { op: 'delete', id: 'plan' }, '1 deleted'],
  ])('a frame that is %s names the locked item it left behind', async (_, step, done) => {
    const { answer } = await change(step)
    expect(answer.landed).toBe(true)
    expect(answer.summary).toBe(`${done}. One undo step. Left alone because locked: pinned note "Pinned". Nothing to fix or send again; the person can unlock it.`)
    expect(place('pinned')).toEqual([300, 560])
  })

  it('an arrange closes the row over a locked item instead of keeping its slot', async () => {
    const { answer } = await change({ op: 'arrange', ids: ['a', 'budget', 'b', 'c'], layout: 'column', gap: 10 })
    expect(answer.counts.move).toBe(3)
    expect([place('a')[1], place('b')[1], place('c')[1]]).toEqual([0, 110, 220])
    expect(place('budget')).toEqual([600, 90])
  })

  it('names eight locked items at most, and counts the rest', async () => {
    const many = Array.from({ length: 11 }, (_, i) => note(`m${i}`, i * 150, 1500, { locked: true, props: { content: `M${i}` } }))
    seedBoard([...BOARD, ...many])
    const { answer } = await change({ op: 'move', ids: ['a', ...many.map((shape) => shape.id)], dx: 5, dy: 0 })
    expect(answer.summary).toContain('m7 note "M7" +3 more. Nothing to fix')
    expect(answer.locked).toHaveLength(11)
  })

  it.each([
    ['a locked picture keeps its caption', { picture: true }, ['caption', 'picture']],
    ['a locked caption outlives its picture', { caption: true }, ['caption']],
    ['neither locked: both go', {}, []],
  ])('deleting a picture: %s', async (_, locked, left) => {
    seedBoard([
      { id: 'picture', type: 'image', x: 0, y: 0, w: 300, h: 200, locked: Boolean(locked.picture), props: { src: '/a.png' } },
      { id: 'caption', type: 'text', x: 0, y: 208, w: 300, h: 30, locked: Boolean(locked.caption), props: { content: 'A caption' } },
      note('far', 2000),
    ])
    await change({ op: 'delete', id: 'picture' })
    expect(Object.keys(shapes()).filter((id) => id !== 'far').sort()).toEqual(left)
  })

  it('copies of locked items land where the list puts them, clear of what is there', async () => {
    const { answer } = await change({ op: 'duplicate', ids: ['budget', 'dates'] })
    expect(answer).toMatchObject({ landed: true, applied: 2 })
    expect(answer).not.toHaveProperty('locked')
    const copies = answer.createdIds.map((id) => shapes()[id])
    expect(copies.map((copy) => copy.locked)).toEqual([true, true])
    const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    for (const copy of copies) expect(Object.values(shapes()).filter((other) => other.id !== copy.id && overlaps(copy, other))).toEqual([])
  })

  it('into a frame: the rest goes in, the locked item stays where it was', async () => {
    const { answer, next } = await change({ op: 'move', ids: ['a', 'budget', 'b'], into: 'plan' })
    expect(answer).toMatchObject({ landed: false, requested: 4, applied: 3, counts: { move: 2 }, locked: [BUDGET], reason: `3 of 4 changes applied; left alone because locked: ${BUDGET}` })
    expect(answer).not.toHaveProperty('errors')
    expect([shapes().a.parentId, shapes().b.parentId, shapes().budget.parentId ?? null]).toEqual(['plan', 'plan', null])
    expect(place('budget')).toEqual([600, 90])
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}`])
  })

  it('out of a frame: a locked item inside stays inside', async () => {
    const { answer } = await change({ op: 'move', ids: ['kid', 'pinned'], x: 1500, y: 0, out: true })
    expect(answer.locked).toEqual(['pinned note "Pinned"'])
    expect([place('pinned'), shapes().pinned.parentId]).toEqual([[300, 560], 'plan'])
    expect(place('kid')).not.toEqual([20, 560])
  })

  it('a move into a frame of only a locked item is not done', async () => {
    const before = structuredClone(shapes())
    const { answer } = await change({ op: 'move', id: 'budget', into: 'plan' })
    expect(answer).toMatchObject({ landed: false, applied: 0, reason: `Nothing was changed. ${LEFT_BUDGET}` })
    expect(shapes()).toEqual(before)
  })

  it.each([
    ['a size', { w: 400 }],
    ['a size and new words', { w: 400, text: 'New words' }],
    ['a size and a colour', { w: 400, color: 'blue' }],
    ['a size and more words', { w: 400, append: 'And more' }],
    ['a size and a mark', { w: 400, highlight: 'Words' }],
    ['a frame', { into: 'plan' }],
  ])('an update that names %s leaves the whole locked item alone, and does the others', async (_, fields) => {
    const before = structuredClone(shapes())
    const { answer } = await change({ op: 'update', ids: ['a', 'budget'], ...fields })
    expect(shapes().budget).toEqual(before.budget)
    expect(shapes().a).not.toEqual(before.a)
    expect(answer).toMatchObject({ counts: { update: 1 }, locked: [BUDGET] })
    expect(answer).not.toHaveProperty('errors')
    expect(answer.summary).toMatch(/^1 updated\. /)
    expect(answer.summary.endsWith(LEFT_BUDGET)).toBe(true)
  })

  it.each([
    ['words', { text: 'New words' }, 'One undo step.'],
    ['a colour', { color: 'blue' }, 'One undo step.'],
    ['more words', { append: 'And more' }, 'Each text edit is its own undo step.'],
    ['marks', { bold: 'Words', highlight: 'Words' }, 'Each text edit is its own undo step.'],
    ['a colour and more words', { color: 'blue', append: 'And more' }, 'The list is one undo step; each text edit is its own.'],
  ])('an update of %s changes the others and names the locked item', async (_, fields, undo) => {
    const before = structuredClone(shapes())
    const { answer, check } = await change({ op: 'update', ids: ['a', 'budget'], ...fields })
    expect(shapes().budget).toEqual(before.budget)
    expect(shapes().a).not.toEqual(before.a)
    expect(answer).toMatchObject({ counts: { update: 1 }, locked: [BUDGET], summary: `1 updated. ${undo} ${LEFT_BUDGET}` })
    expect(answer).not.toHaveProperty('errors')
    expect(check || '').not.toMatch(/error/)
  })

  it.each([
    ['words', { text: 'New words' }], ['the words it has', { text: 'Budget' }], ['a colour', { color: 'blue' }],
    ['more words', { append: 'And more' }], ['marks', { bold: 'Budget', highlight: 'Budget' }],
  ])('an update of %s on only a locked item is not done, and nothing is sent for it', async (_, fields) => {
    const before = structuredClone(shapes())
    const { answer, next } = await change({ op: 'update', id: 'budget', ...fields })
    expect(answer).toMatchObject({ landed: false, confirmed: false, applied: 0, reason: `Nothing was changed. ${LEFT_BUDGET}` })
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}`])
    expect(shapes()).toEqual(before)
  })

  it('a text edit that a lock stopped is not in the words about undo', async () => {
    const { answer } = await change({ op: 'move', id: 'a', dx: 5, dy: 0 }, { op: 'update', id: 'budget', append: 'And more' })
    expect(answer).toMatchObject({ requested: 2, applied: 1, counts: { move: 1, update: 0 }, summary: `1 moved. One undo step. ${LEFT_BUDGET}` })
  })

  it.each([
    ['edit_shape_content', { shapeId: 'budget', append: 'And more' }],
    ['transform_content', { shapeId: 'budget', transform: 'bold_instances', params: { pattern: 'Budget' } }],
  ])('%s does not write to a locked item, and says why', async (name, args) => {
    const before = structuredClone(shapes())
    const { answer, next } = await edit(name, args)
    expect(answer).toMatchObject({ landed: false, reason: `Nothing was changed. ${LEFT_BUDGET}`, locked: [BUDGET] })
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}`])
    expect(shapes()).toEqual(before)
  })

  it('a new item cannot take the id of a locked one', async () => {
    const { answer } = await change({ op: 'create', type: 'note', id: 'budget', text: 'New' })
    expect(shapes().budget.props.content).toBe('Budget')
    if (answer.landed) expect(answer.createdIds).not.toContain('budget')
    else expect(answer.reason).toMatch(/budget/)
  })

  it('a group takes the others, and leaves the locked item out', async () => {
    const { answer } = await change({ op: 'group', ids: ['a', 'budget', 'b'] })
    expect(answer.locked).toEqual([BUDGET])
    expect(shapes().budget.parentId ?? null).toBe(null)
    expect(shapes().a.parentId).toBeTruthy()
    expect(shapes().a.parentId).toBe(shapes().b.parentId)
  })

  it('a group with fewer than two items that are not locked is refused in plain words', async () => {
    const { answer } = await change({ op: 'group', ids: ['a', 'budget'] })
    expect(answer.landed).toBe(false)
    expect(answer.reason).toContain('"budget" is locked, so too few are left.')
  })

  it('an ungroup leaves a locked group whole', async () => {
    useCanvasStore.getState().groupShapes(['a', 'b'], { id: 'g' })
    useCanvasStore.getState().updateShape('g', { locked: true })
    const before = structuredClone(shapes())
    const { answer } = await change({ op: 'ungroup', id: 'g' })
    expect(answer).toMatchObject({ landed: false, applied: 0 })
    expect(answer.locked).toHaveLength(1)
    expect(shapes()).toEqual(before)
  })

  it('an ungroup leaves a locked member where it is', async () => {
    useCanvasStore.getState().groupShapes(['a', 'b', 'budget'], { id: 'g' })
    const { answer } = await change({ op: 'ungroup', id: 'g' })
    expect(answer.landed).toBe(true)
    expect(place('budget')).toEqual([600, 90])
    expect(shapes()).not.toHaveProperty('g')
  })

  it('does not ask to fix a locked item that a frame moved away from', async () => {
    const { answer } = await change({ op: 'move', id: 'plan', dx: 1000, dy: 0 })
    expect(JSON.stringify(answer)).not.toMatch(/sticks out|fix these/)
  })

  it('still says so when the frame was made too small for a locked item', async () => {
    const { answer } = await change({ op: 'update', id: 'plan', w: 250 })
    expect(JSON.stringify(answer)).toMatch(/sticks out/)
  })

  it('cannot take a lock off', async () => {
    for (const word of ['locked', 'isLocked']) expect((await change({ op: 'update', id: 'budget', [word]: false })).answer.landed).toBe(false)
    expect(shapes().budget.locked).toBe(true)
  })
})

describe('change_board on a locked group', () => {
  const GROUP = 'g group "Deck"'
  const LEFT_GROUP = `Nothing was changed. Left alone because locked: ${GROUP}. Nothing to fix or send again; the person can unlock it.`
  const LEFT_A = `Nothing was changed. Left alone because locked: a note "Words a" (in the locked ${GROUP}). Nothing to fix or send again; the person can unlock it.`
  beforeEach(() => {
    useCanvasStore.getState().groupShapes(['a', 'b'], { id: 'g' })
    useCanvasStore.getState().updateShape('g', { locked: true, props: { label: 'Deck' } })
  })

  it.each([
    ['a move of the group', { op: 'move', id: 'g', dx: 50, dy: 0 }, LEFT_GROUP],
    ['a move of an item in it, which is a move of its group', { op: 'move', id: 'a', dx: 50, dy: 0 }, LEFT_GROUP],
    ['a move of the group and an item in it', { op: 'move', ids: ['g', 'a'], dx: 50, dy: 0 }, LEFT_GROUP],
    ['a move of an item in it to a place', { op: 'move', id: 'a', x: 3000, y: 3000 }, LEFT_GROUP],
    ['a move of an item in it into a frame', { op: 'move', id: 'a', into: 'plan' }, LEFT_A],
    ['a delete of the group', { op: 'delete', id: 'g' }, LEFT_GROUP],
    ['a delete of an item in it', { op: 'delete', id: 'a' }, LEFT_A],
    ['an ungroup', { op: 'ungroup', id: 'g' }, LEFT_GROUP],
    ['a size for an item in it', { op: 'update', id: 'a', w: 300 }, LEFT_A],
    ['a row of the items in it', { op: 'arrange', ids: ['a', 'b'], layout: 'row', gap: 90 }, null],
    ['a line-up of the items in it', { op: 'align', ids: ['a', 'b'], align: 'top' }, null],
  ])('%s does nothing, and says so', async (_, step, reason) => {
    const before = structuredClone(shapes())
    const { answer, next } = await change(step)
    expect(shapes()).toEqual(before)
    expect(answer).toMatchObject({ landed: false, applied: 0 })
    if (reason) expect(answer.reason).toBe(reason)
    else expect(answer.locked).toEqual([`a note "Words a" (in the locked ${GROUP})`, `b note "Words b" (in the locked ${GROUP})`])
    expect(next).toEqual([expect.stringMatching(/^- Left alone in your last reply because they are locked/)])
  })

  it.each([
    ['words', { text: 'New words' }], ['a colour', { color: 'blue' }], ['more words', { append: 'And more' }], ['marks', { bold: 'Words' }],
  ])('%s for an item in it: not written, and the group is named', async (_, fields) => {
    const before = structuredClone(shapes())
    const { answer } = await change({ op: 'update', id: 'a', ...fields })
    expect(answer).toMatchObject({ landed: false, applied: 0, reason: LEFT_A })
    expect(shapes()).toEqual(before)
  })

  it('a line-up with an item in it moves only the others', async () => {
    const { answer } = await change({ op: 'align', ids: ['a', 'c', 'kid'], align: 'top' })
    expect([place('a'), place('b')]).toEqual([[0, 0], [200, 30]])
    expect(place('c')[1]).toBe(place('kid')[1])
    expect(answer).toMatchObject({ landed: true, counts: { move: 2 }, locked: [`a note "Words a" (in the locked ${GROUP})`] })
  })

  it('a group inside it, and what that group holds, are left alone too', async () => {
    seedBoard(BOARD)
    useCanvasStore.getState().groupShapes(['a', 'b'], { id: 'in' })
    useCanvasStore.getState().groupShapes(['in', 'c'], { id: 'g' })
    useCanvasStore.getState().updateShape('g', { locked: true })
    const before = structuredClone(shapes())
    for (const step of [{ op: 'move', id: 'in', dx: 9, dy: 0 }, { op: 'move', id: 'a', dx: 9, dy: 0 }, { op: 'delete', id: 'in' }, { op: 'ungroup', id: 'in' }]) {
      expect((await change(step)).answer).toMatchObject({ landed: false, applied: 0 })
      expect(shapes()).toEqual(before)
    }
  })

  it('a new item cannot take the id of an item in it', async () => {
    const { answer } = await change({ op: 'create', type: 'note', id: 'a', text: 'New' })
    expect(shapes().a.props.content).toBe('Words a')
    if (answer.landed) expect(answer.createdIds).not.toContain('a')
    else expect(answer.reason).toMatch(/\ba\b/)
  })

  it('a group of items in it is refused, and the group stays as it was', async () => {
    const before = structuredClone(shapes())
    const { answer } = await change({ op: 'group', ids: ['a', 'b', 'c'] })
    expect(answer.landed).toBe(false)
    expect(shapes()).toEqual(before)
  })

  it('goes along with a frame that moves, but an item in it that is locked itself stays', async () => {
    seedBoard(BOARD)
    useCanvasStore.getState().addShape(note('kid2', 150, 560, { parentId: 'plan' }))
    useCanvasStore.getState().groupShapes(['kid', 'kid2', 'pinned'], { id: 'g' })
    useCanvasStore.getState().updateShape('g', { locked: true })
    const { answer } = await change({ op: 'move', id: 'plan', dx: 1000, dy: 0 })
    expect([place('kid'), place('kid2'), place('pinned')]).toEqual([[1020, 560], [1150, 560], [300, 560]])
    expect(answer.locked).toEqual(['pinned note "Pinned"'])
  })
})

describe('change_board places around locked items', () => {
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

  it.each([['row'], ['column'], ['grid']])('a %s at a place starts there with the first item that can move', async (layout) => {
    const { answer } = await change({ op: 'arrange', ids: ['budget', 'a', 'b'], layout, x: 2000, y: 2000 })
    expect(place('a')).toEqual([2000, 2000])
    expect(place('budget')).toEqual([600, 90])
    expect(answer.counts.move).toBe(2)
  })

  it('a grid counts its columns from the items that move', async () => {
    seedBoard([note('a', 0), note('b', 200), note('c', 400), note('d', 600), ...['l1', 'l2', 'l3', 'l4', 'l5'].map((id, i) => note(id, i * 200, 900, { locked: true }))])
    await change({ op: 'arrange', ids: ['l1', 'l2', 'l3', 'l4', 'l5', 'a', 'b', 'c', 'd'], layout: 'grid', x: 2000, y: 2000 })
    expect(new Set(['a', 'b', 'c', 'd'].map((id) => place(id)[0])).size).toBe(2)
  })

  it('a move beside something keeps clear of a locked item, also one the move names', async () => {
    seedBoard([note('a', 0), note('anchor', 0, 1000), note('L', 0, 1148, { locked: true })])
    await change({ op: 'move', ids: ['a', 'L'], side: 'below', anchor: 'anchor' })
    expect(place('L')).toEqual([0, 1148])
    expect(place('a')).not.toEqual([0, 0])
    expect(overlap(shapes().a, shapes().L)).toBe(false)
  })

  it('a locked item far away does not shift the ones that move', async () => {
    const at = async (more, ids) => {
      seedBoard([note('a', 0), note('anchor', 0, 1000), ...more])
      await change({ op: 'move', ids, side: 'right', anchor: 'anchor' })
      return place('a')
    }
    expect(await at([note('L', -4000, -4000, { locked: true })], ['a', 'L'])).toEqual(await at([], ['a']))
  })

  it('a new item does not land on a locked one that the list tried to delete', async () => {
    seedBoard([note('a', 0), note('L', 600, 90, { locked: true })])
    const { answer } = await change({ op: 'delete', id: 'L' }, { op: 'create', type: 'note', text: 'New', x: 600, y: 90 })
    expect(overlap(shapes()[answer.createdIds[0]], shapes().L)).toBe(false)
  })
})

describe('the counts leave out what was not done', () => {
  it('a line-up with one item left does not count that item', async () => {
    const { answer } = await change({ op: 'align', ids: ['a', 'budget'], align: 'top' }, { op: 'move', id: 'b', dx: 5, dy: 0 })
    expect(place('a')).toEqual([0, 0])
    expect(answer).toMatchObject({ applied: 1, counts: { move: 1 } })
    expect(answer.summary).toMatch(/^1 moved\. /)
  })

  it('an item that a later change moved is counted once', async () => {
    const { answer } = await change({ op: 'align', ids: ['a', 'budget'], align: 'top' }, { op: 'move', id: 'a', dx: 5, dy: 0 })
    expect(answer.counts.move).toBe(1)
  })
})

describe('change_board on another page than the open one', () => {
  let home
  let two
  const store = () => useCanvasStore.getState()
  beforeEach(() => {
    home = store().currentPageId
    two = store().addPage('Two')
    store().setCurrentPage(two)
    for (const [i, id] of ['m1', 'm2', 'm3'].entries()) store().addShape(note(id, i * 200))
  })

  it('deleting a group keeps a locked item deep inside it, and names it', async () => {
    store().groupShapes(['m1', 'm2'], { id: 'in' })
    store().groupShapes(['in', 'm3'], { id: 'out' })
    store().updateShape('m1', { locked: true })
    store().setCurrentPage(home)
    const { answer } = await change({ op: 'delete', id: 'out' })
    expect(['m1', 'm2', 'm3', 'in', 'out'].filter((id) => shapes()[id])).toEqual(['m1'])
    expect(answer.locked).toEqual(['m1 note "Words m1"'])
  })

  it('deleting a frame takes what is in it', async () => {
    store().addShape({ id: 'f2', type: 'frame', x: 0, y: 500, w: 600, h: 400, props: {} })
    for (const id of ['m1', 'm2']) store().updateShape(id, { parentId: 'f2' })
    store().updateShape('m2', { locked: true })
    store().setCurrentPage(home)
    await change({ op: 'delete', id: 'f2' })
    expect(['f2', 'm1', 'm2', 'm3'].filter((id) => shapes()[id])).toEqual(['m2', 'm3'])
    expect(shapes().m2.parentId ?? null).toBe(null)
  })

  it('moving a frame brings what is in it', async () => {
    store().addShape({ id: 'f2', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: {} })
    store().updateShape('m1', { parentId: 'f2' })
    store().setCurrentPage(home)
    await change({ op: 'move', id: 'f2', dx: 70, dy: 0 })
    expect(place('m1')).toEqual([70, 0])
  })
})

describe('execute_canvas_program', () => {
  const remove = (...ids) => edit('execute_canvas_program', { program: { version: 1, anchors: [], steps: [{ op: 'deleteShapes', ids }] } })

  it('says in its warnings which items it left', async () => {
    const { answer } = await remove('a', 'budget')
    expect(answer).toMatchObject({ landed: true, deletedIds: ['a'], warnings: [`Left alone because locked: ${BUDGET}`] })
  })

  it('is not done when every item is locked', async () => {
    const { answer, check, next } = await remove('budget', 'dates')
    expect(answer).toMatchObject({ landed: false, applied: 0, failed: 0, reason: `Nothing was changed. Left alone because locked: ${BUDGET}, dates note "Dates". Nothing to fix or send again; the person can unlock them.` })
    expect(answer.errors ?? []).toEqual([])
    expect(check).toContain(`(locked, so left alone: ${BUDGET}, dates note "Dates")`)
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}; dates note "Dates"`])
  })

  it('a program with one step all locked says what was left, not that a step failed', async () => {
    const { answer, next } = await edit('execute_canvas_program', { program: { version: 1, anchors: [], steps: [{ op: 'deleteShapes', ids: ['budget'] }, { op: 'deleteShapes', ids: ['a'] }] } })
    expect(answer).toMatchObject({ landed: false, applied: 1, failed: 0, locked: [BUDGET], warnings: [`Left alone because locked: ${BUDGET}`] })
    expect(answer.errors ?? []).toEqual([])
    expect(answer).not.toHaveProperty('error')
    expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${BUDGET}`])
  })
})

describe('mind_map', () => {
  const mind = (id, parentId, x, y, order, more = {}) => ({ id, type: 'mindnode', x, y, w: 168, h: 44, props: { content: id }, meta: { mindmap: { mapId: 'm', parentId, order, author: 'human' } }, ...more })
  const LEFT = 'Left alone because locked: Costs mindnode "Costs". Nothing to fix or send again; the person can unlock it.'
  const parentOf = (id) => shapes()[id].meta.mindmap.parentId
  beforeEach(() => {
    seedBoard([
      mind('Trip', null, 0, 0, 0),
      mind('Food', 'Trip', 300, -100, 1000),
      mind('Costs', 'Food', 700, 333, 1000, { locked: true }),
      mind('Hotel', 'Costs', 1000, 333, 1000),
      mind('Fun', 'Trip', 300, 100, 2000),
    ])
  })
  /** A change that must leave the locked node as it was, and come back exactly on undo. */
  async function mindMap(args) {
    history.clear()
    const before = structuredClone(shapes())
    const out = await edit('mind_map', args)
    if (shapes().Costs) expect([place('Costs'), shapes().Costs.w, shapes().Costs.h]).toEqual([[700, 333], 168, 44])
    const after = structuredClone(shapes())
    if (history.canUndo()) {
      history.undo()
      expect(shapes(), 'undo').toEqual(before)
      history.redo()
      expect(shapes(), 'redo').toEqual(after)
    } else expect(after).toEqual(before)
    return out
  }

  it('move_map moves the other nodes and names the locked one', async () => {
    const { answer, check } = await mindMap({ action: 'move_map', nodeId: 'Trip', dx: 50, dy: 0 })
    expect(answer).toMatchObject({ confirmed: true, moved: 4, locked: ['Costs mindnode "Costs"'], note: LEFT })
    expect(place('Trip')).toEqual([50, 0])
    expect(check).toBe(null)
  })

  it('confirm_delete of a branch keeps a locked node and what hangs under it', async () => {
    const { answer } = await mindMap({ action: 'confirm_delete', nodeId: 'Food' })
    expect(answer).toMatchObject({ confirmed: true, deleted: ['Food'], note: LEFT })
    expect([parentOf('Costs'), parentOf('Hotel')]).toEqual([null, 'Costs'])
  })

  it('confirm_delete of a locked node is not done, and does not ask to be sent again', async () => {
    const { answer, check, next } = await mindMap({ action: 'confirm_delete', nodeId: 'Costs' })
    expect(answer).toMatchObject({ confirmed: false, reason: `Nothing was changed. ${LEFT}`, locked: ['Costs mindnode "Costs"'] })
    expect(shapes()).toHaveProperty('Costs')
    expect(check).toContain('locked, so left alone: Costs mindnode "Costs"')
    expect(next).toEqual(['- Left alone in your last reply because they are locked (the person can unlock them): Costs mindnode "Costs"'])
  })

  it('propose_delete marks only what would go', async () => {
    const { answer } = await mindMap({ action: 'propose_delete', nodeId: 'Food' })
    expect(answer).toMatchObject({ confirmed: true, ids: ['Food'], note: LEFT })
    expect((await mindMap({ action: 'propose_delete', nodeId: 'Costs' })).answer.confirmed).toBe(false)
  })

  it('restructure leaves a locked node under its parent, and moves nothing onto it', async () => {
    const { answer } = await mindMap({ action: 'restructure', moves: [{ nodeId: 'Costs', newParentId: 'Fun' }, { nodeId: 'Hotel', newParentId: 'Fun' }] })
    expect(answer).toMatchObject({ confirmed: true, moved: 1, note: LEFT })
    expect([parentOf('Costs'), parentOf('Hotel')]).toEqual(['Food', 'Fun'])
    expect((await mindMap({ action: 'restructure', moves: [{ nodeId: 'Food', newParentId: 'Costs' }] })).answer.confirmed).toBe(false)
  })

  it.each([
    ['rename_node', { action: 'rename_node', nodeId: 'Costs', label: 'Prices' }],
    ['annotate', { action: 'annotate', nodeId: 'Costs', note: 'Check this' }],
    ['summarize_subtree', { action: 'summarize_subtree', nodeId: 'Costs', gist: 'Short', collapse: true }],
  ])('%s of a locked node is not done', async (_, args) => {
    const before = structuredClone(shapes())
    expect((await mindMap(args)).answer).toMatchObject({ confirmed: false, reason: `Nothing was changed. ${LEFT}` })
    expect(shapes()).toEqual(before)
  })

  it('a locked link keeps its label, and the other links are made', async () => {
    const link = (toId, label) => mindMap({ action: 'link', links: [{ fromId: 'Fun', toId, label }] })
    const [{ id }] = (await link('Food', 'then')).answer.links
    useCanvasStore.getState().updateShape(id, { locked: true })
    expect((await link('Food', 'before')).answer.confirmed).toBe(false)
    const { answer } = await mindMap({ action: 'link', links: [{ fromId: 'Fun', toId: 'Food', label: 'before' }, { fromId: 'Fun', toId: 'Hotel' }] })
    expect(answer).toMatchObject({ confirmed: true, links: [{ toId: 'Hotel' }] })
    expect(answer.locked).toHaveLength(1)
    expect(shapes()[id].props.label).toBe('then')
  })

  it('a new group node takes the others', async () => {
    const { answer } = await mindMap({ action: 'restructure', group: { nodeIds: ['Costs', 'Fun'], parentId: 'Trip', label: 'Both' } })
    expect(answer).toMatchObject({ confirmed: true, note: LEFT })
    expect([parentOf('Costs'), parentOf('Fun')]).toEqual(['Food', answer.groupId])
    expect((await mindMap({ action: 'restructure', group: { nodeIds: ['Costs'], parentId: 'Trip', label: 'One' } })).answer.confirmed).toBe(false)
  })

  it.each([
    ['set_direction', { action: 'set_direction', nodeId: 'Trip', direction: 'down' }],
    ['a flow', { action: 'set_direction', nodeId: 'Trip', direction: 'flow' }],
    ['set_spacing', { action: 'set_spacing', nodeId: 'Trip', gap: 200 }],
    ['create_nodes', { action: 'create_nodes', parentId: 'Fun', labels: ['One', 'Two'] }],
    ['rename_node', { action: 'rename_node', nodeId: 'Fun', label: 'A much longer label than it had before' }],
    ['a collapse', { action: 'summarize_subtree', nodeId: 'Fun', gist: 'Short', collapse: true }],
  ])('%s lays out the others around the locked node, and names it', async (_, args) => {
    const { answer } = await mindMap(args)
    expect(answer).toMatchObject({ confirmed: true, locked: ['Costs mindnode "Costs"'], note: LEFT })
  })

  describe('a Flow with a locked line', () => {
    const lineTo = (childId) => Object.values(shapes()).find((item) => item.type === 'arrow' && item.meta?.mindEdge?.childId === childId)
    let line
    beforeEach(async () => {
      await edit('mind_map', { action: 'set_direction', nodeId: 'Trip', direction: 'flow' })
      line = lineTo('Fun').id
    })

    it.each([
      ['turned into a tree', { action: 'set_direction', nodeId: 'Trip', direction: 'down' }],
      ['collapsed over the line', { action: 'summarize_subtree', nodeId: 'Trip', gist: 'Short', collapse: true }],
      ['left without the node the line leads to', { action: 'confirm_delete', nodeId: 'Fun' }],
    ])('is not %s, and Em is told which line stopped it', async (_, args) => {
      useCanvasStore.getState().updateShape(line, { locked: true })
      const before = structuredClone(shapes())
      const { answer, check, next } = await mindMap(args)
      const named = `${line} arrow`
      expect(answer).toMatchObject({ confirmed: false, locked: [named], reason: `Nothing was changed. Left alone because locked: ${named}. Nothing to fix or send again; the person can unlock it.` })
      expect(check).toContain(`locked, so left alone: ${named}`)
      expect(next).toEqual([`- Left alone in your last reply because they are locked (the person can unlock them): ${named}`])
      expect(shapes()).toEqual(before)
      expect(history.canUndo()).toBe(false)
    })

    it('a delete that the line stops asks nobody, and a proposal marks nothing', async () => {
      const remove = { operations: [{ actionType: 'mindmap', params: { action: 'confirm_delete', nodeId: 'Trip' } }] }
      expect(summarizeBatch(remove, { shapes: shapes() }).counts.delete).toBe(3)
      useCanvasStore.getState().updateShape(line, { locked: true })
      expect(summarizeBatch(remove, { shapes: shapes() }).total).toBe(0)
      const before = structuredClone(shapes())
      const { answer } = await mindMap({ action: 'propose_delete', nodeId: 'Fun' })
      expect(answer).toMatchObject({ confirmed: false, locked: [`${line} arrow`] })
      expect(shapes()).toEqual(before)
    })

    it('counts a line in a locked group as locked', async () => {
      useCanvasStore.getState().groupShapes([line, lineTo('Food').id], { id: 'lines' })
      useCanvasStore.getState().updateShape('lines', { locked: true })
      const before = structuredClone(shapes())
      const { answer } = await mindMap({ action: 'set_direction', nodeId: 'Trip', direction: 'down' })
      expect(answer).toMatchObject({ confirmed: false, locked: ['lines group'] })
      expect(shapes()).toEqual(before)
    })

    it('still turns when no line is locked, and still makes room when a locked line stays', async () => {
      useCanvasStore.getState().updateShape(line, { locked: true })
      expect((await mindMap({ action: 'set_spacing', nodeId: 'Trip', gap: 200 })).answer.confirmed).toBe(true)
      expect((await mindMap({ action: 'create_nodes', parentId: 'Fun', labels: ['One'] })).answer.confirmed).toBe(true)
      expect(shapes()[line].locked).toBe(true)
      useCanvasStore.getState().updateShape(line, { locked: false })
      expect((await mindMap({ action: 'set_direction', nodeId: 'Trip', direction: 'down' })).answer.confirmed).toBe(true)
      expect(shapes()[line]).toBeUndefined()
    })
  })

  it('set_spacing counts only the nodes that moved', async () => {
    const before = structuredClone(shapes())
    const { answer } = await mindMap({ action: 'set_spacing', nodeId: 'Trip', gap: 200 })
    expect(answer.moved).toBe(Object.keys(before).filter((id) => String(place(id)) !== String([before[id].x, before[id].y])).length)
  })

  it('a map in a locked group is left alone, and named with that group', async () => {
    useCanvasStore.getState().groupShapes(['Food', 'Fun'], { id: 'g' })
    useCanvasStore.getState().updateShape('g', { locked: true })
    const before = structuredClone(shapes())
    for (const args of [{ action: 'move_map', nodeId: 'Trip', dx: 50, dy: 0 }, { action: 'confirm_delete', nodeId: 'Fun' }, { action: 'restructure', moves: [{ nodeId: 'Fun', newParentId: 'Food' }] }]) {
      const { answer } = await mindMap(args)
      expect(answer.confirmed).toBe(false)
      expect(answer.locked).toContain('Fun mindnode "Fun" (in the locked g group)')
      expect(shapes()).toEqual(before)
    }
  })

  it('a change_board move of the whole map says how many nodes moved', async () => {
    const { answer } = await change({ op: 'move', id: 'Trip', dx: 40, dy: 0 })
    expect(answer.counts.move).toBe(4)
    expect(JSON.stringify(answer)).toContain("Moved 4 of the mind-map's 5 nodes together; the locked ones stayed.")
    expect(JSON.stringify(answer)).not.toContain('Moved all')
  })
})
