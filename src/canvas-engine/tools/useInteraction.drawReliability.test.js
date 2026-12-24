/**
 * @vitest-environment jsdom
 *
 * Regression tests for pen/highlighter stroke reliability, tap-to-dot,
 * and live highlighter multiply blending:
 *  - Secondary pointers (palm / second finger) never clobber, inject points into,
 *    or prematurely end an active stroke.
 *  - pointercancel / lostpointercapture cleanly commit the in-progress stroke
 *    and clear active drawing state without committing stray single-point dots.
 *  - Stationary tap with pen commits a centered circular dot; highlighter does not.
 *  - getBoundingClientRect is cached on pointerdown (zero forced layout per move).
 *  - DrawLayer applies live mix-blend-mode: multiply for highlighter and resets it for pen.
 */
import { createElement, createRef, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { isDrawingStroke, setDrawingStroke } from '../utils/drawStroke.js'
import { DrawLayer } from '../rendering/DrawLayer.jsx'
import { useInteraction } from './useInteraction.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function pointerEvent(viewport, overrides = {}) {
  return {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    pressure: 0.5,
    clientX: 0,
    clientY: 0,
    timeStamp: 16,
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
  const getBoundingClientRect = vi.fn(() => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    toJSON() {},
  }))
  viewport.getBoundingClientRect = getBoundingClientRect
  viewport.setPointerCapture = vi.fn()
  viewport.releasePointerCapture = vi.fn()
  document.body.appendChild(viewport)

  const viewportRef = { current: viewport }
  const liveUpdates = []
  const api = {
    viewport,
    getBoundingClientRect,
    liveUpdates,
    handlers: null,
    unmount() {
      act(() => { root.unmount() })
      host.remove()
      viewport.remove()
    },
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  function Harness() {
    useCanvasStore()
    const h = useInteraction({ viewportRef, onCursorChange() {} })
    api.handlers = h
    h.registerCallbacks(
      () => {},
      () => {},
      () => {},
      (stroke) => liveUpdates.push(stroke),
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
      () => {},
    )
    return null
  }

  act(() => { root.render(createElement(Harness)) })
  return api
}

