import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import {
  applyMindnodeFillsWithHistory,
  commitStyleHistory,
  styleCoalesceKey,
} from './applyMindnodeFillsWithHistory.js'
import {
  applyPropToShapes,
  applyStrokeToShapes,
  computeActiveStroke,
  computePopoverCapabilities,
  defaultTextStyleForShape,
  getShapeStyle,
  getToolModeStyle,
  getTransparentColorConfig,
  isNoneColor,
} from './useStylePopoverLogic.js'

describe('getShapeStyle', () => {
  it('uses frame background as the editable color', () => {
    const style = getShapeStyle([{
      id: 'frame-1',
      type: 'frame',
      props: {
        background: '#F2EDE4',
        colorTint: '#FFD60022',
      },
    }])

    expect(style.color).toBe('#F2EDE4')
  })

  it('preserves transparent background on frames and empty fill on mindnodes', () => {
    const frameStyle = getShapeStyle([{
      id: 'frame-t',
      type: 'frame',
      props: { background: 'transparent' },
    }])
    expect(frameStyle.color).toBe('transparent')

    const nodeStyle = getShapeStyle([{
      id: 'node-1',
      type: 'mindnode',
      props: { content: 'Idea' },
    }])
    expect(nodeStyle.color).toBe('')
  })
})

describe('isNoneColor', () => {
  it('matches transparent, none, and empty string only', () => {
    expect(isNoneColor('transparent')).toBe(true)
    expect(isNoneColor('TRANSPARENT')).toBe(true)
    expect(isNoneColor('none')).toBe(true)
    expect(isNoneColor('')).toBe(true)
    expect(isNoneColor('#FFFFFF')).toBe(false)
    expect(isNoneColor(null)).toBe(false)
    expect(isNoneColor(undefined)).toBe(false)
  })
})

describe('getTransparentColorConfig', () => {
  it('allows transparent for frames and reports active state accurately', () => {
    const transparentFrame = { id: 'f1', type: 'frame', props: { background: 'transparent' } }
    const coloredFrame = { id: 'f2', type: 'frame', props: { background: '#E9CEE5' } }

    expect(getTransparentColorConfig([transparentFrame], false, 'select', null)).toEqual({
      allowTransparent: true,
      isTransparent: true,
      noneLabel: 'Transparent',
    })
    expect(getTransparentColorConfig([coloredFrame], false, 'select', null)).toEqual({
      allowTransparent: true,
      isTransparent: false,
      noneLabel: 'Transparent',
    })
  })

  it('allows transparent for fill primitives, but not lines or icons', () => {
    const rect = { id: 'p1', type: 'primitive', props: { geo: 'rectangle', fill: 'none' } }
    const line = { id: 'p2', type: 'primitive', props: { geo: 'line', fill: '#1A1A1A' } }
    const icon = { id: 'p3', type: 'primitive', props: { geo: 'icon', fill: '#1A1A1A' } }

    expect(getTransparentColorConfig([rect], false, 'select', null)).toEqual({
      allowTransparent: true,
      isTransparent: true,
      noneLabel: 'Transparent',
    })
    expect(getTransparentColorConfig([line], false, 'select', null).allowTransparent).toBe(false)
    expect(getTransparentColorConfig([icon], false, 'select', null).allowTransparent).toBe(false)
  })

  it('allows default no-fill for mindnodes and disables transparent for notes, text, and arrows', () => {
    const mindnode = { id: 'm1', type: 'mindnode', props: { content: 'Idea' } }
    const note = { id: 'n1', type: 'note', props: { color: '#F5CA49' } }
    const text = { id: 't1', type: 'text', props: { color: '#1A1A1A' } }
    const arrow = { id: 'a1', type: 'arrow', props: { color: '#2A2928' } }

    expect(getTransparentColorConfig([mindnode], false, 'select', null)).toEqual({
      allowTransparent: true,
      isTransparent: true,
      noneLabel: 'Default (no fill)',
    })
    expect(getTransparentColorConfig([note], false, 'select', null).allowTransparent).toBe(false)
    expect(getTransparentColorConfig([text], false, 'select', null).allowTransparent).toBe(false)
    expect(getTransparentColorConfig([arrow], false, 'select', null).allowTransparent).toBe(false)
  })

  it('supports frame and primitive tool modes', () => {
    expect(getTransparentColorConfig([], true, 'frame', { background: 'transparent' })).toEqual({
      allowTransparent: true,
      isTransparent: true,
      noneLabel: 'Transparent',
    })
    expect(getTransparentColorConfig([], true, 'primitive', { fill: '#7BB3D6' })).toEqual({
      allowTransparent: true,
      isTransparent: false,
      noneLabel: 'Transparent',
    })
    expect(getTransparentColorConfig([], true, 'note', { color: '#F5CA49' }).allowTransparent).toBe(false)
  })
})

