// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { createMap, createNode, mm, setCollapsed } from '../src/canvas-engine/mindmap/graph.js'
import { PrimitiveShape } from '../src/canvas-engine/shapes/PrimitiveShape.jsx'
import { FrameShape } from '../src/canvas-engine/shapes/FrameShape.jsx'
import {
  fitLabelFontSize,
  labelBoxFor,
  labelHeightAt,
  wrapLabelLines,
} from '../src/canvas-engine/utils/labelFit.js'
import { NativeContextMenu, canvasClipboard } from '../src/canvas-engine/rendering/NativeContextMenu.jsx'
import {
  beginConnectorDraw,
  commitConnectorDraw,
  commitLineDraw,
  createConnectSnapHitTest,
} from '../src/canvas-engine/tools/connectorInteraction.js'
import { AUTHOR_EM } from '../src/canvas-engine/mindmap/graph.js'

const getState = () => useCanvasStore.getState()

function makePointerDownEvent(init = {}) {
  const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  const ev = new Ctor('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 0,
    clientY: 0,
    ...init,
  })
  if (init.timeStamp != null) {
    Object.defineProperty(ev, 'timeStamp', { value: init.timeStamp })
  }
  return ev
}

function makePointerUpEvent(init = {}) {
  const Ctor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  return new Ctor('pointerup', {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 0,
    clientY: 0,
    ...init,
  })
}

