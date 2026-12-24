/**
 * @vitest-environment jsdom
 *
 * A drag into, out of or between frames is one undo step. Undo puts the whole
 * board back as it was, including which frame each item is in. Redo puts it
 * forward again. The drags here go through the canvas's own pointer code.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mountPointer } from '../../../test/support/dragOnCanvas.js'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { layoutPatches } from '../layout/flowLayout.js'
import { useInteraction } from './useInteraction.js'

const store = () => useCanvasStore.getState()
const board = () => structuredClone(store().shapes)
/** A mind-map node notes when it was last touched. Undoing a pin is a touch too, so that stamp is left out. */
const boardWithoutStamps = () => {
  const shapes = board()
  for (const s of Object.values(shapes)) delete s.meta?.mindmap?.updatedAt
  return shapes
}
const parentOf = (id) => store().shapes[id].parentId

const frame = (id, x, y, more = {}) => store().addShape({ id, type: 'frame', x, y, w: 300, h: 300, props: { label: id }, ...more })
const note = (id, x, y, more = {}) => store().addShape({ id, type: 'note', x, y, w: 100, h: 100, props: { content: id }, ...more })

let pointer

beforeEach(() => {
  store().reset()
  history.clear()
  pointer = mountPointer(useInteraction)
})

afterEach(() => {
  pointer.unmount()
  store().reset()
  history.clear()
})

/** Run the drag, check it is one step, then check undo and redo against the whole board, twice. */
function expectUndoAndRedoExact(drag, { label = 'Move shapes', read = board } = {}) {
  const before = read()
  drag()
  const after = read()
  expect(after).not.toEqual(before)
  expect(history.stack.map((step) => step.label)).toEqual([label])
  for (let round = 0; round < 2; round += 1) {
    history.undo()
    expect(read()).toEqual(before)
    history.redo()
    expect(read()).toEqual(after)
  }
}

