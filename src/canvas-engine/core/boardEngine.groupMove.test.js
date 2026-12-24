/**
 * Em moves a group: every item in it ends exactly as far from where it began
 * as was asked, once. The batches run as they do in the window: the real
 * store, the real undo list, the real adapter.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from './store.js'
import { history } from './history.js'
import { computeGroupBounds } from './groups.js'
import { applyBoardBatch, revertBoardBatch } from './boardEngine.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'
import { compileChanges } from '../../../server/agent-v2/tools/changeBoard.js'

const store = () => useCanvasStore.getState()
const note = (id, x, y = 0, parentId = null) => store().addShape({ id, type: 'note', x, y, w: 100, h: 100, parentId, props: { content: id } })
const frame = (id, x, y, parentId = null) => store().addShape({ id, type: 'frame', x, y, w: 600, h: 400, parentId, props: { label: id } })
const group = (id, ids) => expect(store().groupShapes(ids, { id })).toBe(id)

const manipulate = (operation, targets, params) => ({ id: operation, actionType: 'manipulate', params: { operation, targets, params } })
const move = (targets, params) => manipulate('move', targets, params)

const boardNow = () => {
  const { shapes, currentPageId, selectedIds, activeGroupId } = store()
  return { shapes, currentPageId, selectedIds, activeGroupId }
}
const facts = (board) => structuredClone({ shapes: board.shapes, selectedIds: [...board.selectedIds], activeGroupId: board.activeGroupId })
const placesOf = (shapes) => Object.fromEntries(Object.values(shapes).map((s) => [s.id, [s.x, s.y]]))

/**
 * Run the steps in the window and return where everything is after. On the way:
 * each group's box fits its items, and both ways back (the window's undo and
 * the engine's own inverse) put the board back exactly.
 */
async function run(...operations) {
  const start = boardNow()
  const startFacts = facts(start)
  const plain = applyBoardBatch(start, { id: 'tx', operations })
  expect(facts(revertBoardBatch(plain.board, plain.inverse))).toEqual(startFacts)

  history.clear()
  const receipt = await batchAction(createCanvasAdapter(null), { batch: { id: 'tx', operations } })
  expect(receipt.errors).toEqual([])
  const { shapes } = store()
  expect(placesOf(plain.board.shapes)).toEqual(placesOf(shapes))
  for (const shape of Object.values(shapes).filter((s) => s.type === 'group')) {
    const { x, y, w, h } = shape
    expect({ x, y, w, h }, `the box of ${shape.id}`).toEqual(computeGroupBounds(shapes, shape.id))
  }
  history.undo()
  expect(facts(boardNow())).toEqual(startFacts)
  history.redo()
  return placesOf(store().shapes)
}

describe('Em moves a group', () => {
  beforeEach(() => {
    store().reset()
    note('a', 0)
    note('b', 200)
    group('g0', ['a', 'b'])
  })

  const shifted = { g0: [10, 5], a: [10, 5], b: [210, 5] }

  it('by a distance, naming only the group', async () => {
    expect(await run(move(['g0'], { dx: 10, dy: 5 }))).toEqual(shifted)
  })

  it.each([[['g0', 'a', 'b']], [['a', 'b', 'g0']], [['b', 'g0']], [['g0', 'a']]])('by a distance, naming the group and items in it: %j', async (targets) => {
    expect(await run(move(targets, { dx: 10, dy: 5 }))).toEqual(shifted)
  })

  it('by a distance, as the server compiles her change', async () => {
    const { operations } = compileChanges({ changes: [{ op: 'move', ids: ['g0'], dx: 10, dy: 5 }] }, { shapes: store().shapes })
    expect(operations[0].params.targets).toEqual(['g0', 'a', 'b'])
    expect(await run(...operations)).toEqual(shifted)
  })

  it.each([[['g0']], [['g0', 'a', 'b']], [['b', 'g0']]])('to a place: %j', async (targets) => {
    expect(await run(move(targets, { x: 500, y: 300 }))).toEqual({ g0: [500, 300], a: [500, 300], b: [700, 300] })
    expect(await run(move(targets, { toX: 50, toY: 30 }))).toEqual({ g0: [50, 30], a: [50, 30], b: [250, 30] })
  })

  it('with an update that gives the group a new x and y', async () => {
    expect(await run({ id: 'u', actionType: 'update', params: { id: 'g0', config: { x: 500, y: 300 } } }))
      .toEqual({ g0: [500, 300], a: [500, 300], b: [700, 300] })
  })

  it('and then one of its items in a later step', async () => {
    expect(await run(move(['g0'], { dx: 10, dy: 0 }), move(['a'], { dx: 5, dy: 0 })))
      .toEqual({ g0: [15, 0], a: [15, 0], b: [210, 0] })
  })

  it('together with a free note', async () => {
    note('free', 900)
    expect(await run(move(['g0', 'free'], { dx: 10, dy: 5 }))).toEqual({ ...shifted, free: [910, 5] })
  })

  it.each([[['g0', 'low']], [['g0', 'a', 'low']]])('by aligning it: %j', async (targets) => {
    note('low', 700, 400)
    expect(await run(manipulate('align', targets, { alignment: 'bottom' })))
      .toEqual({ g0: [0, 400], a: [0, 400], b: [200, 400], low: [700, 400] })
  })

  it('by distributing it', async () => {
    note('left', -500)
    note('right', 1000)
    // From -500 to 1100, items 100 + 300 + 100 wide: gaps of 550, so the group starts at 150.
    expect(await run(manipulate('distribute', ['left', 'g0', 'right'], { axis: 'horizontal' })))
      .toEqual({ left: [-500, 0], g0: [150, 0], a: [150, 0], b: [350, 0], right: [1000, 0] })
  })

  it('by laying it out in a column', async () => {
    note('top', 1000, 1000)
    expect(await run(manipulate('layout', ['top', 'g0'], { layout: 'column', gap: 40 })))
      .toEqual({ top: [1000, 1000], g0: [1000, 1140], a: [1000, 1140], b: [1200, 1140] })
  })
})

