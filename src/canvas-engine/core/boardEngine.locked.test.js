/**
 * Em leaves locked items alone (boardLocks.js). Every case runs twice: by the
 * engine on a plain board, and in the window (the real store, undo list and
 * adapter). The two must agree, and both ways back must be exact.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from './store.js'
import { history } from './history.js'
import { applyBoardBatch, revertBoardBatch } from './boardEngine.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { alignSelectedShapes } from '../rendering/contextMenuActions.js'
import { batchAction } from '../../services/canvas-actions/batchActions.js'

const store = () => useCanvasStore.getState()
const note = (id, x, y = 0, parentId = null, locked = false) => store().addShape({ id, type: 'note', x, y, w: 100, h: 100, parentId, locked, props: { content: id } })
const frame = (id, x, y, parentId = null, locked = false) => store().addShape({ id, type: 'frame', x, y, w: 600, h: 400, parentId, locked, props: { label: id } })
const group = (id, ids) => expect(store().groupShapes(ids, { id })).toBe(id)
const lock = (...ids) => ids.forEach((id) => store().updateShape(id, { locked: true }))

const manipulate = (operation, targets, params) => ({ id: operation, actionType: 'manipulate', params: { operation, targets, params } })
const update = (id, config) => ({ id: 'u', actionType: 'update', params: { id, config } })
const move = (targets, params = { dx: 10, dy: 5 }) => manipulate('move', targets, params)
const del = (targets) => manipulate('delete', targets)

const boardNow = () => {
  const { shapes, currentPageId, selectedIds, activeGroupId } = store()
  return { shapes, currentPageId, selectedIds, activeGroupId }
}
const facts = (board) => structuredClone({ shapes: board.shapes, selectedIds: [...board.selectedIds], activeGroupId: board.activeGroupId })

/** Run one step both ways. Returns its line of the receipt, the receipt, and the shapes after. */
async function run(step) {
  const start = boardNow()
  const startFacts = facts(start)
  const plain = applyBoardBatch(start, { id: 'tx', operations: [step] })
  expect(facts(revertBoardBatch(plain.board, plain.inverse)), 'the inverse').toEqual(startFacts)

  history.clear()
  const receipt = await batchAction(createCanvasAdapter(null), { batch: { id: 'tx', operations: [step] } })
  const after = facts(boardNow())
  expect(after.shapes).toEqual(facts(plain.board).shapes)
  expect(receipt.operationResults).toEqual(plain.receipt.operationResults)
  if (history.canUndo()) {
    history.undo()
    expect(facts(boardNow()), 'undo').toEqual(startFacts)
    history.redo()
    expect(facts(boardNow()), 'redo').toEqual(after)
  } else {
    expect(after, 'nothing to undo').toEqual(startFacts)
  }
  return { line: receipt.operationResults[0], receipt, shapes: after.shapes, place: (id) => [after.shapes[id].x, after.shapes[id].y] }
}

beforeEach(() => {
  store().reset()
  history.clear()
})

const STEPS = [
  ['move', { dx: 10, dy: 5 }],
  ['delete', undefined],
  ['align', { alignment: 'top' }],
  ['distribute', { axis: 'horizontal', spacing: 7 }],
  ['layout', { layout: 'column', gap: 7 }],
]

