// @vitest-environment jsdom
/** Deleting a frame takes everything inside it, whichever way the person deletes. One undo brings it all back. */
import { beforeEach, describe, expect, it } from 'vitest'
import { mountPointer } from '../../../test/support/dragOnCanvas.js'
import { shapesBroughtForward, shapesSentToBack } from '../core/boardRules.js'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, mm } from '../mindmap/graph.js'
import { applyFlow } from '../mindmap/layout.js'
import { isTreeArrow } from '../mindmap/treeEdges.js'
import { useInteraction } from '../tools/useInteraction.js'
import { buildCanvasKeyActions } from './canvasKeymap.js'
import { copySelectedShapes, pasteShapes } from './canvasClipboard.js'
import { deleteSelectedShapes } from './contextMenuActions.js'

const s = () => useCanvasStore.getState()
const onBoard = () => Object.keys(s().shapes).sort()
const whole = () => structuredClone(s().shapes)
/** Change the stack by a board core rule, with no undo step: test setup. */
const restack = (rule, ids) => useCanvasStore.setState({ shapes: rule(s(), ids) })

function press(key) {
  const e = { key, preventDefault() {} }
  buildCanvasKeyActions({ gs: s, dimensions: { w: 1200, h: 800 } }).find((a) => a.when(e, key.toLowerCase())).run(e)
}

const WAYS = [
  ['the Delete key', () => press('Delete')],
  ['the Backspace key', () => press('Backspace')],
  ['the right-click menu', () => deleteSelectedShapes([...s().selectedIds], s())],
]

const put = (id, type, parentId = null, more = {}) => s().addShape({ id, type, parentId, x: 100, y: 100, w: 100, h: 100, props: { content: id }, ...more })

/** A frame with two notes and an arrow between them, and a note outside with an arrow into the frame. */
function filledFrame() {
  put('frame', 'frame', null, { w: 500, h: 400, props: { label: 'Plan' } })
  put('a', 'note', 'frame', { x: 120, y: 120 })
  put('b', 'note', 'frame', { x: 320, y: 120 })
  put('out', 'note', null, { x: 800, y: 120 })
  put('between', 'arrow', 'frame', { props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } })
  put('into', 'arrow', null, { props: { startBinding: { shapeId: 'out' }, endBinding: { shapeId: 'a' } } })
}

beforeEach(() => {
  s().reset()
  history.clear()
})

