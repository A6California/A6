import { describe, it, expect, beforeEach } from 'vitest'
import { history } from '../core/history'
import { commitTextEditHistory } from './commitTextEditHistory'

function makeStore(initialProps) {
  const shapes = {
    'note-1': { id: 'note-1', type: 'note', w: 240, h: 240, props: { ...initialProps } },
  }
  return {
    shapes,
    getState() {
      return this
    },
    updateShape(id, updates) {
      const shape = shapes[id]
      if (!shape) return
      shapes[id] = {
        ...shape,
        ...updates,
        props: { ...shape.props, ...(updates.props || {}) },
      }
      // Honor undefined htmlContent as delete (mergeShapeProps parity for this test)
      if (updates.props && updates.props.htmlContent === undefined) {
        delete shapes[id].props.htmlContent
      }
    },
  }
}

describe('commitTextEditHistory', () => {
  beforeEach(() => {
    history.clear()
  })

  it('pushes undo that restores prior htmlContent (heading after list toggle)', () => {
    const before = {
      content: 'Title',
      htmlContent: '<h2><strong>Title</strong></h2>',
    }
    const after = {
      content: 'Title',
      htmlContent: '<ul><li><p><strong>Title</strong></p></li></ul>',
    }
    const store = makeStore(after)
    expect(
      commitTextEditHistory({ store, shapeId: 'note-1', before, after }),
    ).toBe(true)

    history.undo()
    expect(store.shapes['note-1'].props.htmlContent).toBe(before.htmlContent)

    history.redo()
    expect(store.shapes['note-1'].props.htmlContent).toBe(after.htmlContent)
  })

  it('no-ops when before and after are identical', () => {
    const props = { content: 'A', htmlContent: '<p>A</p>' }
    const store = makeStore(props)
    expect(
      commitTextEditHistory({ store, shapeId: 'note-1', before: props, after: props }),
    ).toBe(false)
    expect(history.canUndo()).toBe(false)
  })

  it('restores height with text in one undo step (A6-375)', () => {
    const before = {
      content: 'Hi',
      htmlContent: '<p>Hi</p>',
      w: 240,
      h: 240,
    }
    const after = {
      content: 'Hi there friend this is a longer note',
      htmlContent: '<p>Hi there friend this is a longer note</p>',
      w: 240,
      h: 400,
    }
    const store = makeStore(after)
    store.shapes['note-1'].w = after.w
    store.shapes['note-1'].h = after.h

    expect(
      commitTextEditHistory({ store, shapeId: 'note-1', before, after, label: 'Edit note' }),
    ).toBe(true)

    history.undo()
    expect(store.shapes['note-1'].props.content).toBe('Hi')
    expect(store.shapes['note-1'].h).toBe(240)
    expect(store.shapes['note-1'].w).toBe(240)

    history.redo()
    expect(store.shapes['note-1'].props.content).toBe(after.content)
    expect(store.shapes['note-1'].h).toBe(400)
  })
})