describe.each(STEPS)('%s', (operation, params) => {
  beforeEach(() => {
    note('a', 0, 0)
    note('b', 250, 40)
    note('c', 900, 90)
    note('l1', 300, -200, null, true)
    note('l2', 500, 700, null, true)
  })

  it('leaves the locked targets alone, does the rest, and names them', async () => {
    const { line, receipt, shapes } = await run(manipulate(operation, ['l1', 'a', 'b', 'l2', 'c'], params))
    expect(line).toMatchObject({ success: true, action: operation, locked: ['l1', 'l2'] })
    expect(line.deletedIds || line.manipulatedIds).toEqual(['a', 'b', 'c'])
    expect(receipt).toMatchObject({ success: true, applied: 1, errors: [] })
    expect(shapes.l1).toMatchObject({ x: 300, y: -200, locked: true })
    expect(shapes.l2).toMatchObject({ x: 500, y: 700, locked: true })

    // The rest lands as if the locked ones had not been named.
    store().reset()
    note('a', 0, 0)
    note('b', 250, 40)
    note('c', 900, 90)
    await run(manipulate(operation, ['a', 'b', 'c'], params))
    for (const id of ['a', 'b', 'c']) expect([shapes[id]?.x, shapes[id]?.y]).toEqual([store().shapes[id]?.x, store().shapes[id]?.y])
  })

  it('is not done, and says why, when every target is locked', async () => {
    const { line, receipt } = await run(manipulate(operation, ['l1', 'l2'], params))
    expect(line).toMatchObject({ success: false, action: operation, error: 'Locked, so left alone: l1, l2', locked: ['l1', 'l2'] })
    expect(receipt).toMatchObject({ success: false, applied: 0, manipulatedIds: [], deletedIds: [], errors: ['Locked, so left alone: l1, l2'] })
    expect(history.canUndo()).toBe(false)
  })

  it('says nothing about locks when none was in the way', async () => {
    const { line } = await run(manipulate(operation, ['a', 'b', 'c'], params))
    expect(line).not.toHaveProperty('locked')
  })
})

it('an align that a lock leaves with one item has nothing to line up, and is not done', async () => {
  note('a', 0, 0)
  note('l', 300, 200, null, true)
  const { line } = await run(manipulate('align', ['a', 'l'], { alignment: 'top' }))
  expect(line).toMatchObject({ success: false, locked: ['l'] })
})

describe('a step that changes the look, the words or the stacking', () => {
  beforeEach(() => {
    note('l', 0, 0, null, true)
    note('a', 300, 0)
    note('top', 600, 0)
  })

  it.each([
    ['words', { content: 'New words' }], ['rich text', { htmlContent: '<b>New</b>' }], ['a colour', { color: 'blue' }],
    ['a font', { font: 'mono' }], ['a size word', { size: 'l' }], ['a variant', { variant: 'card' }], ['a shadow', { shadow: true }],
    ['a layer', { meta: { source: 'x' } }], ['the lock', { locked: false }], ['the lock in its other name', { isLocked: false }],
    ['what it has already', { content: 'l' }], ['nothing', {}],
  ])('an update of %s leaves a locked item alone', async (_, config) => {
    const { line, shapes } = await run(update('l', config))
    expect(line).toMatchObject({ success: false, error: 'Locked, so left alone: l', locked: ['l'] })
    expect(shapes.l.locked).toBe(true)
    expect(history.canUndo()).toBe(false)
  })

  it.each([
    ['a colour', { color: 'blue' }], ['words', { content: 'New words' }], ['search and replace', { search: 'l', replace: 'm' }], ['the lock', { locked: false }], ['the lock in its other name', { isLocked: false }],
  ])('a style step of %s on a locked item is not done', async (_, params) => {
    const { line, shapes } = await run(manipulate('style', ['l'], params))
    expect(line).toMatchObject({ success: false, error: 'Locked, so left alone: l', locked: ['l'] })
    expect(shapes.l.locked).toBe(true)
  })

  it('a style step does the others and names the locked one', async () => {
    const before = structuredClone(store().shapes)
    const { line, shapes } = await run(manipulate('style', ['l', 'a'], { color: 'blue' }))
    expect(line).toMatchObject({ success: true, manipulatedIds: ['a'], locked: ['l'] })
    expect(shapes.l).toEqual(before.l)
    expect(shapes.a).not.toEqual(before.a)
  })

  it('bringToFront leaves a locked item in its layer', async () => {
    const before = structuredClone(store().shapes)
    const { line, shapes } = await run(manipulate('bringToFront', ['l', 'a']))
    expect(line).toMatchObject({ success: true, manipulatedIds: ['a'], locked: ['l'] })
    expect(shapes.l.zIndex).toBe(before.l.zIndex)
    expect(shapes.a.zIndex).toBeGreaterThan(shapes.top.zIndex)
    expect((await run(manipulate('bringToFront', ['l']))).line).toMatchObject({ success: false, locked: ['l'] })
  })

  it('a locked diagram is still drawn again from the source it has', async () => {
    store().addShape({ id: 'd', type: 'computed', x: 0, y: 500, w: 300, h: 200, locked: true, props: { kind: 'mermaid', source: 'graph TD; A-->B' } })
    const { receipt } = applyBoardBatch(boardNow(), { id: 'tx', operations: [manipulate('render', ['d'])] })
    expect(receipt.operationResults[0]).toMatchObject({ success: true })
    expect(receipt.operationResults[0]).not.toHaveProperty('locked')
  })
})