describe.each(WAYS)('deleting a frame with %s', (_way, remove) => {
  it('takes what is inside; one undo restores all of it and the selection; redo takes it again', () => {
    filledFrame()
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['into', 'out'])
    // An arrow from outside stays as it was, as for any deleted item.
    expect(s().shapes.into).toEqual(before.into)
    expect([...s().selectedIds]).toEqual([])
    expect(history.stack).toHaveLength(1)

    history.undo()
    expect(s().shapes).toStrictEqual(before)
    expect([...s().selectedIds]).toEqual(['frame'])
    history.redo()
    expect(onBoard()).toEqual(['into', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('takes a frame inside it, with what that holds, and a group inside it', () => {
    put('frame', 'frame')
    put('inner', 'frame', 'frame')
    put('deep', 'note', 'inner')
    put('x', 'note', 'frame')
    put('y', 'note', 'frame')
    s().groupShapes(['x', 'y'], { id: 'g' })
    put('out', 'note')
    history.clear()
    s().setSelection(['frame'])
    const before = whole()
    expect(before.g.parentId).toBe('frame')
    remove()
    expect(onBoard()).toEqual(['out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('a frame in a group: the group of two comes apart, and undo puts it together again', () => {
    put('frame', 'frame')
    put('in', 'note', 'frame')
    put('mate', 'note', null, { x: 400 })
    s().groupShapes(['frame', 'mate'], { id: 'g' })
    history.clear()
    s().setActiveGroupId('g')
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['mate'])
    expect(s().shapes.mate.parentId).toBe(null)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    expect(s().activeGroupId).toBe('g')
    expect([...s().selectedIds]).toEqual(['frame'])
  })

  it('a locked item inside stays on the board, set free; undo puts it back inside, redo frees it again', () => {
    put('frame', 'frame')
    put('in', 'note', 'frame', { locked: true })
    put('other', 'note', 'frame')
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['in'])
    expect(s().shapes.in).toStrictEqual({ ...before.in, parentId: null })
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(onBoard()).toEqual(['in'])
    expect(s().shapes.in.parentId).toBe(null)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('a locked frame inside stays with everything in it', () => {
    put('frame', 'frame')
    put('inner', 'frame', 'frame', { locked: true })
    put('deep', 'note', 'inner')
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['deep', 'inner'])
    expect(s().shapes.inner.parentId).toBe(null)
    expect(s().shapes.deep).toStrictEqual(before.deep)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('undo puts a freed locked item back at its place in the stack', () => {
    put('frame', 'frame')
    put('in', 'note', 'frame', { locked: true })
    put('inner', 'frame', 'frame', { locked: true })
    put('out', 'note')
    restack(shapesBroughtForward, ['frame'])
    history.clear()
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['in', 'inner', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('undo keeps what was written on a freed locked item since, and puts its place back', () => {
    put('frame', 'frame')
    put('in', 'note', 'frame', { locked: true })
    s().setSelection(['frame'])
    remove()
    s().updateShape('in', { props: { content: 'Written since' } })
    history.undo()
    expect(s().shapes.in).toMatchObject({ parentId: 'frame', props: { content: 'Written since' } })
  })

  it('undo gives a group back the box it had, also around an arrow to an item that was deleted before', () => {
    put('a', 'note')
    put('b', 'note', null, { x: 400 })
    put('c', 'note', null, { x: 600 })
    put('gone', 'note', null, { x: 2000, y: 900 })
    put('line', 'arrow', null, { props: { startX: 0, startY: 0, endX: 50, endY: 50, startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'gone' } } })
    s().groupShapes(['a', 'b', 'c', 'line'], { id: 'g' })
    history.clear()
    const before = whole()
    s().setSelection(['gone'])
    remove()
    const between = whole()
    s().setSelection(['c'])
    remove()
    expect(s().shapes.g.w).not.toBe(between.g.w)
    history.undo()
    expect(s().shapes).toStrictEqual(between)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('an item inside that is open for writing is closed', () => {
    put('frame', 'frame')
    put('in', 'note', 'frame')
    s().setSelection(['frame'])
    s().setEditingId('in')
    remove()
    expect(s().editingId).toBe(null)
  })

  it('without a frame: just that item goes, and undo leaves the selection empty', () => {
    filledFrame()
    s().setSelection(['a'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual(['b', 'between', 'frame', 'into', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    expect([...s().selectedIds]).toEqual([])
  })

  it('a flow map inside goes with its lines, as one plain delete', () => {
    put('frame', 'frame')
    const { mapId, rootId } = createMap({ label: 'Root', x: 0, y: 0 })
    createNode({ mapId, parentId: rootId, label: 'Child' })
    applyFlow(mapId)
    s().updateShapes(Object.keys(s().shapes).filter((id) => id !== 'frame').map((id) => ({ id, parentId: 'frame' })))
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual([])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    expect([...s().selectedIds]).toEqual(['frame'])
  })

  it('a flow line inside, with its nodes outside: the node it led to becomes a start, in one undo', () => {
    put('frame', 'frame')
    const { mapId, rootId } = createMap({ label: 'Root', x: 0, y: 0 })
    const child = createNode({ mapId, parentId: rootId, label: 'Child' })
    applyFlow(mapId)
    const line = Object.values(s().shapes).find(isTreeArrow)
    s().updateShape(line.id, { parentId: 'frame' })
    s().setSelection(['frame'])
    const before = whole()
    remove()
    expect(onBoard()).toEqual([rootId, child].sort())
    expect(mm(s().shapes[child]).parentId).toBe(null)
    history.undo()
    expect(s().shapes).toEqual(before)
    expect([...s().selectedIds]).toEqual(['frame'])
  })
})

describe('redo of a frame delete', () => {
  it('takes what is inside also when another page is open by then', () => {
    filledFrame()
    s().setSelection(['frame'])
    press('Delete')
    history.undo()
    s().setCurrentPage(s().addPage('Two'))
    history.redo()
    expect(onBoard()).toEqual(['into', 'out'])
    history.undo()
    expect([...s().selectedIds]).toEqual([])
    expect(s().shapes.a.parentId).toBe('frame')
  })

  it('takes an item that came into the frame after the undo', () => {
    filledFrame()
    s().setSelection(['frame'])
    press('Delete')
    history.undo()
    put('late', 'note', 'frame')
    history.redo()
    expect(onBoard()).toEqual(['into', 'out'])
    history.undo()
    expect(s().shapes.late.parentId).toBe('frame')
  })
})

describe('the eraser', () => {
  /** One stroke that touches each of the points. A group's own box counts as touched too, unless the group is locked. */
  function eraseAlong(...points) {
    s().setCurrentTool('eraser')
    s().setToolStyle('eraser', { mode: 'object', size: 4 })
    const pointer = mountPointer(useInteraction)
    pointer.press(points[0])
    for (const point of points) pointer.move(point)
    pointer.release(points.at(-1))
    pointer.unmount()
  }
  const eraseAt = (x, y) => eraseAlong({ x, y }, { x: x + 1, y: y + 1 })

  it('on a frame takes what is inside, also where the eraser did not touch; one undo restores all of it', () => {
    filledFrame()
    const before = whole()
    eraseAt(550, 450)
    expect(onBoard()).toEqual(['into', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(onBoard()).toEqual(['into', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('on a frame leaves a locked item inside on the board, set free; one undo puts it back inside', () => {
    filledFrame()
    s().updateShape('b', { locked: true })
    const before = whole()
    eraseAt(550, 450)
    expect(onBoard()).toEqual(['b', 'into', 'out'])
    expect(s().shapes.b.parentId).toBe(null)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(onBoard()).toEqual(['b', 'into', 'out'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('one stroke over an item of a group and then a frame: undo brings back the board from before the stroke', () => {
    put('frame', 'frame', null, { x: 100, y: 100, w: 300, h: 300 })
    put('in', 'note', 'frame', { x: 120, y: 120, locked: true })
    for (const [i, id] of ['a', 'b', 'c'].entries()) put(id, 'note', null, { x: 500 + i * 120, y: 120 })
    s().groupShapes(['a', 'b', 'c'], { id: 'g' })
    s().updateShape('g', { locked: true })
    restack(shapesBroughtForward, ['frame'])
    history.clear()
    const before = whole()
    const after = () => {
      expect(onBoard()).toEqual(['a', 'b', 'g', 'in'])
      expect(s().shapes.g.w).toBeLessThan(before.g.w)
    }
    eraseAlong({ x: 790, y: 170 }, { x: 380, y: 380 })
    after()
    const erased = whole()
    expect(history.stack).toHaveLength(1)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(s().shapes).toStrictEqual(erased)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('one stroke over a frame in a group and then the group\'s other items: undo is exact', () => {
    put('frame', 'frame', null, { x: 100, y: 100, w: 300, h: 300 })
    put('in', 'note', 'frame', { x: 120, y: 120, locked: true })
    for (const [i, id] of ['a', 'b'].entries()) put(id, 'note', null, { x: 500 + i * 120, y: 120 })
    s().groupShapes(['frame', 'a', 'b'], { id: 'g' })
    s().updateShape('g', { locked: true })
    history.clear()
    const before = whole()
    eraseAlong({ x: 380, y: 380 }, { x: 550, y: 170 })
    expect(onBoard()).toEqual(['b', 'in'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(onBoard()).toEqual(['b', 'in'])
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  const IN_FRAME = { x: 380, y: 380 }
  const ON_A = { x: 550, y: 170 }
  const ON_B = { x: 670, y: 170 }
  // `x` is in the frame, but lies outside its edges, so the eraser can touch it alone.
  const OUTSIDE = { x: 170, y: 520 }
  it.each([
    ['a member, then the frame, of a group of three', ['frame', 'a', 'b'], [ON_A, IN_FRAME]],
    ['a member, then the frame, of a group of two', ['frame', 'a'], [ON_A, IN_FRAME]],
    ['the frame, then a member, of a group of two', ['frame', 'a'], [IN_FRAME, ON_A]],
    ['every item of a group of three', ['frame', 'a', 'b'], [ON_A, ON_B, IN_FRAME]],
    ['a member of a group of three in the frame, then the frame', ['x', 'y', 'z'], [OUTSIDE, IN_FRAME]],
    ['a member of a group of two in the frame, then the frame', ['x', 'y'], [OUTSIDE, IN_FRAME]],
    ['an arrow of an open group in the frame, then the frame', ['y', 'z', 'line'], [{ x: 170, y: 620 }, IN_FRAME], { locked: false }],
    ['such an arrow, when the item it led to was deleted before', ['y', 'z', 'line'], [{ x: 170, y: 620 }, IN_FRAME], { locked: false, gone: 'b' }],
    ['a frame that was brought forward past a locked item in it', ['a', 'b'], [ON_A, IN_FRAME], { forward: true }],
  ])('one stroke over %s: undo and redo are exact', (_, members, stroke, { locked = true, gone = null, forward = false } = {}) => {
    put('frame', 'frame', null, { x: 100, y: 100, w: 300, h: 300 })
    put('in', 'note', 'frame', { x: 120, y: 120, w: 40, h: 40, locked: true })
    for (const [i, id] of ['x', 'y', 'z'].entries()) put(id, 'note', 'frame', { x: 150 + i * 60, y: id === 'x' ? 500 : 250, w: 40, h: 40 })
    for (const [i, id] of ['a', 'b'].entries()) put(id, 'note', null, { x: 500 + i * 120, y: 120 })
    // Its own box is far from the path it draws, from y to b.
    put('line', 'arrow', 'frame', { x: 150, y: 600, w: 40, h: 40, props: { startX: 0, startY: 0, endX: 40, endY: 40, startBinding: { shapeId: 'y' }, endBinding: { shapeId: 'b' } } })
    s().groupShapes(members, { id: 'g' })
    s().updateShape('g', { locked })
    if (forward) restack(shapesBroughtForward, ['frame'])
    else restack(shapesSentToBack, ['in'])
    if (gone) s().deleteShape(gone)
    history.clear()
    const before = whole()
    eraseAlong(...stroke)
    const erased = whole()
    expect(erased.frame).toBeUndefined()
    history.undo()
    expect(s().shapes).toStrictEqual(before)
    history.redo()
    expect(s().shapes).toEqual(erased)
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })

  it('an arrow that was not the frame\'s does not come back as the frame\'s', () => {
    filledFrame()
    put('loose', 'arrow', null, { x: 900, y: 400, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } })
    s().setParent('loose', null)
    const before = whole()
    eraseAt(950, 450)
    expect(s().shapes.loose).toBeUndefined()
    history.undo()
    expect(s().shapes).toStrictEqual(before)
  })
})

describe('copy, delete, paste of a frame', () => {
  it('pastes the frame alone, as copying a frame always has', () => {
    filledFrame()
    s().setSelection(['frame'])
    const clipboardRef = { current: [] }
    const pasteOffsetRef = { current: 0 }
    copySelectedShapes({ clipboardRef, pasteOffsetRef, gs: s })
    press('Delete')
    const [pasted] = pasteShapes(clipboardRef.current, 24, { dimensions: { w: 1200, h: 800 }, pasteOffsetRef })
    expect(s().shapes[pasted].type).toBe('frame')
    expect(Object.values(s().shapes).filter((shape) => shape.parentId === pasted)).toEqual([])
    expect(Object.keys(s().shapes)).toHaveLength(3)
  })
})