describe('useInteraction pen/highlighter reliability', () => {
  let mounted

  beforeEach(() => {
    setDrawingStroke(false)
    history.clear()
    useCanvasStore.getState().reset()
    useCanvasStore.getState().setCurrentTool('draw')
    mounted = mountHook()
  })

  afterEach(() => {
    mounted?.unmount()
    setDrawingStroke(false)
  })

  it('ignores foreign pointerdown/move/up events while a stroke is active', () => {
    const { handlers, viewport } = mounted
    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 1, clientX: 10, clientY: 10, timeStamp: 10 }))
      expect(isDrawingStroke()).toBe(true)

      handlers.onPointerMove(pointerEvent(viewport, { pointerId: 1, clientX: 25, clientY: 15, timeStamp: 26 }))

      // Secondary finger/palm touches down, jumps far away, and lifts — must be completely ignored
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 2, clientX: 500, clientY: 500, timeStamp: 30 }))
      handlers.onPointerMove(pointerEvent(viewport, { pointerId: 2, clientX: 600, clientY: 600, timeStamp: 34 }))
      handlers.onPointerUp(pointerEvent(viewport, { pointerId: 2, clientX: 600, clientY: 600, timeStamp: 38 }))

      expect(isDrawingStroke()).toBe(true)
      expect(Object.keys(useCanvasStore.getState().shapes)).toHaveLength(0)

      // Primary pointer finishes normally
      handlers.onPointerMove(pointerEvent(viewport, { pointerId: 1, clientX: 40, clientY: 20, timeStamp: 42 }))
      handlers.onPointerUp(pointerEvent(viewport, { pointerId: 1, clientX: 40, clientY: 20, timeStamp: 46 }))
    })

    expect(isDrawingStroke()).toBe(false)
    const draws = Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')
    expect(draws).toHaveLength(1)
    expect(draws[0].x).toBe(10)
    expect(draws[0].w).toBeCloseTo(30, 1)
    expect(draws[0].props.simulatePressure).toBe(false)
  })

  it('commits stroke and clears drawing flag on pointercancel and lostpointercapture', () => {
    const { handlers, viewport } = mounted
    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 1, clientX: 20, clientY: 20, timeStamp: 10 }))
      handlers.onPointerMove(pointerEvent(viewport, { pointerId: 1, clientX: 50, clientY: 30, timeStamp: 26 }))
      handlers.onPointerCancel(pointerEvent(viewport, { pointerId: 1, clientX: 50, clientY: 30, timeStamp: 30 }))
    })

    expect(isDrawingStroke()).toBe(false)
    expect(Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')).toHaveLength(1)

    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 3, clientX: 80, clientY: 20, timeStamp: 100 }))
      handlers.onPointerMove(pointerEvent(viewport, { pointerId: 3, clientX: 110, clientY: 40, timeStamp: 116 }))
      handlers.onLostPointerCapture(pointerEvent(viewport, { pointerId: 3, clientX: 110, clientY: 40, timeStamp: 120 }))
    })

    expect(isDrawingStroke()).toBe(false)
    expect(Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')).toHaveLength(2)

    // Cancelled single-point touch (e.g. palm rejected before moving) must NOT commit a stray dot
    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 4, clientX: 200, clientY: 200, timeStamp: 200 }))
      handlers.onPointerCancel(pointerEvent(viewport, { pointerId: 4, clientX: 200, clientY: 200, timeStamp: 205 }))
    })
    expect(Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')).toHaveLength(2)
  })

  it('commits a centered tap-to-dot on stationary pen tap, but not on highlighter tap', () => {
    const { handlers, viewport } = mounted
    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 1, clientX: 100, clientY: 120, timeStamp: 10 }))
      handlers.onPointerUp(pointerEvent(viewport, { pointerId: 1, clientX: 100, clientY: 120, timeStamp: 60 }))
    })

    const draws = Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')
    expect(draws).toHaveLength(1)
    expect(draws[0].props.points).toHaveLength(1)
    expect(draws[0].x + draws[0].props.points[0].x).toBeCloseTo(100, 1)
    expect(draws[0].y + draws[0].props.points[0].y).toBeCloseTo(120, 1)
    expect(draws[0].w).toBe(draws[0].props.size)
    expect(draws[0].h).toBe(draws[0].props.size)

    // Highlighter stationary tap should remain a no-op
    act(() => {
      useCanvasStore.getState().setCurrentTool('highlight')
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 2, clientX: 200, clientY: 220, timeStamp: 100 }))
      handlers.onPointerUp(pointerEvent(viewport, { pointerId: 2, clientX: 200, clientY: 220, timeStamp: 150 }))
    })
    expect(Object.values(useCanvasStore.getState().shapes).filter(s => s.type === 'draw')).toHaveLength(1)
  })

  it('caches viewport bounding rect on pointerdown instead of forcing layout on every move', () => {
    const { handlers, viewport, getBoundingClientRect } = mounted
    getBoundingClientRect.mockClear()

    act(() => {
      handlers.onPointerDown(pointerEvent(viewport, { pointerId: 1, clientX: 10, clientY: 10, timeStamp: 10 }))
      for (let i = 1; i <= 50; i += 1) {
        handlers.onPointerMove(pointerEvent(viewport, {
          pointerId: 1,
          clientX: 10 + i * 2,
          clientY: 10 + Math.sin(i * 0.2) * 5,
          timeStamp: 10 + i * 8,
        }))
      }
      handlers.onPointerUp(pointerEvent(viewport, { pointerId: 1, clientX: 110, clientY: 10, timeStamp: 420 }))
    })

    // Only 1 rect read at pointerdown — zero during all 50 pointermoves!
    expect(getBoundingClientRect).toHaveBeenCalledTimes(1)
  })

  it('toggles live canvas mix-blend-mode: multiply for highlighter and resets for pen', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const drawLayerRef = createRef()

    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      globalAlpha: 1,
      fillStyle: '#000',
    }
    const origGetContext = HTMLCanvasElement.prototype.getContext
    const origRaf = window.requestAnimationFrame
    const origCancelRaf = window.cancelAnimationFrame
    const origResizeObserver = globalThis.ResizeObserver
    const rafQueue = []
    const flushRaf = () => {
      while (rafQueue.length) rafQueue.shift()(16)
    }
    HTMLCanvasElement.prototype.getContext = vi.fn(() => fakeCtx)
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    window.cancelAnimationFrame = () => { rafQueue.length = 0 }
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }

    try {
      act(() => {
        root.render(createElement(DrawLayer, { ref: drawLayerRef, camera: { x: 0, y: 0, z: 1 } }))
      })
      const canvas = host.querySelector('canvas')
      expect(canvas).toBeTruthy()
      Object.defineProperty(canvas, 'clientWidth', { value: 800, configurable: true })
      Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true })

      drawLayerRef.current.update({
        tool: 'highlight',
        color: '#facc15',
        size: 16,
        opacity: 0.4,
        simulatePressure: false,
        points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 80, y: 10, pressure: 0.5 }],
        strokeTuples: [[10, 10, 0.5], [80, 10, 0.5]],
      })
      flushRaf()
      expect(canvas.style.mixBlendMode).toBe('multiply')

      drawLayerRef.current.update({
        tool: 'draw',
        color: '#1a1a1a',
        size: 4,
        opacity: 0.88,
        simulatePressure: false,
        points: [{ x: 10, y: 20, pressure: 0.5 }, { x: 40, y: 20, pressure: 0.5 }],
        strokeTuples: [[10, 20, 0.5], [40, 20, 0.5]],
      })
      flushRaf()
      expect(canvas.style.mixBlendMode).toBe('')

      drawLayerRef.current.update({
        tool: 'highlight',
        color: '#facc15',
        size: 16,
        opacity: 0.4,
        simulatePressure: false,
        points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 80, y: 10, pressure: 0.5 }],
        strokeTuples: [[10, 10, 0.5], [80, 10, 0.5]],
      })
      flushRaf()
      expect(canvas.style.mixBlendMode).toBe('multiply')

      drawLayerRef.current.update(null)
      expect(canvas.style.mixBlendMode).toBe('')
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCancelRaf
      globalThis.ResizeObserver = origResizeObserver
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
