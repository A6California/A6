// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import {
  NUDGE_COALESCE_MS,
  buildCanvasKeyActions,
  handleCanvasEscape,
  handleShiftZoomKey,
} from './canvasKeymap.js'

function makeEvent(overrides = {}) {
  return {
    key: '',
    code: '',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  }
}

function dispatchKey(actions, e) {
  const k = typeof e.key === 'string' ? e.key.toLowerCase() : e.key
  for (const action of actions) {
    if (action.when(e, k)) {
      action.run(e, k)
      return true
    }
  }
  return false
}

describe('canvasKeymap keyboard fixes', () => {
  const dims = { w: 1200, h: 800 }

  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
    document.body.innerHTML = ''
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
    history.clear()
  })

  it('handles Shift+- zoom out via _, Minus, and NumpadSubtract, and Shift+= zoom in', () => {
    const zoomSpy = vi.spyOn(useCanvasStore.getState(), 'animatedZoomStep').mockImplementation(() => {})

    for (const ev of [
      makeEvent({ shiftKey: true, key: '_', code: 'Minus' }),
      makeEvent({ shiftKey: true, key: '-', code: 'Minus' }),
      makeEvent({ shiftKey: true, key: '_', code: 'NumpadSubtract' }),
    ]) {
      expect(handleShiftZoomKey(ev, dims)).toBe(true)
      expect(ev.preventDefault).toHaveBeenCalledTimes(1)
      expect(zoomSpy).toHaveBeenLastCalledWith(1, null, null, 1200, 800)
    }

    const zoomIn = makeEvent({ shiftKey: true, key: '+', code: 'Equal' })
    expect(handleShiftZoomKey(zoomIn, dims)).toBe(true)
    expect(zoomSpy).toHaveBeenLastCalledWith(-1, null, null, 1200, 800)
  })

  it('ignores Shift+S and Alt+F for single-letter tool keys', () => {
    const actions = buildCanvasKeyActions({
      gs: useCanvasStore.getState,
      dimensions: dims,
      viewportRef: { current: null },
      clipboardRef: { current: [] },
      pasteOffsetRef: { current: 0 },
    })
    expect(useCanvasStore.getState().currentTool).toBe('select')
    expect(dispatchKey(actions, makeEvent({ key: 'S', shiftKey: true, code: 'KeyS' }))).toBe(false)
    expect(dispatchKey(actions, makeEvent({ key: 'f', altKey: true, code: 'KeyF' }))).toBe(false)
    expect(useCanvasStore.getState().currentTool).toBe('select')
  })

  it('cycles N through note, sticky, document, text, and back to note', () => {
    const actions = buildCanvasKeyActions({
      gs: useCanvasStore.getState,
      dimensions: dims,
      viewportRef: { current: null },
      clipboardRef: { current: [] },
      pasteOffsetRef: { current: 0 },
    })
    const seen = []
    for (let i = 0; i < 5; i += 1) {
      dispatchKey(actions, makeEvent({ key: 'n', code: 'KeyN' }))
      seen.push(useCanvasStore.getState().currentTool)
    }
    expect(seen).toEqual(['note', 'sticky', 'document', 'text', 'note'])
  })

  it('ignores Cmd/Ctrl/Alt+Arrow for nudge and coalesces rapid nudges within 450ms into one undo step', () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'n1', type: 'note', x: 100, y: 100, w: 200, h: 120, props: { content: 'hi' } })
    store.setSelection(['n1'])
    const nudgeCoalesceRef = { current: null }
    const actions = buildCanvasKeyActions({
      gs: useCanvasStore.getState,
      dimensions: dims,
      viewportRef: { current: null },
      clipboardRef: { current: [] },
      pasteOffsetRef: { current: 0 },
      nudgeCoalesceRef,
    })

    expect(dispatchKey(actions, makeEvent({ key: 'ArrowRight', metaKey: true }))).toBe(false)
    expect(dispatchKey(actions, makeEvent({ key: 'ArrowRight', ctrlKey: true }))).toBe(false)
    expect(dispatchKey(actions, makeEvent({ key: 'ArrowRight', altKey: true }))).toBe(false)
    expect(useCanvasStore.getState().shapes.n1.x).toBe(100)

    // Three rapid nudges coalesce into one undo step.
    dispatchKey(actions, makeEvent({ key: 'ArrowRight' }))
    vi.advanceTimersByTime(100)
    dispatchKey(actions, makeEvent({ key: 'ArrowRight' }))
    vi.advanceTimersByTime(100)
    dispatchKey(actions, makeEvent({ key: 'ArrowRight' }))
    expect(useCanvasStore.getState().shapes.n1.x).toBe(103)
    expect(history.stack).toHaveLength(1)

    history.undo()
    expect(useCanvasStore.getState().shapes.n1.x).toBe(100)
    history.redo()
    expect(useCanvasStore.getState().shapes.n1.x).toBe(103)

    // Past the coalesce window -> separate undo entry.
    vi.advanceTimersByTime(NUDGE_COALESCE_MS + 50)
    dispatchKey(actions, makeEvent({ key: 'ArrowRight', shiftKey: true }))
    expect(useCanvasStore.getState().shapes.n1.x).toBe(113)
    expect(history.stack).toHaveLength(2)

    history.undo()
    expect(useCanvasStore.getState().shapes.n1.x).toBe(103)
    history.undo()
    expect(useCanvasStore.getState().shapes.n1.x).toBe(100)
  })

  it('skips locked shapes on Delete and Backspace while still preventing browser back', () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'locked-1', type: 'note', x: 10, y: 10, w: 100, h: 100, locked: true, props: {} })
    store.addShape({ id: 'open-1', type: 'note', x: 200, y: 10, w: 100, h: 100, locked: false, props: {} })
    const actions = buildCanvasKeyActions({
      gs: useCanvasStore.getState,
      dimensions: dims,
      viewportRef: { current: null },
      clipboardRef: { current: [] },
      pasteOffsetRef: { current: 0 },
    })

    // Only locked selected -> prevented, nothing deleted.
    store.setSelection(['locked-1'])
    const delEv = makeEvent({ key: 'Delete' })
    dispatchKey(actions, delEv)
    expect(delEv.preventDefault).toHaveBeenCalledTimes(1)
    expect(useCanvasStore.getState().shapes['locked-1']).toBeTruthy()
    expect(history.stack).toHaveLength(0)

    const backEv = makeEvent({ key: 'Backspace' })
    dispatchKey(actions, backEv)
    expect(backEv.preventDefault).toHaveBeenCalledTimes(1)
    expect(useCanvasStore.getState().shapes['locked-1']).toBeTruthy()

    // Mixed selection -> only unlocked shape is deleted.
    store.setSelection(['locked-1', 'open-1'])
    dispatchKey(actions, makeEvent({ key: 'Delete' }))
    expect(useCanvasStore.getState().shapes['locked-1']).toBeTruthy()
    expect(useCanvasStore.getState().shapes['open-1']).toBeUndefined()
  })

  it('does not deselect the canvas shape when Escape fires inside an inline input while editingId is null', () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'doc-1', type: 'document', x: 0, y: 0, w: 300, h: 400, props: { title: 'Spec', content: '' } })
    store.setSelection(['doc-1'])
    store.setEditingId(null)

    const input = document.createElement('input')
    input.className = 'nce-document__title-input'
    document.body.appendChild(input)
    input.focus()

    handleCanvasEscape(makeEvent({ key: 'Escape' }), false, useCanvasStore.getState)
    expect([...useCanvasStore.getState().selectedIds]).toEqual(['doc-1'])

    // With focus back on body, Escape clears the selection normally.
    input.blur()
    handleCanvasEscape(makeEvent({ key: 'Escape' }), false, useCanvasStore.getState)
    expect([...useCanvasStore.getState().selectedIds]).toEqual([])

    // When editingId is set, Escape exits editingId without clearing selection.
    store.setSelection(['doc-1'])
    store.setEditingId('doc-1')
    handleCanvasEscape(makeEvent({ key: 'Escape' }), false, useCanvasStore.getState)
    expect(useCanvasStore.getState().editingId).toBeNull()
    expect([...useCanvasStore.getState().selectedIds]).toEqual(['doc-1'])
  })
})
