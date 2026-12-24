import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { renderGlanceMock, warmGlanceMock } = vi.hoisted(() => ({
  renderGlanceMock: vi.fn(),
  warmGlanceMock: vi.fn(),
}))

vi.mock('../src/canvas-engine/export/glanceRenderer.js', () => ({
  renderGlance: renderGlanceMock,
  warmGlance: warmGlanceMock,
}))

import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { getTldrawPersistenceKey, hasDataForDate } from '../src/utils/storage.js'
import { setGlanceBaseline, startGlancePrerender } from '../src/services/glancePrerender.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { buildStoreState } from '../src/runtime/store-state.js'

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('non-reactive pointerIntent (useCanvasStore)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('updates pointerIntent without notifying Zustand subscribers and resets on reset/loadSnapshot', () => {
    useCanvasStore.getState().addShape({
      id: 'n1',
      type: 'note',
      x: 100,
      y: 200,
      w: 220,
      h: 140,
      props: { content: 'Target note' },
    })
    useCanvasStore.getState().setCamera({ x: 50, y: -20, z: 2 })

    const listener = vi.fn()
    const unsubscribe = useCanvasStore.subscribe(listener)

    useCanvasStore.getState().updatePointerIntent({
      clientX: 300,
      clientY: 400,
      kind: 'move',
      at: 1000,
    })

    expect(listener).toHaveBeenCalledTimes(0)
    expect(useCanvasStore.getState().getPointerIntent(1050)).toEqual({
      cursorPage: { x: 100, y: 220, tAgeMs: 50 },
      lastClickPage: null,
      focusRegion: { x: 20, y: 140, w: 160, h: 160, width: 160, height: 160, tAgeMs: 50 },
    })

    useCanvasStore.getState().updatePointerIntent({
      clientX: 320,
      clientY: 440,
      kind: 'down',
      hoveredShapeId: 'n1',
      at: 1200,
    })

    expect(listener).toHaveBeenCalledTimes(0)
    expect(useCanvasStore.getState().getPointerIntent(1225)).toEqual({
      cursorPage: { x: 110, y: 240, tAgeMs: 25 },
      lastClickPage: { x: 110, y: 240, tAgeMs: 25 },
      focusRegion: {
        x: 100,
        y: 200,
        w: 220,
        h: 140,
        width: 220,
        height: 140,
        sourceShapeId: 'n1',
        tAgeMs: 25,
      },
    })

    unsubscribe()

    useCanvasStore.getState().reset()
    expect(useCanvasStore.getState().getPointerIntent()).toEqual({
      cursorPage: null,
      lastClickPage: null,
      focusRegion: null,
    })

    useCanvasStore.getState().updatePointerIntent({
      clientX: 120,
      clientY: 180,
      kind: 'down',
      at: 2000,
    })
    expect(useCanvasStore.getState().getPointerIntent(2000).cursorPage).not.toBeNull()

    useCanvasStore.getState().loadSnapshot({
      version: 2,
      shapes: {},
      pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
      currentPageId: 'page-1',
      camera: { x: 0, y: 0, z: 1 },
    })
    expect(useCanvasStore.getState().getPointerIntent()).toEqual({
      cursorPage: null,
      lastClickPage: null,
      focusRegion: null,
    })
  })
})