describe('groups and frames inside each other', () => {
  beforeEach(() => store().reset())

  /** Each id's place after, less its place before. */
  async function shifts(...operations) {
    const before = placesOf(store().shapes)
    const after = await run(...operations)
    return Object.fromEntries(Object.entries(after).map(([id, [x, y]]) => [id, [x - before[id][0], y - before[id][1]]]))
  }
  const all = (by) => Object.fromEntries(Object.keys(store().shapes).map((id) => [id, by]))

  function groupInFrame() {
    frame('f', 0, 0)
    note('a', 50, 50, 'f')
    note('b', 250, 50, 'f')
    group('g', ['a', 'b'])
    expect(store().shapes.g.parentId).toBe('f')
  }

  // The frame carries the group whichever of its items are named with it, first or last in the row.
  it.each([[['f']], [['f', 'g']], [['f', 'a']], [['f', 'b']], [['f', 'g', 'b']], [['f', 'g', 'a', 'b']]])('a frame with a group in it: %j', async (targets) => {
    groupInFrame()
    expect(await shifts(move(targets, { dx: 10, dy: 5 }))).toEqual(all([10, 5]))
  })

  it('a frame with a group in it, by an update and by aligning', async () => {
    groupInFrame()
    expect(await shifts({ id: 'u', actionType: 'update', params: { id: 'f', config: { x: 10, y: 5 } } })).toEqual(all([10, 5]))
    note('low', 900, 905)
    expect(await shifts(manipulate('align', ['f', 'low'], { alignment: 'top' }))).toEqual({ ...all([0, 0]), low: [0, -900] })
    expect(await shifts(move(['low'], { dx: 0, dy: -100 }), manipulate('align', ['f', 'low'], { alignment: 'top' })))
      .toEqual(all([0, -100]))
  })

  it.each([[['g']], [['g', 'f']], [['f', 'g']], [['g', 'f', 'k', 'n']], [['k', 'g']]])('a group with a frame in it: %j', async (targets) => {
    frame('f', 0, 0)
    note('k', 50, 50, 'f')
    note('n', 700)
    group('g', ['f', 'n'])
    expect(await shifts(move(targets, { dx: 10, dy: 5 }))).toEqual(all([10, 5]))
  })

  it('a group with a frame in it, by aligning both', async () => {
    frame('f', 0, 0)
    note('k', 50, 50, 'f')
    note('n', 700)
    group('g', ['f', 'n'])
    note('high', 1000, -100)
    expect(await shifts(manipulate('align', ['g', 'f', 'high'], { alignment: 'top' })))
      .toEqual({ ...all([0, -100]), high: [0, 0] })
  })

  it('a locked group with a frame in it: aligning leaves the group, the frame and its items', async () => {
    frame('f', 0, 0)
    note('k', 50, 50, 'f')
    note('n', 700)
    group('g', ['f', 'n'])
    store().updateShape('g', { locked: true })
    note('high', 1000, -100)
    note('low', 1200, 40)
    expect(await shifts(manipulate('align', ['g', 'f', 'low', 'high'], { alignment: 'top' })))
      .toEqual({ ...all([0, 0]), low: [0, -140] })
  })

  it.each([[['outer']], [['outer', 'inner', 'a', 'b', 'c']], [['c', 'inner', 'outer']]])('a group in a group: %j', async (targets) => {
    note('a', 0)
    note('b', 200)
    note('c', 400)
    group('inner', ['a', 'b'])
    group('outer', ['inner', 'c'])
    expect(store().shapes.inner.parentId).toBe('outer')
    expect(await shifts(move(targets, { dx: 10, dy: 5 }))).toEqual(all([10, 5]))
  })

  it('a group in a group, moving only the inner one', async () => {
    note('a', 0)
    note('b', 200)
    note('c', 400)
    group('inner', ['a', 'b'])
    group('outer', ['inner', 'c'])
    // The outer box starts where its first item does, so it follows.
    expect(await shifts(move(['inner'], { dx: 10, dy: 0 }))).toEqual({ ...all([10, 0]), c: [0, 0] })
  })
})