describe('UX-25 tool-style mode defaults', () => {
  it('merges toolStyle overrides with each tool real defaults', () => {
    expect(getToolModeStyle('text', null)).toMatchObject({
      color: 'rgba(0,0,0,0.85)',
      fontFamily: 'serif',
      fontSize: 32,
      textAlign: 'left',
    })
    expect(getToolModeStyle('sticky', null)).toMatchObject({
      color: '#F5CA49',
      fontFamily: 'serif',
      fontSize: 24,
      textAlign: 'center',
      shadow: true,
    })
    expect(getToolModeStyle('note', null)).toMatchObject({
      fontFamily: 'serif',
      fontSize: 18,
      textAlign: 'left',
      shadow: false,
    })
    expect(getToolModeStyle('document', null)).toMatchObject({
      color: '#FFFFFF',
      fontFamily: 'serif',
      fontSize: 18,
      textAlign: 'left',
      shadow: false,
    })
    expect(getToolModeStyle('primitive', { fill: 'none' })).toMatchObject({
      fill: 'none',
      strokeWidth: 1.5,
    })
    expect(getToolModeStyle('text', { fontFamily: 'mono', fontSize: 48 })).toMatchObject({
      fontFamily: 'mono',
      fontSize: 48,
      textAlign: 'left',
    })
  })
})

describe('UX-26 typography defaults, document capability, and mixed selections', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    useCanvasStore.getState().reset()
    history.clear()
  })

  it('matches rendered typography defaults and text color fallback', () => {
    const card = { id: 'c1', type: 'note', props: { variant: 'card' } }
    const sticky = { id: 's1', type: 'note', props: { variant: 'sticky' } }
    const text = { id: 't1', type: 'text', props: {} }
    const doc = { id: 'd1', type: 'document', props: {} }

    expect(defaultTextStyleForShape(card)).toEqual({ fontFamily: 'sans', fontSize: 14, textAlign: 'left' })
    expect(defaultTextStyleForShape(sticky)).toEqual({ fontFamily: 'serif', fontSize: 36, textAlign: 'center' })
    expect(defaultTextStyleForShape(text)).toEqual({ fontFamily: 'sans', fontSize: 18, textAlign: 'left' })
    expect(defaultTextStyleForShape(doc)).toEqual({ fontFamily: 'serif', fontSize: 18, textAlign: 'left' })

    expect(getShapeStyle([card])).toMatchObject({ fontFamily: 'sans', fontSize: 14, textAlign: 'left' })
    expect(getShapeStyle([sticky])).toMatchObject({ fontFamily: 'serif', fontSize: 36, textAlign: 'center' })
    expect(getShapeStyle([text])).toMatchObject({ color: 'rgba(0,0,0,0.85)', fontFamily: 'sans', fontSize: 18, textAlign: 'left' })
    expect(getShapeStyle([doc])).toMatchObject({ fontFamily: 'serif', fontSize: 18, textAlign: 'left' })
  })

  it('includes document shapes in hasText capability', () => {
    const doc = { id: 'd1', type: 'document', props: {} }
    expect(computePopoverCapabilities([doc], false, 'select').hasText).toBe(true)
  })

  it('updates both draw and arrow/primitive shapes in mixed stroke selections with one undo step', () => {
    const st = useCanvasStore.getState()
    st.addShape({ id: 'draw-1', type: 'draw', props: { tool: 'draw', size: 4 } })
    st.addShape({ id: 'arrow-1', type: 'arrow', props: { strokeWidth: 2 } })
    st.addShape({ id: 'prim-1', type: 'primitive', props: { geo: 'rectangle', strokeWidth: 1.5 } })

    const shapes = [st.getShape('arrow-1'), st.getShape('draw-1'), st.getShape('prim-1')]
    expect(computeActiveStroke(false, 'select', null, true, getShapeStyle(shapes), shapes)).toBe(4)
    expect(computeActiveStroke(false, 'select', null, false, getShapeStyle(shapes), shapes)).toBe(2)

    applyStrokeToShapes(['draw-1', 'arrow-1', 'prim-1'], false, 'select', true, 8)
    expect(useCanvasStore.getState().shapes['draw-1'].props.size).toBe(8)
    expect(useCanvasStore.getState().shapes['arrow-1'].props.strokeWidth).toBe(8)
    expect(useCanvasStore.getState().shapes['prim-1'].props.strokeWidth).toBe(8)
    expect(history.stack).toHaveLength(1)

    history.undo()
    expect(useCanvasStore.getState().shapes['draw-1'].props.size).toBe(4)
    expect(useCanvasStore.getState().shapes['arrow-1'].props.strokeWidth).toBe(2)
    expect(useCanvasStore.getState().shapes['prim-1'].props.strokeWidth).toBe(1.5)
  })

  it('scopes text and shadow props to capable shapes in mixed selections', () => {
    const st = useCanvasStore.getState()
    st.addShape({ id: 'note-1', type: 'note', props: { variant: 'card', fontSize: 14, shadow: false } })
    st.addShape({ id: 'prim-1', type: 'primitive', props: { geo: 'rectangle', fill: '#FAE4E0' } })
    const beforePrimTool = st.getToolStyle('primitive')

    applyPropToShapes(['note-1', 'prim-1'], 'fontSize', 28)
    expect(useCanvasStore.getState().shapes['note-1'].props.fontSize).toBe(28)
    expect(useCanvasStore.getState().shapes['prim-1'].props.fontSize).toBeUndefined()
    expect(useCanvasStore.getState().getToolStyle('primitive')).toEqual(beforePrimTool)

    applyPropToShapes(['note-1', 'prim-1'], 'shadow', true)
    expect(useCanvasStore.getState().shapes['note-1'].props.shadow).toBe(true)
    expect(useCanvasStore.getState().shapes['prim-1'].props.shadow).toBeUndefined()

    history.undo()
    expect(useCanvasStore.getState().shapes['note-1'].props.shadow).toBe(false)
    history.undo()
    expect(useCanvasStore.getState().shapes['note-1'].props.fontSize).toBe(14)
  })
})