describe('an update or style step that changes a place, a size or a parent', () => {
  beforeEach(() => {
    frame('f', 0, 500)
    note('a', 0, 0)
    note('b', 300, 0)
    note('l', 600, 0, null, true)
  })

  it.each([
    ['x', { x: 40 }], ['y', { y: 40 }], ['w', { w: 300 }], ['h', { h: 300 }],
    ['width', { width: 300 }], ['height', { height: 300 }], ['a size box', { size: { w: 300, h: 300 } }],
    ['a new parent', { parentId: 'f' }], ['no parent', { parentId: null }],
    ['words beside a place', { x: 40, content: 'New words' }],
  ])('an update leaves a locked item alone: %s', async (_, config) => {
    const { line, receipt } = await run(update('l', config))
    expect(line).toMatchObject({ success: false, action: 'update', error: 'Locked, so left alone: l', locked: ['l'] })
    expect(receipt).toMatchObject({ success: false, applied: 0, errors: ['Locked, so left alone: l'] })
    expect(history.canUndo()).toBe(false)
  })

  it('an update in the flat form, without a config, is stopped too', async () => {
    const { line } = await run({ id: 'u', actionType: 'update', params: { id: 'l', x: 40 } })
    expect(line).toMatchObject({ success: false, locked: ['l'] })
  })

  it.each([
    ['a place', { x: 40 }], ['a size', { w: 300 }], ['a parent', { parentId: 'f' }], ['a colour beside a size', { color: 'blue', h: 300 }],
  ])('a style step does the rest and names the locked item: %s', async (_, params) => {
    const before = structuredClone(store().shapes)
    const { line, shapes } = await run(manipulate('style', ['a', 'l', 'b'], params))
    expect(line).toMatchObject({ success: true, locked: ['l'] })
    expect(shapes.l).toEqual(before.l)
    expect(shapes.a).not.toEqual(before.a)
    expect(shapes.b).not.toEqual(before.b)
  })

  it('a style step on only locked items is not done', async () => {
    const { line } = await run(manipulate('style', ['l'], { parentId: 'f' }))
    expect(line).toMatchObject({ success: false, error: 'Locked, so left alone: l', locked: ['l'] })
  })

  it('a style step that fails on the others keeps its own reason, and still says which was locked', async () => {
    store().addShape({ id: 'm', type: 'mindnode', x: 0, y: 900, w: 100, h: 40, props: { content: 'M' }, meta: { mindmap: { mapId: 'map', parentId: null, order: 0 } } })
    const { line } = await run(manipulate('style', ['m', 'l'], { x: 40, color: 'notacolour' }))
    expect(line).toMatchObject({ success: false, error: 'Could not resolve mindnode fill color for: m. Locked, so left alone: l' })
    expect(line).not.toHaveProperty('locked')
  })
})

