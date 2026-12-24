// @vitest-environment jsdom
import { Profiler, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { beaconRecord, rememberBeacon } from '../src/canvas-engine/core/beaconSaves.js'
import {
  cloudSaveCanvas,
  findVaultCopy,
  runQueuedVaultSave,
  saveAfterOwnBeacon,
} from '../src/canvas-engine/core/persistenceController.js'
import {
  escapeSelection,
  isCanvasTypingTarget,
  isShiftDigitZoomKey,
  nudgeIdsWithContents,
} from '../src/canvas-engine/rendering/canvasKeymap.js'
import {
  selectableTopIds,
  withGroupContents,
} from '../src/canvas-engine/rendering/canvasClipboard.js'
import { CanvasRoot } from '../src/canvas-engine/rendering/CanvasRoot.jsx'

function jsonReply(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

describe('persistenceController', () => {
  let origFetch

  beforeEach(() => {
    origFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    vi.restoreAllMocks()
  })

  it('cloudSaveCanvas calls JSON.stringify exactly once per save', async () => {
    const fetchMock = vi.fn(async () => jsonReply(200, { ok: true, rev: 5 }))
    globalThis.fetch = fetchMock
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    const snapshot = {
      version: 2,
      shapes: { n1: { id: 'n1', type: 'note', x: 10, y: 20, w: 120, h: 80, props: { content: 'hi' } } },
    }

    const res = await cloudSaveCanvas('board-1', snapshot, { baseUpdatedAt: '4' })
    expect(res).toEqual({ ok: true, updatedAt: '5' })
    expect(stringifySpy).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('cloudSaveCanvas skips empty snapshot unless allowEmpty is true', async () => {
    const fetchMock = vi.fn(async () => jsonReply(200, { ok: true, rev: 3 }))
    globalThis.fetch = fetchMock
    const emptySnap = { version: 2, shapes: {} }

    const skipped = await cloudSaveCanvas('board-empty', emptySnap)
    expect(skipped).toEqual({ ok: false, reason: 'empty' })
    expect(fetchMock).not.toHaveBeenCalled()

    const allowed = await cloudSaveCanvas('board-empty', emptySnap, { allowEmpty: true, baseUpdatedAt: '2' })
    expect(allowed).toEqual({ ok: true, updatedAt: '3' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('findVaultCopy reuses parallel primary promise and probes fallbacks only when local and primary are empty', async () => {
    const calls = []
    globalThis.fetch = vi.fn(async (url) => {
      const id = new URL(url, 'http://a6.local').searchParams.get('canvasId')
      calls.push(id)
      if (id === 'td-legacy') {
        return jsonReply(200, { found: true, snapshot: { version: 2, shapes: { a: { id: 'a' } } }, rev: 2 })
      }
      return jsonReply(200, { found: false, snapshot: null, rev: 0 })
    })

    // 1. Primary pre-resolved as found -> zero fallback fetches
    const primaryFound = Promise.resolve({ status: 'found', snapshot: { version: 2, shapes: {} }, updatedAt: '9' })
    const res1 = await findVaultCopy(
      { persistenceKey: 'local-1', cloudCanvasId: 'cloud-1', tldrawCanvasId: 'td-1', isCancelled: () => false },
      { snapshot: null },
      primaryFound,
    )
    expect(res1.cloudResultKey).toBe('cloud-1')
    expect(res1.cloudResult.updatedAt).toBe('9')
    expect(calls).toEqual([])

    // 2. Local snapshot exists + primary not-found -> skips fallbacks
    const res2 = await findVaultCopy(
      { persistenceKey: 'local-1', cloudCanvasId: 'cloud-1', tldrawCanvasId: 'td-legacy', isCancelled: () => false },
      { snapshot: { version: 2, shapes: { x: { id: 'x' } } } },
      Promise.resolve({ status: 'not-found', snapshot: null, updatedAt: null }),
    )
    expect(res2.cloudResult.status).toBe('not-found')
    expect(calls).toEqual([])

    // 3. No local snapshot + primary not-found -> probes persistenceKey then tldrawCanvasId
    const res3 = await findVaultCopy(
      { persistenceKey: 'local-1', cloudCanvasId: 'cloud-1', tldrawCanvasId: 'td-legacy', isCancelled: () => false },
      { snapshot: null },
      Promise.resolve({ status: 'not-found', snapshot: null, updatedAt: null }),
    )
    expect(calls).toEqual(['local-1', 'td-legacy'])
    expect(res3.cloudResultKey).toBe('td-legacy')
    expect(res3.cloudResult.status).toBe('found')
  })

  it('saveAfterOwnBeacon rejects foreign 409 conflicts and retries matching own-beacon 409', async () => {
    const beaconSnap = {
      version: 2,
      shapes: { a: { id: 'a', type: 'note', props: { content: 'from-beacon' } } },
      pages: { p1: { id: 'p1', name: 'Page 1', index: 0 } },
    }
    const nextSnap = {
      version: 2,
      shapes: { a: { id: 'a', type: 'note', props: { content: 'newer' } } },
      pages: { p1: { id: 'p1', name: 'Page 1', index: 0 } },
    }
    const sentBeacons = rememberBeacon([], beaconRecord(beaconSnap, '4'))

    // Foreign 409 (rev jumped to 6, > 4 + 1)
    globalThis.fetch = vi.fn(async () => jsonReply(409, { error: 'stale', updatedAt: '6' }))
    const foreign = await saveAfterOwnBeacon('board-1', nextSnap, { baseUpdatedAt: '4' }, sentBeacons)
    expect(foreign).toEqual({ ok: false, reason: 'conflict', updatedAt: '6' })

    // Own beacon 409 (rev 5, load returns exact beacon snapshot) -> retries at base 5
    const calls = []
    globalThis.fetch = vi.fn(async (url, init) => {
      const path = new URL(url, 'http://a6.local').pathname
      if (path === '/api/canvas/load') {
        calls.push('load')
        return jsonReply(200, { found: true, snapshot: JSON.parse(JSON.stringify(beaconSnap)), rev: 5 })
      }
      const body = JSON.parse(init.body)
      calls.push(`save:${body.baseUpdatedAt}`)
      if (body.baseUpdatedAt === '4') return jsonReply(409, { error: 'stale', updatedAt: '5' })
      return jsonReply(200, { ok: true, rev: 6 })
    })

    const retried = await saveAfterOwnBeacon('board-1', nextSnap, { baseUpdatedAt: '4' }, sentBeacons)
    expect(retried).toEqual({ ok: true, updatedAt: '6' })
    expect(calls).toEqual(['save:4', 'load', 'save:5'])
  })

  it('runQueuedVaultSave stops and raises conflict when remote rev moved ahead', async () => {
    const calls = []
    globalThis.fetch = vi.fn(async (url) => {
      const path = new URL(url, 'http://a6.local').pathname
      calls.push(path)
      if (path === '/api/canvas/updatedAt') return jsonReply(200, { found: true, updatedAt: '12' })
      return jsonReply(200, { ok: true, rev: 13 })
    })

    const raiseSyncConflict = vi.fn()
    const setSaveStatus = vi.fn()
    const markRuntimeDown = vi.fn()
    const refs = {
      cloudWritesEnabledRef: { current: true },
      saveStatusTimer: { current: null },
      lastKnownCloudUpdatedAtRef: { current: '10' },
      localSaveSeqRef: { current: 1 },
      sentBeaconsRef: { current: [] },
      cloudSaveUnlockedRef: { current: true },
    }
    const saveCtx = {
      cloudWritesEnabledRef: refs.cloudWritesEnabledRef,
      saveStatusTimer: refs.saveStatusTimer,
      lastKnownCloudUpdatedAtRef: refs.lastKnownCloudUpdatedAtRef,
      localSaveSeqRef: refs.localSaveSeqRef,
      setSaveStatus,
      raiseSyncConflict,
      markRuntimeDown,
    }

    await runQueuedVaultSave({
      label: 'Cloud save',
      cloudId: 'board-1',
      capturedKey: 'board-1',
      capturedSnapshot: { version: 2, shapes: { a: { id: 'a' } } },
      capturedLocalSaveSeq: 1,
      saveIfLeft: true,
      stillCurrent: () => true,
      refs,
      saveCtx,
    })

    expect(calls).toEqual(['/api/canvas/updatedAt'])
    expect(refs.cloudWritesEnabledRef.current).toBe(false)
    expect(raiseSyncConflict).toHaveBeenCalledTimes(1)
    expect(setSaveStatus).toHaveBeenCalledWith('conflict')
  })
})

describe('canvasKeymap & canvasClipboard helpers', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
  })

  it('isCanvasTypingTarget distinguishes real typing inputs from non-text controls', () => {
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const textInput = document.createElement('input')
    textInput.type = 'text'
    const searchInput = document.createElement('input')
    searchInput.type = 'search'
    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    const rangeInput = document.createElement('input')
    rangeInput.type = 'range'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const editable = document.createElement('div')
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    const plainDiv = document.createElement('div')

    expect(isCanvasTypingTarget(textarea)).toBe(true)
    expect(isCanvasTypingTarget(select)).toBe(true)
    expect(isCanvasTypingTarget(textInput)).toBe(true)
    expect(isCanvasTypingTarget(searchInput)).toBe(true)
    expect(isCanvasTypingTarget(editable)).toBe(true)
    expect(isCanvasTypingTarget(fileInput)).toBe(false)
    expect(isCanvasTypingTarget(rangeInput)).toBe(false)
    expect(isCanvasTypingTarget(checkbox)).toBe(false)
    expect(isCanvasTypingTarget(plainDiv)).toBe(false)
    expect(isCanvasTypingTarget(null)).toBe(false)
  })

  it('isShiftDigitZoomKey matches physical and shifted symbol zoom keys only without modifiers', () => {
    expect(isShiftDigitZoomKey({ shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, code: 'Digit1', key: '!' }, 1)).toBe(true)
    expect(isShiftDigitZoomKey({ shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, code: 'Numpad2', key: '@' }, 2)).toBe(true)
    expect(isShiftDigitZoomKey({ shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, code: '', key: '#' }, 3)).toBe(true)
    expect(isShiftDigitZoomKey({ shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, code: 'Digit1', key: '1' }, 1)).toBe(false)
    expect(isShiftDigitZoomKey({ shiftKey: true, metaKey: true, ctrlKey: false, altKey: false, code: 'Digit1', key: '!' }, 1)).toBe(false)
  })

  it('nudgeIdsWithContents and escapeSelection handle containers and active groups', () => {
    const shapes = {
      g1: { id: 'g1', type: 'group', x: 0, y: 0, w: 200, h: 100 },
      c1: { id: 'c1', type: 'note', parentId: 'g1', x: 10, y: 10, w: 80, h: 80 },
      g2: { id: 'g2', type: 'group', parentId: 'g1', x: 100, y: 10, w: 80, h: 80 },
      c2: { id: 'c2', type: 'note', parentId: 'g2', x: 110, y: 20, w: 50, h: 50 },
      solo: { id: 'solo', type: 'note', x: 300, y: 0, w: 80, h: 80 },
    }
    const moved = nudgeIdsWithContents(shapes, ['g1', 'solo'])
    expect([...moved].sort()).toEqual(['c1', 'c2', 'g1', 'g2', 'solo'])

    const store = {
      shapes,
      activeGroupId: 'g2',
      setActiveGroupId: vi.fn(),
      setSelection: vi.fn(),
      clearSelection: vi.fn(),
      setCurrentTool: vi.fn(),
    }
    escapeSelection(store)
    expect(store.setActiveGroupId).toHaveBeenCalledWith('g1')
    expect(store.setSelection).toHaveBeenCalledWith(['g2'])

    store.activeGroupId = null
    escapeSelection(store)
    expect(store.clearSelection).toHaveBeenCalledTimes(1)
    expect(store.setCurrentTool).toHaveBeenCalledWith('select')
  })

  it('withGroupContents and selectableTopIds preserve group hierarchy cleanly', () => {
    const shapes = {
      g1: { id: 'g1', type: 'group', x: 0, y: 0, w: 200, h: 100 },
      c1: { id: 'c1', type: 'note', parentId: 'g1', x: 10, y: 10, w: 80, h: 80 },
      f1: { id: 'f1', type: 'frame', x: 300, y: 0, w: 200, h: 200 },
      fc1: { id: 'fc1', type: 'note', parentId: 'f1', x: 310, y: 10, w: 80, h: 80 },
    }
    const copied = withGroupContents(shapes, ['g1', 'c1', 'missing', 'f1'])
    expect(copied.map(s => s.id).sort()).toEqual(['c1', 'f1', 'g1'])

    expect(selectableTopIds(shapes, ['g1', 'c1', 'f1', 'fc1'])).toEqual(['g1', 'f1', 'fc1'])
  })
})

describe('CanvasRoot imperative camera transforms', () => {
  let savedGlobals

  beforeEach(() => {
    savedGlobals = {
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
      ResizeObserver: globalThis.ResizeObserver,
      Path2D: globalThis.Path2D,
      getContext: window.HTMLCanvasElement.prototype.getContext,
      matchMedia: window.matchMedia,
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    globalThis.Path2D = class {
      addPath() {}
      moveTo() {}
      lineTo() {}
      closePath() {}
    }
    window.HTMLCanvasElement.prototype.getContext = () => ({
      setTransform() {},
      clearRect() {},
      fill() {},
    })
    window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
    })
    window.innerWidth = 1280
    window.innerHeight = 800
    useCanvasStore.getState().reset()
    useCanvasStore.setState({ readonly: false, isDragging: false })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedGlobals.IS_REACT_ACT_ENVIRONMENT
    globalThis.ResizeObserver = savedGlobals.ResizeObserver
    globalThis.Path2D = savedGlobals.Path2D
    window.HTMLCanvasElement.prototype.getContext = savedGlobals.getContext
    window.matchMedia = savedGlobals.matchMedia
    vi.restoreAllMocks()
  })

  it('updates world layer transforms on pan without re-rendering CanvasRoot and mounts SelectionLayer only on selection', () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'n1',
      type: 'note',
      x: 100,
      y: 100,
      w: 200,
      h: 120,
      props: { content: 'Alpha' },
    })
    store.addShape({
      id: 'm1',
      type: 'mindnode',
      x: 100,
      y: 280,
      w: 140,
      h: 50,
      props: { content: 'Root' },
      meta: { mindmap: { mapId: 'map1', parentId: null, direction: 'right' } },
    })
    store.addShape({
      id: 'm2',
      type: 'mindnode',
      x: 320,
      y: 280,
      w: 140,
      h: 50,
      props: { content: 'Child' },
      meta: { mindmap: { mapId: 'map1', parentId: 'm1', direction: 'right' } },
    })
    store.addShape({
      id: 'a1',
      type: 'arrow',
      x: 100,
      y: 100,
      w: 200,
      h: 100,
      props: {
        startX: 120,
        startY: 120,
        endX: 320,
        endY: 180,
        arrowheadEnd: 'arrow',
      },
    })
    useCanvasStore.getState().setCamera({ x: 0, y: 0, z: 1 })
    useCanvasStore.getState().clearSelection()

    let rootRenderCount = 0
    const onRender = () => {
      rootRenderCount += 1
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    act(() => {
      root.render(
        createElement(
          Profiler,
          { id: 'canvas-root', onRender },
          createElement(CanvasRoot, { isDemo: true, gridVisible: false }),
        ),
      )
    })

    expect(host.querySelector('.nce-selection-layer')).toBeNull()
    expect(host.querySelector('.nce-shape-layer')).not.toBeNull()
    expect(host.querySelector('.nce-arrow-layer g')).not.toBeNull()
    expect(host.querySelector('.nce-mindedge-layer g')).not.toBeNull()

    rootRenderCount = 0
    for (let i = 1; i <= 10; i += 1) {
      act(() => {
        useCanvasStore.getState().setCamera({ x: -i * 5, y: -i * 3, z: 1 })
      })
    }

    expect(rootRenderCount).toBe(0)
    expect(host.querySelector('.nce-shape-layer').style.transform).toBe('scale(1) translate(-50px, -30px)')
    expect(host.querySelector('.nce-arrow-layer g').style.transform).toBe('scale(1) translate(-50px, -30px)')
    expect(host.querySelector('.nce-mindedge-layer g').style.transform).toBe('scale(1) translate(-50px, -30px)')

    act(() => {
      useCanvasStore.getState().setSelection(['n1'])
    })
    expect(host.querySelector('.nce-selection-layer')).not.toBeNull()

    act(() => {
      root.unmount()
    })
  })

  it('defers same-board reload GET /api/canvas/load until unmount leave-flush POST /api/canvas/save resolves', async () => {
    const initialSnap = {
      version: 2,
      shapes: { n1: { id: 'n1', type: 'note', pageId: 'page-1', x: 10, y: 20, w: 120, h: 80, props: { content: 'A' } } },
      pages: { 'page-1': { id: 'page-1', name: 'Page 1', index: 0 } },
    }
    let serverSnap = initialSnap
    let serverRev = 1
    let releaseSave = null
    const saveStarted = new Promise((resolve) => {
      globalThis._markSaveStarted = resolve
    })
    const events = []

    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const path = new URL(url, 'http://a6.local').pathname
      if (path === '/api/canvas/load') {
        events.push(`load:rev${serverRev}`)
        return jsonReply(200, { found: true, snapshot: JSON.parse(JSON.stringify(serverSnap)), rev: serverRev })
      }
      if (path === '/api/canvas/save') {
        events.push('save:start')
        globalThis._markSaveStarted?.()
        await new Promise((resolve) => { releaseSave = resolve })
        const body = JSON.parse(init.body)
        serverSnap = body.snapshot
        serverRev += 1
        events.push(`save:done:rev${serverRev}`)
        return jsonReply(200, { ok: true, rev: serverRev })
      }
      if (path === '/api/canvas/view') {
        return jsonReply(200, { found: false })
      }
      return jsonReply(404, {})
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    let root = createRoot(host)

    await act(async () => {
      root.render(createElement(CanvasRoot, {
        persistenceKey: 'board-flush',
        cloudCanvasId: 'board-flush',
        isDemo: false,
        gridVisible: false,
      }))
    })
    await vi.waitFor(() => {
      expect(host.querySelector('.nce-root')?.dataset?.canvasReady).toBe('true')
    })

    act(() => {
      useCanvasStore.getState().addShape({
        id: 'n2',
        type: 'note',
        x: 200,
        y: 20,
        w: 120,
        h: 80,
        props: { content: 'B' },
      })
    })

    events.length = 0
    await act(async () => {
      root.unmount()
      host.remove()
      const nextHost = document.createElement('div')
      document.body.appendChild(nextHost)
      root = createRoot(nextHost)
      root.render(createElement(CanvasRoot, {
        persistenceKey: 'board-flush',
        cloudCanvasId: 'board-flush',
        isDemo: false,
        gridVisible: false,
      }))
    })

    await saveStarted
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    // Remount's load must still be waiting on the in-flight unmount save.
    expect(events).toEqual(['save:start'])

    await act(async () => {
      releaseSave()
    })
    await vi.waitFor(() => {
      expect(events).toEqual(['save:start', 'save:done:rev2', 'load:rev2'])
      expect(Object.keys(useCanvasStore.getState().shapes)).toContain('n2')
    })

    act(() => {
      root.unmount()
    })
    delete globalThis._markSaveStarted
  })
})