describe('undo and redo of a drag that changes which frame an item is in', () => {
  it('a note dragged into a frame', () => {
    frame('plan', 400, 100)
    note('idea', 100, 100)
    expectUndoAndRedoExact(() => pointer.drag({ x: 150, y: 150 }, { x: 550, y: 250 }))
    expect(parentOf('idea')).toBe('plan')
    history.undo()
    expect(parentOf('idea')).toBe(null)
  })

  it('a note dragged out of a frame', () => {
    frame('plan', 400, 100)
    note('idea', 500, 200, { parentId: 'plan' })
    expectUndoAndRedoExact(() => pointer.drag({ x: 550, y: 250 }, { x: 150, y: 150 }))
    expect(parentOf('idea')).toBe(null)
    history.undo()
    expect(parentOf('idea')).toBe('plan')
  })

  it('a note dragged from one frame to another', () => {
    frame('now', 50, 100)
    frame('later', 500, 100)
    note('idea', 100, 200, { parentId: 'now' })
    expectUndoAndRedoExact(() => pointer.drag({ x: 150, y: 250 }, { x: 650, y: 250 }))
    expect(parentOf('idea')).toBe('later')
  })

  it('a note moved about inside its frame stays in it', () => {
    frame('plan', 400, 100)
    note('idea', 420, 120, { parentId: 'plan' })
    expectUndoAndRedoExact(() => pointer.drag({ x: 470, y: 170 }, { x: 560, y: 260 }))
    expect(parentOf('idea')).toBe('plan')
  })

  it('after undo the frame no longer takes the note along', () => {
    frame('plan', 400, 100)
    note('idea', 100, 100)
    pointer.drag({ x: 150, y: 150 }, { x: 550, y: 250 })
    history.undo()
    pointer.press({ x: 650, y: 350 })
    pointer.move({ x: 700, y: 420 })
    pointer.release({ x: 700, y: 420 })
    expect(store().shapes.plan.x).not.toBe(400)
    expect(store().shapes.idea).toMatchObject({ x: 100, y: 100, parentId: null })
  })

  it('several notes at once, where only some change frame', () => {
    frame('plan', 400, 100, { w: 500 })
    note('joins', 250, 150)
    note('stays-in', 450, 150, { parentId: 'plan' })
    note('stays-out', 50, 500)
    store().setSelection(['joins', 'stays-in', 'stays-out'])
    expectUndoAndRedoExact(() => pointer.drag({ x: 300, y: 200 }, { x: 500, y: 220 }))
    expect([parentOf('joins'), parentOf('stays-in'), parentOf('stays-out')]).toEqual(['plan', 'plan', null])
  })

  it('a group joins the frame as one item, and what it holds stays in the group', () => {
    frame('plan', 400, 100, { w: 500 })
    note('a', 50, 100)
    note('b', 180, 100)
    store().groupShapes(['a', 'b'], { id: 'pair' })
    history.clear()
    expectUndoAndRedoExact(() => pointer.drag({ x: 100, y: 150 }, { x: 550, y: 250 }))
    expect([parentOf('pair'), parentOf('a'), parentOf('b')]).toEqual(['plan', 'pair', 'pair'])
  })

  it('a group that holds a frame does not join that frame, so neither is the other\'s parent', () => {
    frame('plan', 100, 100)
    note('beside', 420, 150)
    store().groupShapes(['plan', 'beside'], { id: 'pair' })
    history.clear()
    expectUndoAndRedoExact(() => pointer.drag({ x: 250, y: 250 }, { x: 300, y: 300 }))
    expect([parentOf('pair'), parentOf('plan'), parentOf('beside')]).toEqual([null, 'pair', 'pair'])
    store().ungroupShapes(['pair'])
    expect([parentOf('plan'), parentOf('beside')]).toEqual([null, null])
  })

  it('a group that holds a frame, dropped on another frame, joins that one', () => {
    frame('outer', 500, 50, { w: 480, h: 600 })
    frame('plan', 20, 100, { w: 200, h: 200 })
    note('beside', 240, 150)
    store().groupShapes(['plan', 'beside'], { id: 'pair' })
    history.clear()
    expectUndoAndRedoExact(() => pointer.drag({ x: 120, y: 200 }, { x: 680, y: 300 }))
    expect([parentOf('pair'), parentOf('plan'), parentOf('beside')]).toEqual(['outer', 'pair', 'pair'])
  })

  it('two groups that each hold a frame, dropped together over each other\'s frame, do not take each other in', () => {
    frame('one', 100, 100)
    note('far-right', 700, 150)
    store().groupShapes(['one', 'far-right'], { id: 'first' })
    frame('two', 350, 150)
    note('far-left', -150, 200)
    store().groupShapes(['two', 'far-left'], { id: 'second' })
    store().setSelection(['first', 'second'])
    history.clear()
    expectUndoAndRedoExact(() => {
      pointer.pressOn('first', { x: 250, y: 250 })
      pointer.move({ x: 260, y: 260 })
      pointer.release({ x: 260, y: 260 })
    })
    const insideItself = (id) => {
      const seen = new Set()
      for (let at = parentOf(id); at != null; at = parentOf(at)) {
        if (at === id || seen.has(at)) return true
        seen.add(at)
      }
      return false
    }
    expect(Object.keys(store().shapes).filter(insideItself)).toEqual([])
    expect([parentOf('first'), parentOf('second')]).toEqual(['two', null])
  })

  it('a group already caught in such a loop is set free by its next drag', () => {
    frame('plan', 100, 100)
    note('beside', 420, 150)
    store().groupShapes(['plan', 'beside'], { id: 'pair' })
    useCanvasStore.setState({ shapes: { ...store().shapes, pair: { ...store().shapes.pair, parentId: 'plan' } } })
    history.clear()
    pointer.drag({ x: 250, y: 250 }, { x: 300, y: 300 })
    expect([parentOf('pair'), parentOf('plan')]).toEqual([null, 'pair'])
  })

  it('one item of a group, dragged over a frame on its own, stays in its group', () => {
    frame('plan', 400, 100)
    note('a', 50, 100)
    note('b', 180, 100)
    store().groupShapes(['a', 'b'], { id: 'pair' })
    history.clear()
    expectUndoAndRedoExact(() => pointer.drag({ x: 100, y: 150 }, { x: 550, y: 250 }, { ctrlKey: true, metaKey: true }))
    expect(parentOf('a')).toBe('pair')
  })

  it('a frame dragged into another frame does not join it', () => {
    frame('big', 400, 100, { w: 500, h: 500 })
    frame('small', 50, 100, { w: 200, h: 200 })
    note('inside', 60, 110, { parentId: 'small' })
    expectUndoAndRedoExact(() => pointer.drag({ x: 220, y: 270 }, { x: 720, y: 370 }))
    expect([parentOf('small'), parentOf('inside')]).toEqual([null, 'small'])
  })

  it('an arrow pulled off its notes and into a frame gets its frame and its ends back', () => {
    frame('plan', 400, 300, { w: 500 })
    note('a', 50, 50)
    note('b', 350, 50)
    store().addShape({ id: 'link', type: 'arrow', x: 150, y: 100, w: 200, h: 1, props: { startX: 0, startY: 0, endX: 200, endY: 0, routing: 'direct', startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } })
    expectUndoAndRedoExact(() => {
      pointer.pressOn('link', { x: 250, y: 100 })
      pointer.move({ x: 650, y: 450 })
      pointer.release({ x: 650, y: 450 })
    })
    expect(parentOf('link')).toBe('plan')
    expect(store().shapes.link.props.startBinding).toBeUndefined()
  })

  it('a mind-map node gets its frame, its pin and its map lock back', () => {
    frame('plan', 400, 100)
    store().addShape({ id: 'root', type: 'mindnode', x: 50, y: 100, w: 200, h: 44, props: { content: 'Root' }, meta: { mindmap: { mapId: 'm', parentId: null, order: 0, pinned: false, layoutLocked: false } } })
    expectUndoAndRedoExact(() => pointer.drag({ x: 150, y: 120 }, { x: 550, y: 250 }), { read: boardWithoutStamps })
    expect(parentOf('root')).toBe('plan')
    expect(store().shapes.root.meta.mindmap).toMatchObject({ pinned: true, layoutLocked: true })
  })

  // The layout controller runs a frame later and outside undo. Here its pass is run by hand.
  it('a note dropped in an auto-layout frame: undo, then the next layout pass, puts the board back', () => {
    const layOut = () => store().updateShapes(layoutPatches(Object.values(store().shapes)))
    frame('row', 400, 100, { w: 500, props: { label: 'row', layout: { mode: 'stack', direction: 'row', gap: 20, padding: 20, align: 'start', hug: false } } })
    note('one', 420, 120, { parentId: 'row' })
    note('two', 540, 120, { parentId: 'row' })
    note('idea', 100, 100)
    layOut()
    const before = board()

    pointer.drag({ x: 150, y: 150 }, { x: 530, y: 170 })
    layOut()
    const after = board()
    expect(parentOf('idea')).toBe('row')
    expect(after.two.x).toBeGreaterThan(before.two.x)

    history.undo()
    layOut()
    expect(board()).toEqual(before)
    history.redo()
    layOut()
    expect(board()).toEqual(after)
  })
})

