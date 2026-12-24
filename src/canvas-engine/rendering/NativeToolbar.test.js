// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { handleToolbarStyleShortcut, stepNumericPreset } from './NativeToolbar.jsx'

function makeAltEvent(code, key, extra = {}) {
  return {
    code,
    key,
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    target: document.body,
    preventDefault: vi.fn(),
    ...extra,
  }
}

describe('stepNumericPreset', () => {
  const shapeStrokes = [1, 1.5, 2.5, 4, 6, 8]
  const textSizes = [12, 14, 16, 18, 20, 24, 28, 32, 40]

  it('steps monotonically without wrapping or dropping to 0', () => {
    expect(stepNumericPreset(shapeStrokes, 2, -1)).toBe(1.5)
    expect(stepNumericPreset(shapeStrokes, 1.5, -1)).toBe(1)
    expect(stepNumericPreset(shapeStrokes, 1, -1)).toBe(1)
    expect(stepNumericPreset(shapeStrokes, 2, 1)).toBe(2.5)
    expect(stepNumericPreset(shapeStrokes, 8, 1)).toBe(8)
    expect(stepNumericPreset(textSizes, 15, -1)).toBe(14)
    expect(stepNumericPreset(textSizes, 15, 1)).toBe(16)
  })
})

describe('handleToolbarStyleShortcut', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
    history.clear()
    vi.restoreAllMocks()
  })

  it('matches macOS Option e.code glyphs, steps arrow stroke down monotonically, and undoes cleanly', () => {
    const store = useCanvasStore.getState()
    const setToolStyle = vi.fn()
    store.addShape({
      id: 'arr-1',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 100,
      h: 20,
      props: { startX: 0, startY: 0, endX: 100, endY: 20, strokeWidth: 2, color: '#2A2928' },
    })
    store.setSelection(['arr-1'])

    const dec = makeAltEvent('BracketLeft', '“')
    handleToolbarStyleShortcut(dec, setToolStyle)
    expect(dec.preventDefault).toHaveBeenCalledTimes(1)
    expect(useCanvasStore.getState().shapes['arr-1'].props.strokeWidth).toBe(1.5)

    history.undo()
    expect(useCanvasStore.getState().shapes['arr-1'].props.strokeWidth).toBe(2)

    const inc = makeAltEvent('BracketRight', '‘')
    handleToolbarStyleShortcut(inc, setToolStyle)
    expect(useCanvasStore.getState().shapes['arr-1'].props.strokeWidth).toBe(2.5)

    const nextColor = makeAltEvent('Period', '≥')
    handleToolbarStyleShortcut(nextColor, setToolStyle)
    expect(useCanvasStore.getState().shapes['arr-1'].props.color).not.toBe('#2A2928')
    history.undo()
    expect(useCanvasStore.getState().shapes['arr-1'].props.color).toBe('#2A2928')
  })

  it('removes previously unset prop keys on undo', () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'doc-1',
      type: 'document',
      x: 0,
      y: 0,
      w: 300,
      h: 400,
      props: { title: 'Doc', content: '<p>Hello</p>' },
    })
    store.setSelection(['doc-1'])

    handleToolbarStyleShortcut(makeAltEvent('KeyF', 'ƒ'), vi.fn())
    expect(useCanvasStore.getState().shapes['doc-1'].props.fontFamily).toBe('mono')

    history.undo()
    expect('fontFamily' in useCanvasStore.getState().shapes['doc-1'].props).toBe(false)
  })

  it('applies fontSize, textAlign, and fontFamily shortcuts to document shapes and skips locked shapes', () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'doc-open',
      type: 'document',
      x: 0,
      y: 0,
      w: 300,
      h: 400,
      props: { title: 'Open', content: '<p>Body</p>', fontSize: 18, textAlign: 'left', fontFamily: 'sans' },
    })
    store.addShape({
      id: 'doc-locked',
      type: 'document',
      x: 350,
      y: 0,
      w: 300,
      h: 400,
      locked: true,
      props: { title: 'Locked', content: '<p>Body</p>', fontSize: 18, textAlign: 'left', fontFamily: 'sans' },
    })
    store.setSelection(['doc-open', 'doc-locked'])

    handleToolbarStyleShortcut(makeAltEvent('BracketRight', '‘'), vi.fn())
    handleToolbarStyleShortcut(makeAltEvent('Slash', '÷'), vi.fn())
    handleToolbarStyleShortcut(makeAltEvent('KeyF', 'ƒ'), vi.fn())

    const open = useCanvasStore.getState().shapes['doc-open'].props
    const locked = useCanvasStore.getState().shapes['doc-locked'].props
    expect(open).toMatchObject({ fontSize: 20, textAlign: 'center', fontFamily: 'mono' })
    expect(locked).toMatchObject({ fontSize: 18, textAlign: 'left', fontFamily: 'sans' })
  })
})