describe('a create that reuses an id', () => {
  const create = (id) => ({ id: 'c', actionType: 'create', params: { id, type: 'note', content: 'New', x: 0, y: 0 } })

  it('does not replace a locked item, and says why', async () => {
    note('l', 600, 0, null, true)
    const { line } = await run(create('l'))
    expect(line).toMatchObject({ success: false, error: '"l" is on the board and locked, so a new item cannot replace it. Create it with another id.' })
  })

  it('goes through for an id that is free', async () => {
    expect((await run(create('fresh'))).line).toMatchObject({ success: true })
  })
})

describe('a frame', () => {
  beforeEach(() => {
    frame('f', 0, 0)
    note('kid', 20, 20, 'f')
    note('pinned', 200, 20, 'f', true)
  })

  it.each([
    ['a move', move(['f'])],
    ['an update of its place', { id: 'u', actionType: 'update', params: { id: 'f', config: { x: 10, y: 5 } } }],
  ])('%s leaves a locked item inside where it is', async (_, step) => {
    const { line, shapes, place } = await run(step)
    expect([place('f'), place('kid'), place('pinned')]).toEqual([[10, 5], [30, 25], [200, 20]])
    expect(shapes.pinned.parentId).toBe('f')
    expect(line).toMatchObject({ success: true, locked: ['pinned'] })
  })

  it('an align leaves a locked item inside where it is, from Em and from the menu', async () => {
    note('high', 900, -100)
    const { line, shapes } = await run(manipulate('align', ['f', 'high'], { alignment: 'top' }))
    expect([shapes.f.y, shapes.kid.y, shapes.pinned.y]).toEqual([-100, -80, 20])
    expect(line.locked).toEqual(['pinned'])
    history.undo()
    alignSelectedShapes(['f', 'high'], store(), 'top')
    expect(store().shapes).toEqual(shapes)
  })

  it('a move that names a locked item inside too names it once', async () => {
    const { line, place } = await run(move(['f', 'pinned', 'kid']))
    expect(line).toMatchObject({ manipulatedIds: ['f', 'kid'], locked: ['pinned'] })
    expect([place('kid'), place('pinned')]).toEqual([[30, 25], [200, 20]])
  })

  it('a delete sets a locked item inside free on the page', async () => {
    const { line, shapes } = await run(del(['f']))
    expect(Object.keys(shapes)).toEqual(['pinned'])
    expect(shapes.pinned).toMatchObject({ parentId: null, x: 200, y: 20, locked: true })
    expect(line).toMatchObject({ success: true, deletedIds: ['f', 'kid'], locked: ['pinned'] })
  })

  it('a locked frame inside a deleted one stays with what it holds', async () => {
    frame('inner', 50, 150, 'f', true)
    note('deep', 60, 160, 'inner')
    const { line, shapes } = await run(del(['f']))
    expect(Object.keys(shapes).sort()).toEqual(['deep', 'inner', 'pinned'])
    expect(shapes.inner.parentId).toBe(null)
    expect(shapes.deep.parentId).toBe('inner')
    expect(line.locked.sort()).toEqual(['inner', 'pinned'])
  })

  it.each([['move', move(['f'])], ['delete', del(['f'])]])('a locked frame: a %s skips it, and its contents stay', async (_, step) => {
    lock('f')
    const before = structuredClone(store().shapes)
    const { line, shapes } = await run(step)
    expect(line).toMatchObject({ success: false, locked: ['f'] })
    expect(shapes).toEqual(before)
  })
})