function setNativeValue(el, value) {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function mount(element) {
  const outer = document.createElement('div')
  const host = document.createElement('div')
  outer.appendChild(host)
  document.body.appendChild(outer)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  return {
    outer,
    host,
    rerender: (nextEl) => {
      act(() => {
        root.render(nextEl)
      })
    },
    unmount: () => {
      act(() => root.unmount())
      outer.remove()
    },
  }
}

describe('UX-131: PrimitiveShape label tap/dblclick guards', () => {
  let savedReactActEnv
  let cleanup = []

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    getState().reset()
    useCanvasStore.setState({ readonly: false, currentTool: 'select', activeGroupId: null })
    history.clear()
  })

  afterEach(() => {
    for (const fn of cleanup) fn()
    cleanup = []
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
  })

  function addPrimitive(id = 'prim-1', overrides = {}) {
    getState().addShape({
      id,
      type: 'primitive',
      x: 100,
      y: 100,
      w: 160,
      h: 100,
      locked: false,
      ...overrides,
      props: {
        geo: 'rectangle',
        fill: '#6E9AC9',
        stroke: '#1E293B',
        strokeWidth: 2,
        label: 'Hello',
        ...(overrides.props || {}),
      },
    })
    return getState().shapes[id]
  }

  it('bails on double-tap and dblclick when tool != select, readonly, locked, or modifier held', () => {
    const cases = [
      { name: 'tool is draw', setup: () => getState().setCurrentTool('draw'), mods: {} },
      { name: 'readonly mode', setup: () => useCanvasStore.setState({ readonly: true }), mods: {} },
      { name: 'locked shape', setup: (id) => getState().updateShape(id, { locked: true }), mods: {} },
      { name: 'shiftKey held', setup: () => {}, mods: { shiftKey: true } },
      { name: 'metaKey held', setup: () => {}, mods: { metaKey: true } },
      { name: 'ctrlKey held', setup: () => {}, mods: { ctrlKey: true } },
      { name: 'altKey held', setup: () => {}, mods: { altKey: true } },
    ]

    for (const c of cases) {
      getState().reset()
      useCanvasStore.setState({ readonly: false, currentTool: 'select', activeGroupId: null })
      const shape = addPrimitive('prim-guard')
      c.setup(shape.id)

      const mounted = mount(React.createElement(PrimitiveShape, { shape: getState().shapes[shape.id], isEditing: false }))
      const hit = mounted.host.querySelector('.nce-primitive__hit-surface')

      // Pointerdown must never stopPropagation when bailing
      const parentDown = vi.fn()
      mounted.outer.addEventListener('pointerdown', parentDown)
      act(() => {
        hit.dispatchEvent(makePointerDownEvent({ clientX: 20, clientY: 20, timeStamp: 1000, ...c.mods }))
        hit.dispatchEvent(makePointerDownEvent({ clientX: 20, clientY: 20, timeStamp: 1120, ...c.mods }))
      })
      expect(getState().editingId, `double-tap ${c.name}`).toBeNull()
      expect(parentDown, `pointerdown bubbles ${c.name}`).toHaveBeenCalledTimes(2)
      mounted.outer.removeEventListener('pointerdown', parentDown)

      // Blocked dblclick (non-group) MUST stopPropagation so ShapeWrapper cannot open editor
      const parentDbl = vi.fn()
      mounted.outer.addEventListener('dblclick', parentDbl)
      act(() => {
        hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, ...c.mods }))
      })
      expect(getState().editingId, `dblclick ${c.name}`).toBeNull()
      expect(parentDbl, `dblclick stopped ${c.name}`).not.toHaveBeenCalled()
      mounted.outer.removeEventListener('dblclick', parentDbl)

      mounted.unmount()
    }
  })

  it('bails double-tap when pointer moves > 4px and edits when within <= 4px', () => {
    const shape = addPrimitive('prim-tap')
    const mounted = mount(React.createElement(PrimitiveShape, { shape, isEditing: false }))
    cleanup.push(mounted.unmount)
    const hit = mounted.host.querySelector('.nce-primitive__hit-surface')

    // Move 10px (> 4px) between taps -> must bail
    act(() => {
      hit.dispatchEvent(makePointerDownEvent({ clientX: 10, clientY: 10, timeStamp: 1000 }))
      hit.dispatchEvent(makePointerDownEvent({ clientX: 20, clientY: 10, timeStamp: 1100 }))
    })
    expect(getState().editingId).toBeNull()

    // Move sqrt(3^2 + 2^2) = 3.6px (<= 4px) from tap at (20,10) -> enters edit
    act(() => {
      hit.dispatchEvent(makePointerDownEvent({ clientX: 23, clientY: 12, timeStamp: 1200 }))
    })
    expect(getState().editingId).toBe('prim-tap')
    expect([...getState().selectedIds]).toEqual(['prim-tap'])
  })

  it('does not stopPropagation on dblclick when inside a collapsed group, and edits once drilled in', () => {
    const p1 = addPrimitive('g-prim-1', { x: 0, y: 0 })
    addPrimitive('g-prim-2', { x: 200, y: 0 })
    const groupId = getState().groupShapes(['g-prim-1', 'g-prim-2'])
    expect(groupId).toBeTruthy()
    expect(getState().activeGroupId).toBeNull()

    const mounted = mount(React.createElement(PrimitiveShape, { shape: getState().shapes[p1.id], isEditing: false }))
    cleanup.push(mounted.unmount)
    const hit = mounted.host.querySelector('.nce-primitive__hit-surface')

    const parentDbl = vi.fn()
    mounted.outer.addEventListener('dblclick', parentDbl)
    act(() => {
      hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(parentDbl).toHaveBeenCalledTimes(1)
    expect(getState().editingId).toBeNull()

    // Drill into the group -> now dblclick edits the primitive
    act(() => {
      getState().setActiveGroupId(groupId)
      parentDbl.mockClear()
      hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(parentDbl).not.toHaveBeenCalled()
    expect(getState().editingId).toBe('g-prim-1')
  })
})

describe('UX-134: labelFit multiline paragraphs & PrimitiveShape badge height', () => {
  let savedReactActEnv
  let cleanup = []

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    getState().reset()
    history.clear()
  })

  afterEach(() => {
    for (const fn of cleanup) fn()
    cleanup = []
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
  })

  it('splits fitLabelFontSize on newlines and fits blank lines too', () => {
    const singleLine = 'A B C D'
    const multiLine = 'A\nB\nC\nD'
    const sSingle = fitLabelFontSize(singleLine, 200, 100)
    const sMulti = fitLabelFontSize(multiLine, 200, 100)
    expect(sMulti).toBeLessThan(sSingle)

    const box = labelBoxFor('rectangle', 200, 100)
    expect(labelHeightAt(wrapLabelLines(multiLine, sMulti, box.w).length, sMulti)).toBeLessThanOrEqual(box.h + 0.001)

    const withBlanks = 'A\n\nB\n\nC'
    const sBlanks = fitLabelFontSize(withBlanks, 200, 100)
    expect(labelHeightAt(wrapLabelLines(withBlanks, sBlanks, box.w).length, sBlanks)).toBeLessThanOrEqual(box.h + 0.001)
  })

  it('honours options.reserveHeight in fitLabelFontSize', () => {
    const full = fitLabelFontSize('Phase 1\nResearch', 180, 100, 'rectangle')
    const reserved = fitLabelFontSize('Phase 1\nResearch', 180, 100, 'rectangle', undefined, {
      reserveHeight: (size) => Math.round(size * 1.5) + Math.round(size * 0.4),
    })
    expect(reserved).toBeLessThan(full)
  })

  it('subtracts badge height before fitting PrimitiveShape display and edit labels', () => {
    const baseShape = {
      id: 'badge-off',
      type: 'primitive',
      x: 0,
      y: 0,
      w: 180,
      h: 100,
      props: { geo: 'rectangle', fill: '#6E9AC9', stroke: 'none', label: 'Phase 1\nResearch' },
    }
    const badgeShape = {
      ...baseShape,
      id: 'badge-on',
      props: { ...baseShape.props, labelIcon: 'lightbulb' },
    }

    const mNoBadge = mount(React.createElement(PrimitiveShape, { shape: baseShape, isEditing: false }))
    const mBadge = mount(React.createElement(PrimitiveShape, { shape: badgeShape, isEditing: false }))
    cleanup.push(mNoBadge.unmount, mBadge.unmount)

    const sizeNoBadge = Number(mNoBadge.host.querySelector('.nce-primitive__label').getAttribute('data-font-size'))
    const badgeLabelEl = mBadge.host.querySelector('.nce-primitive__label')
    const sizeBadge = Number(badgeLabelEl.getAttribute('data-font-size'))
    expect(sizeBadge).toBeLessThan(sizeNoBadge)

    const fitBox = labelBoxFor('rectangle', 180, 100)
    const badgeSize = Math.round(sizeBadge * 1.5)
    const badgeGap = Math.round(sizeBadge * 0.4)
    const lines = wrapLabelLines(badgeShape.props.label, sizeBadge, fitBox.w).length
    expect(badgeSize + badgeGap + labelHeightAt(lines, sizeBadge)).toBeLessThanOrEqual(fitBox.h + 0.001)
    expect(parseFloat(badgeLabelEl.style.maxHeight)).toBeCloseTo(Math.max(sizeBadge, fitBox.h - badgeSize - badgeGap), 1)

    // Same reduced size & maxHeight while editing
    mNoBadge.rerender(React.createElement(PrimitiveShape, { shape: baseShape, isEditing: true }))
    mBadge.rerender(React.createElement(PrimitiveShape, { shape: badgeShape, isEditing: true }))
    const editNoBadge = Number(mNoBadge.host.querySelector('[data-testid="primitive-label-input"]').getAttribute('data-font-size'))
    const editBadgeEl = mBadge.host.querySelector('[data-testid="primitive-label-input"]')
    const editBadge = Number(editBadgeEl.getAttribute('data-font-size'))
    expect(editBadge).toBeLessThan(editNoBadge)
    expect(editBadge).toBe(sizeBadge)
    expect(parseFloat(editBadgeEl.style.maxHeight)).toBeCloseTo(Math.max(editBadge, fitBox.h - badgeSize - badgeGap), 1)
  })
})

