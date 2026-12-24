/**
 * @vitest-environment jsdom
 *
 * Regression tests for A6-481: body-dragging a bound arrow unbinds it in place;
 * Undo must restore both position and startBinding/endBinding in a single step,
 * and Redo must re-apply the unbind and dragged position.
 */
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { resolveArrowEndpoints } from '../utils/connectorGeometry.js'
import { useInteraction } from './useInteraction.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null
}
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
}

const VIEW = { left: 0, top: 0, width: 1000, height: 800 }

function pointerEvent(viewport, overrides = {}) {
  return {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    pressure: 0,
    clientX: 0,
    clientY: 0,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    target: viewport,
    currentTarget: viewport,
    stopPropagation() {},
    preventDefault() {},
    ...overrides,
  }
}

function mountHook() {
  const viewport = document.createElement('div')
  viewport.tabIndex = 0
  viewport.getBoundingClientRect = () => ({
    x: VIEW.left,
    y: VIEW.top,
    left: VIEW.left,
    top: VIEW.top,
    right: VIEW.left + VIEW.width,
    bottom: VIEW.top + VIEW.height,
    width: VIEW.width,
    height: VIEW.height,
    toJSON() {},
  })
  viewport.setPointerCapture = () => {}
  viewport.releasePointerCapture = () => {}
  document.body.appendChild(viewport)

  const viewportRef = { current: viewport }
  const api = {
    viewport,
    handlers: null,
    unmount() {
      act(() => {
        root.unmount()
      })
      host.remove()
      viewport.remove()
    },
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  function Harness() {
    useCanvasStore()
    api.handlers = useInteraction({ viewportRef, onCursorChange() {} })
    return null
  }

  act(() => {
    root.render(createElement(Harness))
  })

  return api
}

function store() {
  return useCanvasStore.getState()
}

function seedConnectedPair(arrowOverrides = {}) {
  act(() => {
    const s = store()
    s.addShape({
      id: 'note-a',
      type: 'note',
      x: 100,
      y: 200,
      w: 120,
      h: 80,
      props: { content: 'A' },
    })
    s.addShape({
      id: 'note-b',
      type: 'note',
      x: 400,
      y: 200,
      w: 120,
      h: 80,
      props: { content: 'B' },
    })
    const { props: propOverrides, ...shapeOverrides } = arrowOverrides
    s.addShape({
      id: 'arr-1',
      type: 'arrow',
      x: 100,
      y: 200,
      w: 300,
      h: 80,
      props: {
        startX: 0,
        startY: 0,
        endX: 300,
        endY: 0,
        routing: 'direct',
        strokeWidth: 4,
        arrowheadEnd: 'arrow',
        startBinding: { shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } },
        endBinding: { shapeId: 'note-b' },
        ...propOverrides,
      },
      ...shapeOverrides,
    })
  })
}

function dragArrowViaPointerDown(session, from, to) {
  act(() => {
    session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: from.x, clientY: from.y }))
  })
  act(() => {
    session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: to.x, clientY: to.y }))
  })
  act(() => {
    session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: to.x, clientY: to.y }))
  })
}

function dragArrowViaBodyStart(session, id, from, to) {
  act(() => {
    session.handlers.onLineBodyStart(id, pointerEvent(session.viewport, { clientX: from.x, clientY: from.y }))
  })
  act(() => {
    session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: to.x, clientY: to.y }))
  })
  act(() => {
    session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: to.x, clientY: to.y }))
  })
}