describe('UX-24 style history coalescing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    useCanvasStore.getState().reset()
    history.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    useCanvasStore.getState().reset()
    history.clear()
  })

  it('coalesces 15 rapid mindnode fill ticks into one undo step', () => {
    useCanvasStore.getState().addShape({ id: 'mm-1', type: 'mindnode', props: { content: 'Root' } })
    for (let i = 1; i <= 15; i += 1) {
      const hex = `#${i.toString(16).padStart(2, '0')}44AA`.toUpperCase()
      const prev = useCanvasStore.getState().shapes['mm-1'].props?.fill
      applyMindnodeFillsWithHistory([{ id: 'mm-1', prev }], hex)
      vi.advanceTimersByTime(30)
    }
    expect(history.stack).toHaveLength(1)
    expect(useCanvasStore.getState().shapes['mm-1'].props.fill).toBe('#0F44AA')

    history.undo()
    expect(useCanvasStore.getState().shapes['mm-1'].props.fill).toBeUndefined()

    history.redo()
    expect(useCanvasStore.getState().shapes['mm-1'].props.fill).toBe('#0F44AA')
  })

  it('starts a new step after the 450ms window, on fill clear, and after redo', () => {
    useCanvasStore.getState().addShape({ id: 'mm-1', type: 'mindnode', props: { content: 'Root' } })
    applyMindnodeFillsWithHistory([{ id: 'mm-1', prev: undefined }], '#112233')
    vi.advanceTimersByTime(500)
    applyMindnodeFillsWithHistory([{ id: 'mm-1', prev: '#112233' }], '#445566')
    expect(history.stack).toHaveLength(2)

    // Clearing fill does not coalesce with preceding color pick
    applyMindnodeFillsWithHistory([{ id: 'mm-1', prev: '#445566' }], '')
    expect(history.stack).toHaveLength(3)

    // Post-redo edit starts a fresh entry rather than mutating the redone step
    history.undo()
    history.redo()
    commitStyleHistory([{ id: 'mm-1', props: { fill: '#778899' } }], {
      label: 'Color shapes',
      coalesceKey: styleCoalesceKey(['mm-1'], 'mindnode:fill'),
    })
    expect(history.stack).toHaveLength(4)

    // A fresh color pick followed immediately by another edit after undo+redo
    vi.advanceTimersByTime(600)
    commitStyleHistory([{ id: 'mm-1', props: { fill: '#AABBCC' } }], {
      label: 'Color shapes',
      coalesceKey: styleCoalesceKey(['mm-1'], 'color'),
    })
    history.undo()
    history.redo()
    commitStyleHistory([{ id: 'mm-1', props: { fill: '#DDEEFF' } }], {
      label: 'Color shapes',
      coalesceKey: styleCoalesceKey(['mm-1'], 'color'),
    })
    expect(history.stack).toHaveLength(6)
  })
})