describe('UX-132: FrameShape undo, live commit, guards & draft preservation', () => {
  let savedReactActEnv
  let cleanup = []
  let rafQueue = []
  let origRaf
  let origCancelRaf

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    rafQueue = []
    origRaf = window.requestAnimationFrame
    origCancelRaf = window.cancelAnimationFrame
    window.requestAnimationFrame = vi.fn((cb) => {
      const id = rafQueue.length + 1
      rafQueue.push({ id, cb, cancelled: false })
      return id
    })
    window.cancelAnimationFrame = vi.fn((id) => {
      const entry = rafQueue.find((item) => item.id === id)
      if (entry) entry.cancelled = true
    })
    getState().reset()
    useCanvasStore.setState({ readonly: false, currentTool: 'select', activeGroupId: null })
    history.clear()
  })

  afterEach(() => {
    for (const fn of cleanup) fn()
    cleanup = []
    window.requestAnimationFrame = origRaf
    window.cancelAnimationFrame = origCancelRaf
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
  })

  function flushRaf() {
    const pending = rafQueue.splice(0, rafQueue.length)
    act(() => {
      for (const entry of pending) {
        if (!entry.cancelled) entry.cb(performance.now())
      }
    })
  }

  function addFrame(id = 'frame-1', overrides = {}) {
    getState().addShape({
      id,
      type: 'frame',
      x: 100,
      y: 100,
      w: 320,
      h: 240,
      locked: false,
      ...overrides,
      props: {
        label: 'Original',
        background: '#ffffff',
        ...(overrides.props || {}),
      },
    })
    return getState().shapes[id]
  }

  it('commits frame label via history (undo/redo) and reads live store props', () => {
    const initial = addFrame('frame-undo')
    const onStopEdit = vi.fn()
    const mounted = mount(React.createElement(FrameShape, { shape: initial, isEditing: true, onStopEdit }))
    cleanup.push(mounted.unmount)

    // Mutate another prop in the store while editing so stale closure props would clobber it
    act(() => {
      getState().updateShape('frame-undo', { props: { background: '#E9CEE5' } })
    })

    const input = mounted.host.querySelector('.nce-frame__label-input')
    act(() => {
      setNativeValue(input, 'Renamed')
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    expect(onStopEdit).toHaveBeenCalledTimes(1)
    expect(getState().shapes['frame-undo'].props.label).toBe('Renamed')
    expect(getState().shapes['frame-undo'].props.background).toBe('#E9CEE5')
    expect(history.canUndo()).toBe(true)

    act(() => history.undo())
    expect(getState().shapes['frame-undo'].props.label).toBe('Original')
    expect(getState().shapes['frame-undo'].props.background).toBe('#E9CEE5')

    act(() => history.redo())
    expect(getState().shapes['frame-undo'].props.label).toBe('Renamed')
  })

  it('guards onLabelPointerDown, its rAF callback, and onDoubleClick', () => {
    const frame = addFrame('frame-guard')
    addFrame('frame-other', { x: 500, y: 100 })
    getState().setSelection(['frame-guard'])

    const mounted = mount(React.createElement(FrameShape, { shape: frame, isEditing: false }))
    cleanup.push(mounted.unmount)
    const row = mounted.host.querySelector('.nce-frame__label-row')

    // Multi-selection bails
    act(() => {
      getState().setSelection(['frame-guard', 'frame-other'])
      row.dispatchEvent(makePointerDownEvent({ clientX: 120, clientY: 90 }))
      window.dispatchEvent(makePointerUpEvent({ clientX: 120, clientY: 90 }))
      flushRaf()
    })
    expect(getState().editingId).toBeNull()

    const parentDbl = vi.fn()
    mounted.outer.addEventListener('dblclick', parentDbl)
    act(() => {
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(getState().editingId).toBeNull()
    expect(parentDbl).not.toHaveBeenCalled()
    mounted.outer.removeEventListener('dblclick', parentDbl)

    // Sole selection, then lock/tool/readonly/multi-select mutates BEFORE rAF runs
    const rAFCases = [
      () => getState().updateShape('frame-guard', { locked: true }),
      () => getState().setCurrentTool('draw'),
      () => useCanvasStore.setState({ readonly: true }),
      () => getState().setSelection(['frame-guard', 'frame-other']),
    ]
    for (const mutate of rAFCases) {
      useCanvasStore.setState({ readonly: false, currentTool: 'select', editingId: null })
      getState().updateShape('frame-guard', { locked: false })
      getState().setSelection(['frame-guard'])
      act(() => {
        row.dispatchEvent(makePointerDownEvent({ clientX: 120, clientY: 90 }))
        window.dispatchEvent(makePointerUpEvent({ clientX: 120, clientY: 90 }))
        mutate()
        flushRaf()
      })
      expect(getState().editingId).toBeNull()
    }

    // Modifier key on dblclick bails
    useCanvasStore.setState({ readonly: false, currentTool: 'select', editingId: null })
    getState().updateShape('frame-guard', { locked: false })
    getState().setSelection(['frame-guard'])
    act(() => {
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, shiftKey: true }))
    })
    expect(getState().editingId).toBeNull()
  })

  it('stops blocked non-group dblclick propagation and lets grouped frame drill-in bubble', () => {
    const f1 = addFrame('gf-1', { x: 0, y: 0 })
    addFrame('gf-2', { x: 400, y: 0 })
    getState().setSelection(['gf-1'])
    getState().updateShape('gf-1', { locked: true })

    const lockedMounted = mount(React.createElement(FrameShape, { shape: getState().shapes['gf-1'], isEditing: false }))
    const lockedRow = lockedMounted.host.querySelector('.nce-frame__label-row')
    const blockedParent = vi.fn()
    lockedMounted.outer.addEventListener('dblclick', blockedParent)
    act(() => {
      lockedRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(blockedParent).not.toHaveBeenCalled()
    expect(getState().editingId).toBeNull()
    lockedMounted.unmount()

    getState().updateShape('gf-1', { locked: false })
    const groupId = getState().groupShapes([f1.id, 'gf-2'])
    expect(groupId).toBeTruthy()
    const groupedMounted = mount(React.createElement(FrameShape, { shape: getState().shapes['gf-1'], isEditing: false }))
    cleanup.push(groupedMounted.unmount)
    const groupedRow = groupedMounted.host.querySelector('.nce-frame__label-row')
    const drillParent = vi.fn()
    groupedMounted.outer.addEventListener('dblclick', drillParent)
    act(() => {
      groupedRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(drillParent).toHaveBeenCalledTimes(1)
    expect(getState().editingId).toBeNull()
  })

  it('does not overwrite in-progress draft when external label changes while editing', () => {
    const frame = addFrame('frame-sync', { props: { label: 'Start' } })
    const mounted = mount(React.createElement(FrameShape, { shape: frame, isEditing: true }))
    cleanup.push(mounted.unmount)

    const input = mounted.host.querySelector('.nce-frame__label-input')
    act(() => setNativeValue(input, 'User typing'))
    mounted.rerender(
      React.createElement(FrameShape, {
        shape: { ...frame, props: { ...frame.props, label: 'External update' } },
        isEditing: true,
      }),
    )
    expect(input.value).toBe('User typing')
  })
})

describe('UX-133: NativeContextMenu lock, readonly, event propagation & a11y', () => {
  let savedReactActEnv
  let cleanup = []

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    getState().reset()
    useCanvasStore.setState({ readonly: false })
    history.clear()
    canvasClipboard.shapes = []
  })

  afterEach(() => {
    for (const fn of cleanup) fn()
    cleanup = []
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
  })

  function buttonByText(host, text) {
    return [...host.querySelectorAll('button')].find((b) => b.textContent.trim().includes(text))
  }

  it('disables mutating controls on locked note while keeping read-only and Unlock enabled', () => {
    getState().addShape({
      id: 'locked-note',
      type: 'note',
      x: 100,
      y: 100,
      w: 200,
      h: 120,
      locked: true,
      props: { content: 'Ref', color: '#F5CA49' },
    })
    getState().setSelection(['locked-note'])

    const mounted = mount(React.createElement(NativeContextMenu, { x: 40, y: 40, mode: 'shape', onClose: vi.fn() }))
    cleanup.push(mounted.unmount)
    const menu = mounted.host.querySelector('.nce-context-menu')
    expect(menu.getAttribute('role')).toBeNull()
    expect(menu.getAttribute('aria-label')).toBe('Shape actions')

    for (const item of menu.querySelectorAll('.nce-context-menu__item')) {
      expect(item.tagName).toBe('BUTTON')
      expect(item.getAttribute('role')).toBeNull()
    }

    const swatches = [...menu.querySelectorAll('.nce-context-menu__color-swatch')]
    expect(swatches.length).toBeGreaterThan(0)
    for (const sw of swatches) {
      expect(sw.disabled).toBe(true)
      expect(sw.getAttribute('aria-label')).toBeTruthy()
      expect(sw.getAttribute('aria-pressed')).toMatch(/^(true|false)$/)
    }
    act(() => swatches[1].click())
    expect(getState().shapes['locked-note'].props.color).toBe('#F5CA49')

    for (const label of ['Bring to front', 'Delete', 'Bring forward', 'Send backward', 'Send to back']) {
      expect(buttonByText(menu, label)?.disabled, label).toBe(true)
    }
    for (const label of ['Open in notes', 'Duplicate', 'Copy as image', 'Copy as SVG', 'Copy as text', 'Export…', 'Zoom to', 'Unlock']) {
      expect(buttonByText(menu, label)?.disabled, label).toBe(false)
    }
  })

  it('disables locked image, multi-select arrange/group, and mindmap grow/accept controls with grow divider', () => {
    getState().addShape({
      id: 'img-locked',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 150,
      locked: true,
      props: { assetId: 'a1', naturalW: 400, naturalH: 300 },
    })
    getState().setSelection(['img-locked'])
    const imgMenu = mount(React.createElement(NativeContextMenu, { x: 20, y: 20, mode: 'shape', onClose: vi.fn() }))
    for (const label of ['Rotate right 90°', 'Reset crop', 'Hairline border', 'Add white frame']) {
      expect(buttonByText(imgMenu.host, label)?.disabled, label).toBe(true)
    }
    expect(buttonByText(imgMenu.host, 'Crop image')).toBeUndefined()
    imgMenu.unmount()

    getState().addShape({ id: 'n1', type: 'note', x: 0, y: 0, w: 120, h: 80, locked: true, props: { content: 'A' } })
    getState().addShape({ id: 'n2', type: 'note', x: 200, y: 0, w: 120, h: 80, props: { content: 'B' } })
    getState().addShape({ id: 'n3', type: 'note', x: 400, y: 0, w: 120, h: 80, props: { content: 'C' } })
    getState().setSelection(['n1', 'n2', 'n3'])
    const multiMenu = mount(React.createElement(NativeContextMenu, { x: 20, y: 20, mode: 'shape', onClose: vi.fn() }))
    for (const testId of ['nce-ctx-group', 'nce-ctx-match-size', 'nce-ctx-align-left', 'nce-ctx-distribute-h', 'nce-ctx-distribute-v']) {
      expect(multiMenu.host.querySelector(`[data-testid="${testId}"]`)?.disabled, testId).toBe(true)
    }
    multiMenu.unmount()

    const { mapId, rootId } = createMap({ label: 'Root' })
    createNode({ mapId, parentId: rootId, label: 'Ghost', author: AUTHOR_EM, ghost: true })
    getState().updateShape(rootId, { locked: true })
    getState().setSelection([rootId])
    const mmMenu = mount(React.createElement(NativeContextMenu, { x: 20, y: 20, mode: 'shape', onClose: vi.fn() }))
    cleanup.push(mmMenu.unmount)
    const growEl = mmMenu.host.querySelector('.nce-context-menu__grow')
    expect(growEl?.nextElementSibling?.classList.contains('nce-context-menu__divider')).toBe(true)
    for (const btn of growEl.querySelectorAll('button')) {
      expect(btn.disabled).toBe(true)
    }
    expect(buttonByText(mmMenu.host, 'Accept suggestion')?.disabled).toBe(true)
  })

  it('disables all mutating items in readonly mode (including Duplicate, Lock, and canvas Paste/Add)', () => {
    useCanvasStore.setState({ readonly: true })
    getState().addShape({ id: 'u1', type: 'note', x: 0, y: 0, w: 120, h: 80, props: { content: 'Hi' } })
    getState().setSelection(['u1'])
    const shapeMenu = mount(React.createElement(NativeContextMenu, { x: 10, y: 10, mode: 'shape', onClose: vi.fn() }))
    for (const label of ['Duplicate', 'Bring to front', 'Delete', 'Bring forward', 'Send backward', 'Send to back', 'Lock']) {
      expect(buttonByText(shapeMenu.host, label)?.disabled, label).toBe(true)
    }
    for (const label of ['Open in notes', 'Copy as image', 'Copy as SVG', 'Copy as text', 'Export…', 'Zoom to']) {
      expect(buttonByText(shapeMenu.host, label)?.disabled, label).toBe(false)
    }
    shapeMenu.unmount()

    canvasClipboard.shapes = [structuredClone(getState().shapes.u1)]
    const canvasMenu = mount(React.createElement(NativeContextMenu, { x: 10, y: 10, mode: 'canvas', pageX: 0, pageY: 0, onClose: vi.fn() }))
    cleanup.push(canvasMenu.unmount)
    expect(canvasMenu.host.querySelector('.nce-context-menu').getAttribute('role')).toBeNull()
    expect(canvasMenu.host.querySelector('.nce-context-menu').getAttribute('aria-label')).toBe('Canvas actions')
    for (const label of ['Paste', 'Add note here', 'Add text here']) {
      expect(buttonByText(canvasMenu.host, label)?.disabled, label).toBe(true)
    }
  })

  it('stops contextmenu and dblclick propagation in both shape and canvas modes', () => {
    getState().addShape({ id: 's1', type: 'note', x: 0, y: 0, w: 120, h: 80, props: { content: 'A' } })
    getState().setSelection(['s1'])
    for (const mode of ['shape', 'canvas']) {
      const mounted = mount(React.createElement(NativeContextMenu, { x: 10, y: 10, mode, pageX: 0, pageY: 0, onClose: vi.fn() }))
      const menu = mounted.host.querySelector('.nce-context-menu')
      const onCtx = vi.fn()
      const onDbl = vi.fn()
      mounted.outer.addEventListener('contextmenu', onCtx)
      mounted.outer.addEventListener('dblclick', onDbl)
      act(() => {
        menu.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        menu.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      })
      expect(onCtx, `${mode} contextmenu`).not.toHaveBeenCalled()
      expect(onDbl, `${mode} dblclick`).not.toHaveBeenCalled()
      mounted.unmount()
    }
  })
})

describe('UX-135: connectorInteraction snap filtering and zoom-scaled drag threshold', () => {
  beforeEach(() => {
    getState().reset()
    history.clear()
  })

  it('never binds beginConnectorDraw startHit to draw, line, arrow, or portal shapes', () => {
    const forbiddenTypes = ['draw', 'line', 'arrow', 'portal']
    for (const type of forbiddenTypes) {
      const fake = { id: `bad-${type}`, type, pageId: getState().currentPageId, x: 100, y: 100, w: 80, h: 80, zIndex: 1, props: {} }
      const storeRef = { current: { shapes: { [fake.id]: fake }, camera: { x: 0, y: 0, z: 1 }, getToolStyle: () => ({}) } }
      const dragState = beginConnectorDraw({
        clientX: 120,
        clientY: 120,
        storeRef,
        hitTestConnectSnap: () => null,
        hitTest: () => fake,
        screenToPage: (x, y) => ({ x, y }),
      })
      expect(dragState.startBinding, type).toBeNull()
    }
  })

  it('skips hidden collapsed mindnode descendants in createConnectSnapHitTest while snapping to visible parent', () => {
    const { mapId, rootId } = createMap({ label: 'Root', x: 100, y: 100 })
    const childId = createNode({ mapId, parentId: rootId, label: 'Hidden Child' })
    getState().updateShape(childId, { x: 400, y: 100, w: 120, h: 40 })
    setCollapsed(rootId, true)

    const rootShape = getState().shapes[rootId]
    const childShape = getState().shapes[childId]
    const storeRef = { current: getState() }
    const snapHit = createConnectSnapHitTest((x, y) => ({ x, y }), storeRef)

    expect(snapHit(childShape.x + 10, childShape.y + 10)).toBeNull()
    expect(snapHit(rootShape.x + 10, rootShape.y + 10)?.id).toBe(rootId)
  })

  it('scales the 8px drag threshold by zoom in commitLineDraw and commitConnectorDraw', () => {
    const cases = [
      { z: 2, short: 3, long: 6 },     // threshold = 4 page px
      { z: 0.5, short: 12, long: 20 }, // threshold = 16 page px
      { z: 0.1, short: 24, long: 36 }, // clamped z=0.25 -> threshold = 32 page px
    ]

    for (const { z, short, long } of cases) {
      getState().reset()
      getState().setCamera({ x: 0, y: 0, z })
      const storeRef = { current: getState() }
      const screenToPage = (x, y) => ({ x, y })

      const lineShort = commitLineDraw({
        dragState: { startX: 0, startY: 0 },
        clientX: short,
        clientY: 0,
        shiftKey: false,
        storeRef,
        screenToPage,
      })
      expect(lineShort.committed, `line short z=${z}`).toBe(false)

      const lineLong = commitLineDraw({
        dragState: { startX: 0, startY: 0 },
        clientX: long,
        clientY: 0,
        shiftKey: false,
        storeRef,
        screenToPage,
      })
      expect(lineLong.committed, `line long z=${z}`).toBe(true)

      const arrowShort = commitConnectorDraw({
        dragState: { startX: 0, startY: 0, startBinding: null },
        clientX: short,
        clientY: 0,
        storeRef,
        hitTestConnectSnap: () => null,
        screenToPage,
      })
      expect(arrowShort.committed, `arrow short z=${z}`).toBe(false)

      const arrowLong = commitConnectorDraw({
        dragState: { startX: 0, startY: 0, startBinding: null },
        clientX: long,
        clientY: 0,
        storeRef,
        hitTestConnectSnap: () => null,
        screenToPage,
      })
      expect(arrowLong.committed, `arrow long z=${z}`).toBe(true)
    }
  })
})