describe('bound arrow body-drag undo (A6-481)', () => {
  let session

  beforeEach(() => {
    store().reset()
    history.clear()
    session = mountHook()
  })

  afterEach(() => {
    session?.unmount()
    session = null
    store().reset()
    history.clear()
  })

  it('restores bindings, stored endpoints, and position in one undo step after body-drag via pointerdown', () => {
    seedConnectedPair()
    const initialEndpoints = resolveArrowEndpoints(store().shapes['arr-1'], store().shapes, 1)
    const mid = {
      x: (initialEndpoints.start.x + initialEndpoints.end.x) / 2,
      y: (initialEndpoints.start.y + initialEndpoints.end.y) / 2,
    }

    dragArrowViaPointerDown(session, mid, { x: mid.x, y: mid.y + 60 })

    const afterDrag = store().shapes['arr-1']
    expect(afterDrag.y).toBe(260)
    expect(afterDrag.props.startBinding).toBeUndefined()
    expect(afterDrag.props.endBinding).toBeUndefined()
    expect(history.stack).toHaveLength(1)

    act(() => {
      history.undo()
    })

    const afterUndo = store().shapes['arr-1']
    expect(afterUndo.x).toBe(100)
    expect(afterUndo.y).toBe(200)
    expect(afterUndo.props.startX).toBe(0)
    expect(afterUndo.props.startY).toBe(0)
    expect(afterUndo.props.endX).toBe(300)
    expect(afterUndo.props.endY).toBe(0)
    expect(afterUndo.props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(afterUndo.props.endBinding).toEqual({ shapeId: 'note-b' })
    expect(history.canUndo()).toBe(false)

    // Moving note-b after undo must drag the arrow's end with it.
    act(() => {
      store().updateShape('note-b', { y: 360 })
    })
    const followed = resolveArrowEndpoints(store().shapes['arr-1'], store().shapes, 1)
    expect(followed.end.y).toBeCloseTo(400, 1)

    // Redo re-applies the unbind and dragged position.
    act(() => {
      store().updateShape('note-b', { y: 200 })
      history.redo()
    })
    const afterRedo = store().shapes['arr-1']
    expect(afterRedo.y).toBe(260)
    expect(afterRedo.props.startBinding).toBeUndefined()
    expect(afterRedo.props.endBinding).toBeUndefined()
    const redoneEndpoints = resolveArrowEndpoints(afterRedo, store().shapes, 1)
    expect(redoneEndpoints.start.y).toBeCloseTo(initialEndpoints.start.y + 60, 1)
    expect(redoneEndpoints.end.y).toBeCloseTo(initialEndpoints.end.y + 60, 1)

    // A second undo restores bindings cleanly again.
    act(() => {
      history.undo()
    })
    expect(store().shapes['arr-1'].props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(store().shapes['arr-1'].props.endBinding).toEqual({ shapeId: 'note-b' })
  })

  it('restores bindings when body-drag starts via onLineBodyStart (hit/handles SVG layer)', () => {
    seedConnectedPair()
    dragArrowViaBodyStart(session, 'arr-1', { x: 310, y: 230 }, { x: 310, y: 310 })

    expect(store().shapes['arr-1'].props.startBinding).toBeUndefined()
    expect(store().shapes['arr-1'].props.endBinding).toBeUndefined()
    expect(history.stack).toHaveLength(1)

    act(() => {
      history.undo()
    })

    const restored = store().shapes['arr-1']
    expect(restored.x).toBe(100)
    expect(restored.y).toBe(200)
    expect(restored.props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(restored.props.endBinding).toEqual({ shapeId: 'note-b' })
  })

  it('restores single-end binding without inventing a binding on the free end', () => {
    seedConnectedPair({
      props: {
        startX: 120,
        startY: 40,
        endX: 260,
        endY: 40,
        startBinding: { shapeId: 'note-a' },
        endBinding: undefined,
      },
    })

    dragArrowViaBodyStart(session, 'arr-1', { x: 290, y: 240 }, { x: 290, y: 300 })
    expect(store().shapes['arr-1'].props.startBinding).toBeUndefined()

    act(() => {
      history.undo()
    })

    const restored = store().shapes['arr-1']
    expect(restored.props.startBinding).toEqual({ shapeId: 'note-a' })
    expect(restored.props.endBinding).toBeUndefined()
    expect(restored.props.endX).toBe(260)
    expect(restored.props.endY).toBe(40)
  })

  it('restores Em-style bound arrow whose stored startX/endX were omitted', () => {
    act(() => {
      const s = store()
      s.addShape({ id: 'note-a', type: 'note', x: 100, y: 200, w: 120, h: 80, props: { content: 'A' } })
      s.addShape({ id: 'note-b', type: 'note', x: 400, y: 200, w: 120, h: 80, props: { content: 'B' } })
      s.addShape({
        id: 'arr-em',
        type: 'arrow',
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        props: {
          routing: 'direct',
          startBinding: { shapeId: 'note-a' },
          endBinding: { shapeId: 'note-b' },
        },
      })
    })

    dragArrowViaBodyStart(session, 'arr-em', { x: 310, y: 240 }, { x: 310, y: 300 })
    expect(store().shapes['arr-em'].props.startBinding).toBeUndefined()
    expect(store().shapes['arr-em'].props.startX).toBeGreaterThan(200)

    act(() => {
      history.undo()
    })

    const restored = store().shapes['arr-em']
    expect(restored.x).toBe(0)
    expect(restored.y).toBe(0)
    expect(restored.props.startBinding).toEqual({ shapeId: 'note-a' })
    expect(restored.props.endBinding).toEqual({ shapeId: 'note-b' })
    expect(restored.props.startX).toBeUndefined()
    expect(restored.props.endX).toBeUndefined()
  })

  it('keeps bindings when multi-selecting the arrow with its connected shapes', () => {
    seedConnectedPair()
    act(() => {
      store().setSelection(['note-a', 'note-b', 'arr-1'])
    })

    dragArrowViaBodyStart(session, 'arr-1', { x: 310, y: 230 }, { x: 350, y: 280 })

    expect(store().shapes['note-a'].x).toBe(140)
    expect(store().shapes['note-a'].y).toBe(250)
    expect(store().shapes['note-b'].x).toBe(440)
    expect(store().shapes['note-b'].y).toBe(250)
    expect(store().shapes['arr-1'].props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(store().shapes['arr-1'].props.endBinding).toEqual({ shapeId: 'note-b' })

    act(() => {
      history.undo()
    })

    expect(store().shapes['note-a'].x).toBe(100)
    expect(store().shapes['note-a'].y).toBe(200)
    expect(store().shapes['arr-1'].props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(store().shapes['arr-1'].props.endBinding).toEqual({ shapeId: 'note-b' })
  })

  it('does not unbind or push history on a wobble inside the 4px dead zone', () => {
    seedConnectedPair()
    dragArrowViaBodyStart(session, 'arr-1', { x: 310, y: 230 }, { x: 312, y: 231 })

    expect(store().shapes['arr-1'].props.startBinding).toEqual({ shapeId: 'note-a', anchor: { side: 'e', t: 0.25 } })
    expect(store().shapes['arr-1'].props.endBinding).toEqual({ shapeId: 'note-b' })
    expect(history.canUndo()).toBe(false)
  })
})