describe('undo and redo of an Option-drag copy dropped on a frame', () => {
  it('the copy is in the frame again after redo', () => {
    frame('plan', 400, 100)
    note('idea', 100, 100)
    expectUndoAndRedoExact(() => pointer.drag({ x: 150, y: 150 }, { x: 550, y: 250 }, { altKey: true }), { label: 'Duplicate shapes' })
    const [copy] = store().selectedIds
    expect(copy).not.toBe('idea')
    expect([parentOf(copy), parentOf('idea')]).toEqual(['plan', null])
  })

  it('a copy dragged out of the frame is outside again after redo', () => {
    frame('plan', 400, 100)
    note('idea', 500, 200, { parentId: 'plan' })
    expectUndoAndRedoExact(() => pointer.drag({ x: 550, y: 250 }, { x: 150, y: 150 }, { altKey: true }), { label: 'Duplicate shapes' })
    const [copy] = store().selectedIds
    expect([parentOf(copy), parentOf('idea')]).toEqual([null, 'plan'])
  })

  it('a copied group is in the frame again after redo, with its items in it', () => {
    frame('plan', 400, 100, { w: 500 })
    note('a', 50, 100)
    note('b', 180, 100)
    store().groupShapes(['a', 'b'], { id: 'pair' })
    history.clear()
    expectUndoAndRedoExact(() => pointer.drag({ x: 100, y: 150 }, { x: 550, y: 250 }, { altKey: true }), { label: 'Duplicate shapes' })
    const [copy] = store().selectedIds
    expect(parentOf(copy)).toBe('plan')
    expect(Object.values(store().shapes).filter((s) => s.parentId === copy)).toHaveLength(2)
  })
})