describe('O(1) hasDataForDate (storage.js)', () => {
  let items
  let keySpy

  beforeEach(() => {
    items = new Map()
    keySpy = vi.fn(() => {
      throw new Error('hasDataForDate must not scan localStorage.key()')
    })
    vi.stubGlobal('localStorage', {
      getItem: (k) => (items.has(k) ? items.get(k) : null),
      setItem: (k, v) => items.set(k, String(v)),
      removeItem: (k) => items.delete(k),
      clear: () => items.clear(),
      key: keySpy,
      get length() {
        return items.size
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('checks explicit flag, raw key, and prefixed keys directly without calling localStorage.key()', () => {
    const userId = 'local'
    expect(hasDataForDate('2026-12-10', userId)).toBe(false)

    items.set(`a6:engine:${getTldrawPersistenceKey('2026-12-10', userId)}`, '{}')
    items.set(`a6:has-content:${userId}:2026-12-10`, 'false')
    expect(hasDataForDate('2026-12-10', userId)).toBe(false)

    items.set(`a6:has-content:${userId}:2026-12-10`, 'true')
    expect(hasDataForDate('2026-12-10', userId)).toBe(true)

    items.set(getTldrawPersistenceKey('2026-12-11', userId), '{"records":[]}')
    expect(hasDataForDate('2026-12-11', userId)).toBe(true)

    const prefixes = ['TLDRAW_DOCUMENT_v2_', 'TLDRAW_DOCUMENT_', 'tldraw:', 'TLDRAW_']
    prefixes.forEach((prefix, idx) => {
      const dateKey = `2026-12-${String(12 + idx).padStart(2, '0')}`
      expect(hasDataForDate(dateKey, userId)).toBe(false)
      items.set(`${prefix}${getTldrawPersistenceKey(dateKey, userId)}`, '{"doc":true}')
      expect(hasDataForDate(dateKey, userId)).toBe(true)
    })

    expect(keySpy).not.toHaveBeenCalled()
  })
})

describe('gated & non-overlapping startGlancePrerender (glancePrerender.js)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    renderGlanceMock.mockReset()
    warmGlanceMock.mockReset()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('skips while dragging or editing and prevents overlapping in-flight captures', async () => {
    const noteShape = {
      id: 'n1',
      type: 'note',
      x: 0,
      y: 0,
      w: 200,
      h: 120,
      props: { content: 'Baseline note' },
    }
    const draw1 = {
      id: 'd1',
      type: 'draw',
      x: 20,
      y: 20,
      w: 160,
      h: 90,
      props: { points: [] },
    }
    const draw2 = {
      id: 'd2',
      type: 'draw',
      x: 420,
      y: 220,
      w: 180,
      h: 110,
      props: { points: [] },
    }

    const surfaceId = 'board-perf-test'
    setGlanceBaseline(surfaceId, buildBoardIndex(buildStoreState({ shapes: [noteShape] })))

    let isDragging = true
    let editingId = null
    vi.stubGlobal('window', {
      __canvasStore: () => ({ isDragging, editingId }),
    })

    let currentShapes = { n1: noteShape }
    const collect = vi.fn(() => ({
      shapes: Object.values(currentShapes),
      viewport: { x: 0, y: 0, w: 1200, h: 800 },
    }))
    const listeners = new Set()
    const subscribe = (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
    const emitShapes = (shapes) => {
      currentShapes = shapes
      for (const fn of listeners) fn({ shapes })
    }

    const firstRender = createDeferred()
    const secondRender = createDeferred()
    renderGlanceMock
      .mockImplementationOnce(() => firstRender.promise)
      .mockImplementationOnce(() => secondRender.promise)

    const stop = startGlancePrerender({ surfaceId, subscribe, collect, debounceMs: 100 })

    // Dragging skips collect & render.
    emitShapes({ n1: noteShape, d1: draw1 })
    await vi.advanceTimersByTimeAsync(2500)
    expect(collect).toHaveBeenCalledTimes(0)
    expect(renderGlanceMock).toHaveBeenCalledTimes(0)

    // Editing skips collect & render.
    isDragging = false
    editingId = 'n1'
    emitShapes({ n1: noteShape, d1: draw1 })
    await vi.advanceTimersByTimeAsync(2500)
    expect(collect).toHaveBeenCalledTimes(0)
    expect(renderGlanceMock).toHaveBeenCalledTimes(0)

    // Idle starts capture #1.
    editingId = null
    emitShapes({ n1: noteShape, d1: draw1 })
    await vi.advanceTimersByTimeAsync(2500)
    expect(collect).toHaveBeenCalledTimes(1)
    expect(renderGlanceMock).toHaveBeenCalledTimes(1)

    // Another edit while capture #1 is in flight does not start an overlapping capture.
    emitShapes({ n1: noteShape, d1: draw1, d2: draw2 })
    await vi.advanceTimersByTimeAsync(2500)
    expect(renderGlanceMock).toHaveBeenCalledTimes(1)

    // Resolving capture #1 reschedules the pending edit for capture #2.
    firstRender.resolve({ dataUrl: 'data:image/png;base64,AA==', mime: 'image/png', bytes: 2 })
    await vi.advanceTimersByTimeAsync(2500)
    expect(renderGlanceMock).toHaveBeenCalledTimes(2)

    secondRender.resolve({ dataUrl: 'data:image/png;base64,BB==', mime: 'image/png', bytes: 2 })
    await vi.advanceTimersByTimeAsync(0)
    stop()
  })
})
