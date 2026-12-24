/**
 * @vitest-environment jsdom
 *
 * Unit tests for UX-02, UX-04, UX-05, UX-06:
 *  - draw/highlight/line/arrow scaling during single & multi-select resize + undo/redo
 *  - DrawLayer NaN path guard
 *  - locked-shape guards across SelectionLayer, store edit entry points, and useInteraction
 *  - group resize modifier/snap parity + live mid-drag modifier refresh
 *  - arrow/line Option+drag duplicate, unbound arrow endpoint undo, Lucide icon default fill
 */
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { getStrokeOptions, getSvgPathFromStroke } from '../rendering/DrawLayer.jsx'
import { SelectionLayer } from '../rendering/SelectionLayer.jsx'
import { transientKeys } from '../utils/transientKeys.js'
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
  const snapGuides = []
  const api = {
    viewport,
    handlers: null,
    snapGuides,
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
    api.handlers.registerCallbacks(
      () => {},
      () => {},
      (g) => {
        snapGuides.length = 0
        snapGuides.push(...(g || []))
      },
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
    )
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

function keyEvent(type, key, mods = {}) {
  return new KeyboardEvent(type, {
    key,
    altKey: Boolean(mods.altKey),
    shiftKey: Boolean(mods.shiftKey),
    metaKey: Boolean(mods.metaKey),
    ctrlKey: Boolean(mods.ctrlKey),
    bubbles: true,
  })
}

describe('useInteraction resize, modifiers, locked guards, and connector parity', () => {
  let session

  beforeEach(() => {
    transientKeys.alt = false
    transientKeys.spacePan = false
    store().reset()
    history.clear()
    session = mountHook()
  })

  afterEach(() => {
    transientKeys.alt = false
    transientKeys.spacePan = false
    session?.unmount()
    session = null
    store().reset()
    history.clear()
  })

  describe('UX-02: stroke & connector scaling and NaN guards', () => {
    it('scales draw points on single-select resize and restores cleanly on undo/redo', () => {
      let drawId
      act(() => {
        drawId = store().addShape({
          type: 'draw',
          x: 100,
          y: 100,
          w: 100,
          h: 50,
          props: {
            tool: 'draw',
            points: [{ x: 0, y: 0 }, { x: 50, y: 25 }, { x: 100, y: 50 }],
            color: '#1a1a1a',
            size: 4,
          },
        })
        store().setSelection([drawId])
      })

      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, { clientX: 200, clientY: 150 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 300, clientY: 250 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 300, clientY: 250 }))
      })

      const resized = store().shapes[drawId]
      expect(resized.w).toBe(200)
      expect(resized.h).toBe(150)
      expect(resized.props.points).toEqual([
        { x: 0, y: 0 },
        { x: 100, y: 75 },
        { x: 200, y: 150 },
      ])
      expect(resized.points).toBeUndefined()

      act(() => {
        history.undo()
      })
      const undone = store().shapes[drawId]
      expect(undone.w).toBe(100)
      expect(undone.h).toBe(50)
      expect(undone.props.points).toEqual([
        { x: 0, y: 0 },
        { x: 50, y: 25 },
        { x: 100, y: 50 },
      ])
      expect(undone.points).toBeUndefined()

      act(() => {
        history.redo()
      })
      expect(store().shapes[drawId].props.points[2]).toEqual({ x: 200, y: 150 })
    })

    it('scales draw, highlight, line points and unbound arrow ends in multi-select (keeping bound ends)', () => {
      act(() => {
        store().addShape({
          id: 'hl-1',
          type: 'draw',
          x: 0,
          y: 0,
          w: 100,
          h: 20,
          props: { tool: 'highlight', points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] },
        })
        store().addShape({
          id: 'ln-1',
          type: 'line',
          x: 0,
          y: 40,
          w: 100,
          h: 20,
          props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] },
        })
        store().addShape({
          id: 'arr-free',
          type: 'arrow',
          x: 0,
          y: 70,
          w: 100,
          h: 30,
          props: { startX: 0, startY: 0, endX: 100, endY: 30 },
        })
        store().addShape({
          id: 'arr-half',
          type: 'arrow',
          x: 100,
          y: 0,
          w: 100,
          h: 100,
          props: {
            startX: 0,
            startY: 0,
            endX: 100,
            endY: 100,
            endBinding: { shapeId: 'hl-1' },
          },
        })
        store().setSelection(['hl-1', 'ln-1', 'arr-free', 'arr-half'])
      })

      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, { clientX: 200, clientY: 100 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 400, clientY: 200 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 400, clientY: 200 }))
      })

      expect(store().shapes['hl-1'].props.points).toEqual([{ x: 0, y: 0 }, { x: 200, y: 40 }])
      expect(store().shapes['ln-1'].props.points).toEqual([{ x: 0, y: 0 }, { x: 200, y: 40 }])
      expect(store().shapes['arr-free'].props).toMatchObject({ startX: 0, startY: 0, endX: 200, endY: 60 })
      expect(store().shapes['arr-half'].props.startX).toBe(0)
      expect(store().shapes['arr-half'].props.endX).toBe(100)
      expect(store().shapes['arr-half'].props.endY).toBe(100)

      act(() => {
        history.undo()
      })
      expect(store().shapes['hl-1'].props.points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 20 }])
      expect(store().shapes['ln-1'].props.points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 20 }])
      expect(store().shapes['arr-free'].props).toMatchObject({ startX: 0, startY: 0, endX: 100, endY: 30 })
    })

    it('guards DrawLayer path and options against NaN and degenerate strokes', () => {
      expect(getSvgPathFromStroke([])).toBe('')
      expect(getSvgPathFromStroke([[10, 20]])).toBe('')
      expect(getSvgPathFromStroke([[NaN, 1], [2, Infinity], [3, undefined]])).toBe('')
      const mixed = getSvgPathFromStroke([[0, 0], [NaN, NaN], [10, 20]])
      expect(mixed).not.toContain('NaN')
      expect(mixed).toMatch(/^M 0\.00 0\.00 Q/)
      expect(getStrokeOptions('draw', true, NaN).size).toBe(4)
      expect(getStrokeOptions('highlight', true, -5).size).toBe(20)
    })
  })

  describe('UX-04: locked-shape guards', () => {
    it('blocks move, resize, rotate, double-click edit, store edit, and erase on locked shapes', () => {
      act(() => {
        store().addShape({
          id: 'lock-note',
          type: 'note',
          x: 100,
          y: 100,
          w: 160,
          h: 100,
          locked: true,
          props: { content: 'Protected' },
        })
        store().addShape({
          id: 'lock-draw',
          type: 'draw',
          x: 300,
          y: 100,
          w: 100,
          h: 50,
          locked: true,
          props: { tool: 'draw', points: [{ x: 0, y: 0 }, { x: 50, y: 25 }, { x: 100, y: 50 }] },
        })
        store().addShape({
          id: 'lock-arrow',
          type: 'arrow',
          x: 100,
          y: 300,
          w: 100,
          h: 20,
          locked: true,
          props: { startX: 0, startY: 0, endX: 100, endY: 20 },
        })
        store().addShape({
          id: 'lock-line',
          type: 'line',
          x: 100,
          y: 360,
          w: 100,
          h: 20,
          locked: true,
          props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] },
        })
        store().setSelection(['lock-note'])
      })

      // Move drag
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 250, clientY: 250 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 250, clientY: 250 }))
      })
      expect(store().shapes['lock-note']).toMatchObject({ x: 100, y: 100 })

      // Resize & rotate
      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, { clientX: 260, clientY: 200 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 400, clientY: 320 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 400, clientY: 320 }))
        session.handlers.onRotateStart(pointerEvent(session.viewport, { clientX: 180, clientY: 70 }), store().shapes['lock-note'])
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 250, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 250, clientY: 150 }))
      })
      expect(store().shapes['lock-note']).toMatchObject({ w: 160, h: 100, rotation: 0 })

      // Arrow bend/endpoint & line endpoint
      act(() => {
        session.handlers.onBendStart('lock-arrow', pointerEvent(session.viewport), { x1: 100, y: 300, x2: 200, y: 320, bend: 0 })
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 150, clientY: 260 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 260 }))
        session.handlers.onEndpointStart('lock-arrow', pointerEvent(session.viewport), { endpoint: 'end', x1: 100, y: 300, x2: 200, y: 320 })
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 300, clientY: 400 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 300, clientY: 400 }))
        session.handlers.onLineEndpointStart('lock-line', pointerEvent(session.viewport), { pointIndex: 1 })
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 300, clientY: 450 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 300, clientY: 450 }))
      })
      expect(store().shapes['lock-arrow'].props).toMatchObject({ endX: 100, endY: 20 })
      expect(store().shapes['lock-line'].props.points[1]).toEqual({ x: 100, y: 20 })

      // Edit entry points
      act(() => {
        store().setEditingId('lock-note')
        store().beginEditingFromPointer('lock-note', { clientX: 150, clientY: 150, isDoubleClick: true })
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().editingId).toBeNull()

      // Object-mode eraser & pixel-mode eraser
      act(() => {
        store().setCurrentTool('eraser')
        store().setToolStyle('eraser', { mode: 'object', size: 20 })
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 350, clientY: 125 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 350, clientY: 125 }))
        store().setToolStyle('eraser', { mode: 'pixel', size: 30 })
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 350, clientY: 125 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 350, clientY: 125 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 350, clientY: 125 }))
      })
      expect(store().shapes['lock-note']).toBeDefined()
      expect(store().shapes['lock-draw'].props.points).toHaveLength(3)
    })

    it('filters locked shapes out of mixed multi-select move and resize', () => {
      act(() => {
        store().addShape({ id: 'locked-a', type: 'note', x: 100, y: 100, w: 100, h: 100, locked: true })
        store().addShape({ id: 'free-b', type: 'note', x: 250, y: 100, w: 100, h: 100, locked: false })
        store().setSelection(['locked-a', 'free-b'])
      })

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 300, clientY: 150 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 350, clientY: 170 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 350, clientY: 170 }))
      })
      expect(store().shapes['locked-a']).toMatchObject({ x: 100, y: 100 })
      expect(store().shapes['free-b']).toMatchObject({ x: 300, y: 120 })

      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, { clientX: 400, clientY: 220 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 500, clientY: 320 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 500, clientY: 320 }))
      })
      expect(store().shapes['locked-a']).toMatchObject({ x: 100, y: 100, w: 100, h: 100 })
      expect(store().shapes['free-b'].w).toBeGreaterThan(100)
    })

    it('hides resize handles in SelectionLayer when all selected shapes are locked', () => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        act(() => {
          root.render(createElement(SelectionLayer, {
            camera: { x: 0, y: 0, z: 1 },
            viewportW: 800,
            viewportH: 600,
            selectedShapes: [{ id: 'l1', type: 'note', x: 100, y: 100, w: 200, h: 160, locked: true, props: {} }],
            marquee: null,
          }))
        })
        expect(host.querySelectorAll('[data-resize-anchor]')).toHaveLength(0)

        act(() => {
          root.render(createElement(SelectionLayer, {
            camera: { x: 0, y: 0, z: 1 },
            viewportW: 800,
            viewportH: 600,
            selectedShapes: [{ id: 'u1', type: 'note', x: 100, y: 100, w: 200, h: 160, locked: false, props: {} }],
            marquee: null,
          }))
        })
        expect(host.querySelectorAll('[data-resize-anchor]').length).toBeGreaterThan(0)
      } finally {
        act(() => root.unmount())
        host.remove()
      }
    })
  })

  describe('UX-05: group resize modifier/snap parity & live mid-drag refresh', () => {
    it('supports Shift (free), Alt (center), snap guides, and mid-drag keydown/keyup refresh', () => {
      let gid
      act(() => {
        store().addShape({ id: 'g-a', type: 'note', x: 100, y: 100, w: 100, h: 100 })
        store().addShape({ id: 'g-b', type: 'note', x: 200, y: 100, w: 100, h: 100 })
        store().addShape({ id: 'snap-ref', type: 'note', x: 400, y: 100, w: 100, h: 100 })
        gid = store().groupShapes(['g-a', 'g-b'])
        store().setSelection([gid])
      })

      // Begin group resize from se (300, 200) → drag to (396, 210) (within 8px snap of x=400).
      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, { clientX: 300, clientY: 200 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 396, clientY: 210 }))
      })
      const propSnapped = store().shapes[gid]
      expect(propSnapped.x + propSnapped.w).toBeCloseTo(380, 5)
      expect(propSnapped.w / propSnapped.h).toBeCloseTo(2, 5)
      expect(session.snapGuides.length).toBeGreaterThan(0)

      // Press Control mid-drag without moving pointer -> snapping turns off immediately.
      act(() => {
        window.dispatchEvent(keyEvent('keydown', 'Control', { ctrlKey: true }))
      })
      expect(session.snapGuides).toHaveLength(0)

      // Press Shift mid-drag -> releases proportional lock immediately.
      act(() => {
        window.dispatchEvent(keyEvent('keydown', 'Shift', { shiftKey: true, ctrlKey: true }))
      })
      const freeBox = store().shapes[gid]
      expect(freeBox.h).toBeCloseTo(110, 1)
      expect(freeBox.w).not.toBeCloseTo(freeBox.h * 2, 1)

      // Press Alt mid-drag -> resizes from center (200, 150) immediately.
      act(() => {
        transientKeys.alt = true
        window.dispatchEvent(keyEvent('keydown', 'Alt', { altKey: true, shiftKey: true, ctrlKey: true }))
      })
      const centerBox = store().shapes[gid]
      expect(centerBox.x + centerBox.w / 2).toBeCloseTo(200, 5)
      expect(centerBox.y + centerBox.h / 2).toBeCloseTo(150, 5)

      act(() => {
        transientKeys.alt = false
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 396, clientY: 210 }))
      })
    })
  })

  describe('UX-06: connector Option+drag duplicate, unbound arrow undo, icon default fill', () => {
    it('Option+drag via onLineBodyStart duplicates an arrow and a line', () => {
      act(() => {
        store().addShape({
          id: 'arr-dup',
          type: 'arrow',
          x: 100,
          y: 100,
          w: 120,
          h: 20,
          props: { startX: 0, startY: 0, endX: 120, endY: 20 },
        })
        store().addShape({
          id: 'ln-dup',
          type: 'line',
          x: 100,
          y: 200,
          w: 120,
          h: 20,
          props: { points: [{ x: 0, y: 0 }, { x: 120, y: 20 }] },
        })
      })

      act(() => {
        session.handlers.onLineBodyStart('arr-dup', pointerEvent(session.viewport, { clientX: 160, clientY: 110, altKey: true }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 200, clientY: 150, altKey: true }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 200, clientY: 150, altKey: true }))
      })
      expect(Object.values(store().shapes).filter((s) => s.type === 'arrow')).toHaveLength(2)

      act(() => {
        session.handlers.onLineBodyStart('ln-dup', pointerEvent(session.viewport, { clientX: 160, clientY: 210, altKey: true }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 220, clientY: 260, altKey: true }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 220, clientY: 260, altKey: true }))
      })
      expect(Object.values(store().shapes).filter((s) => s.type === 'line')).toHaveLength(2)
    })

    it('records undo when dragging an unbound arrow end handle down-right or start vertically', () => {
      act(() => {
        store().addShape({
          id: 'arr-u',
          type: 'arrow',
          x: 100,
          y: 100,
          w: 100,
          h: 20,
          props: { startX: 0, startY: 0, endX: 100, endY: 20 },
        })
      })

      act(() => {
        session.handlers.onEndpointStart('arr-u', pointerEvent(session.viewport), {
          endpoint: 'end',
          x1: 100,
          y1: 100,
          x2: 200,
          y2: 120,
        })
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 260, clientY: 210 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 260, clientY: 210 }))
      })

      expect(history.stack).toHaveLength(1)
      expect(store().shapes['arr-u'].props.endX).toBe(160)
      expect(store().shapes['arr-u'].props.endY).toBe(110)

      act(() => {
        history.undo()
      })
      expect(store().shapes['arr-u']).toMatchObject({ x: 100, y: 100, w: 100, h: 20 })
      expect(store().shapes['arr-u'].props).toMatchObject({ startX: 0, startY: 0, endX: 100, endY: 20 })
    })

    it('defaults Lucide icon fill to #2A2928 while honoring primitive.icon and icon.fill', () => {
      act(() => {
        store().setToolStyle('primitive', { icon: 'star' })
        store().setCurrentTool('primitive-icon')
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 200, clientY: 200 }))
      })
      const [first] = Object.values(store().shapes).filter((s) => s.type === 'primitive')
      expect(first.props.geo).toBe('icon')
      expect(first.props.icon).toBe('star')
      expect(first.props.fill).toBe('#2A2928')

      act(() => {
        store().setToolStyle('icon', { fill: '#1971C2' })
        store().setCurrentTool('primitive-icon')
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 350, clientY: 200 }))
      })
      const icons = Object.values(store().shapes).filter((s) => s.type === 'primitive')
      expect(icons[1].props.fill).toBe('#1971C2')
    })
  })
})