describe('a group with a locked member', () => {
  beforeEach(() => {
    note('a', 0)
    note('b', 200)
    note('pinned', 400)
    group('g', ['a', 'b', 'pinned'])
    lock('pinned')
  })

  it.each([[['g']], [['g', 'pinned']], [['pinned', 'g', 'a']]])('moves whole, as when the person drags it: %j', async (targets) => {
    const { line, place } = await run(move(targets))
    expect([place('g'), place('a'), place('b'), place('pinned')]).toEqual([[10, 5], [10, 5], [210, 5], [410, 5]])
    expect(line).not.toHaveProperty('locked')
  })

  it('stays put as a member named on its own', async () => {
    const { line, place } = await run(move(['a', 'pinned']))
    expect([place('a'), place('pinned')]).toEqual([[10, 5], [400, 0]])
    expect(line.locked).toEqual(['pinned'])
  })

  it('a locked group is skipped, and so is a locked member with it', async () => {
    lock('g')
    expect((await run(move(['g', 'pinned']))).line).toMatchObject({ success: false, locked: ['g', 'pinned'] })
  })

  it('a delete of the group keeps the locked member', async () => {
    const { line, shapes } = await run(del(['g']))
    expect(Object.keys(shapes)).toEqual(['pinned'])
    expect(shapes.pinned.parentId).toBe(null)
    expect(line).toMatchObject({ deletedIds: ['g', 'a', 'b'], locked: ['pinned'] })
  })

  it('in a frame that moves, the group still goes whole', async () => {
    store().addShape({ id: 'f', type: 'frame', x: -50, y: -50, w: 900, h: 400, props: {} })
    store().updateShape('g', { parentId: 'f' })
    const { line, place } = await run(move(['f']))
    expect([place('a'), place('pinned')]).toEqual([[10, 5], [410, 5]])
    expect(line).not.toHaveProperty('locked')
  })
})

describe('a locked group is left alone as a whole', () => {
  beforeEach(() => {
    note('a', 0)
    note('b', 200, 30)
    note('c', 400, 60)
    note('free', 900, 90)
    group('in', ['a', 'b'])
    group('g', ['in', 'c'])
    lock('g')
  })

  it.each(STEPS)('%s: the group, a group in it and the items in it', async (operation, params) => {
    const start = facts(boardNow()).shapes
    const { line, shapes } = await run(manipulate(operation, ['g', 'in', 'a', 'c'], params))
    expect(line).toMatchObject({ success: false, locked: ['g', 'in', 'a', 'c'] })
    expect(shapes).toEqual(start)
  })

  it.each([['move', ['in']], ['move', ['a']], ['delete', ['b']]])('%s of %j alone', async (operation, targets) => {
    const start = facts(boardNow()).shapes
    const { line, shapes } = await run(manipulate(operation, targets, { dx: 10, dy: 5 }))
    expect(line).toMatchObject({ success: false, locked: targets })
    expect(shapes).toEqual(start)
  })

  it('a place, a size or a parent for an item in it, and its id for a new item', async () => {
    const start = facts(boardNow()).shapes
    for (const config of [{ x: 5 }, { w: 300 }, { parentId: null }]) expect((await run(update('a', config))).shapes).toEqual(start)
    const { line, shapes } = await run({ id: 'n', actionType: 'create', params: { id: 'a', type: 'note', x: 0, y: 900, content: 'New' } })
    expect(line).toMatchObject({ success: false, error: '"a" is in the locked group "g", so a new item cannot replace it. Create it with another id.' })
    expect(shapes).toEqual(start)
  })

  it('a frame between the group and an item ends the hold: the frame stays, the item in it can move', async () => {
    frame('f', 0, 1000)
    note('kid', 20, 1020, 'f')
    note('beside', 900, 1000)
    group('g2', ['f', 'beside'])
    lock('g2')
    expect((await run(move(['f']))).line).toMatchObject({ success: false, locked: ['f'] })
    expect((await run(move(['kid']))).place('kid')).toEqual([30, 1025])
  })
})

it('an auto-layout frame brings the locked items it places, and does not name them', async () => {
  frame('f', 0, 0)
  store().updateShape('f', { props: { layout: { mode: 'stack', direction: 'column', gap: 10, padding: 0 } } })
  note('kid', 0, 0, 'f')
  note('l', 0, 110, 'f', true)
  const { line, place } = await run(move(['f']))
  expect(line).not.toHaveProperty('locked')
  expect([place('kid'), place('l')]).toEqual([[10, 5], [10, 115]])
  expect((await run(move(['f', 'l']))).line).not.toHaveProperty('locked')
})
