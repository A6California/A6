import { beforeEach, describe, expect, it } from 'vitest'
import { acceptedLookWords, lookProp, sortLookWords } from './shapeLook.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'

// A6-585 phase 1: a look word lands on the prop the type draws, or it is
// refused with the words the type does take. Nothing is stored where no
// renderer reads it.

describe('look table', () => {
  it('names the drawn prop per type', () => {
    expect(lookProp('frame', 'fill')).toBe('background')
    expect(lookProp('primitive', 'fontSize')).toBe('labelFontSize')
    expect(lookProp('arrow', 'stroke')).toBe('color')
    expect(lookProp('frame', 'fontSize')).toBeNull()
    expect(acceptedLookWords('image')).toEqual([])
  })

  it('renames words the type draws under another prop, and refuses the rest', () => {
    const sorted = sortLookWords('primitive', { textColor: '#111111', textAlign: 'center', label: 'A' })
    expect(sorted.params).toEqual({ labelColor: '#111111', label: 'A' })
    expect(sorted.refused).toEqual([expect.objectContaining({ word: 'textAlign', state: 'not_supported' })])
    expect(sorted.refused[0].accepted).toContain('fill')
  })

  it('leaves types it does not govern alone', () => {
    expect(sortLookWords('mindnode', { fill: 'blue', fontSize: 9 }).params).toEqual({ fill: 'blue', fontSize: 9 })
  })
})

describe('per-word receipts', () => {
  const style = (id, params) => executeEmCanvasAction(createCanvasAdapter(null), 'manipulate', { operation: 'style', targets: [id], params })
  const shapes = () => useCanvasStore.getState().shapes

  beforeEach(() => {
    const store = useCanvasStore.getState()
    store.reset()
    store.addShape({ id: 'page', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: { label: '', background: '#ffffff', layout: { mode: 'stack' } } })
    store.addShape({ id: 'box', type: 'frame', parentId: 'page', x: 10, y: 10, w: 200, h: 100, props: { label: '', background: 'transparent', layout: { mode: 'stack' }, layoutItem: {} } })
    store.addShape({ id: 'loose', type: 'frame', x: 900, y: 0, w: 200, h: 100, props: { label: 'Loose', background: '#ffffff' } })
    store.addShape({ id: 'prim', type: 'primitive', x: 0, y: 600, w: 100, h: 100, props: { geo: 'rectangle', fill: '#eeeeee', label: 'A' } })
    store.addShape({ id: 'line', type: 'arrow', x: 0, y: 800, w: 200, h: 0, props: { color: '#333333' } })
  })

  it('says which words landed and which the type does not draw', async () => {
    const result = await style('loose', { fill: '#E86B5F', fontSize: 30 })
    expect(shapes().loose.props.background).toBe('#E86B5F')
    expect(shapes().loose.props.fontSize).toBeUndefined()
    expect(result.confirmed).toBe(false)
    expect(result.looks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'loose', word: 'fill', prop: 'background', state: 'applied' }),
      expect.objectContaining({ id: 'loose', word: 'fontSize', state: 'not_supported' }),
    ]))
    expect(result.error).toMatch(/does not draw "fontSize"/)
  })

  it('lands a shape label colour and weight on the label', async () => {
    const result = await style('prim', { textColor: '#2B6CB0', fontWeight: 700 })
    expect(shapes().prim.props.labelColor).toBe('#2B6CB0')
    expect(shapes().prim.props.labelFontWeight).toBe(700)
    expect(shapes().prim.props.textColor).toBeUndefined()
    expect(result.confirmed).not.toBe(false)
  })

  it('draws an arrow stroke as its colour and refuses a fill', async () => {
    const result = await style('line', { stroke: '#2B6CB0', fill: '#E86B5F' })
    expect(shapes().line.props.color).toBe('#2B6CB0')
    expect(shapes().line.props.fill).toBeUndefined()
    expect(result.looks).toEqual(expect.arrayContaining([expect.objectContaining({ word: 'fill', state: 'not_supported' })]))
  })

  it('keeps an arrow colour A6 cannot draw and says so', async () => {
    const result = await style('line', { color: 'pink' })
    expect(shapes().line.props.color).toBe('#333333')
    expect(result.confirmed).toBe(false)
  })

  it('marks an edit inside a live layout as not yet settled', async () => {
    expect((await style('box', { fill: '#E86B5F' })).settled).toBe(false)
    expect((await style('loose', { fill: '#E86B5F' })).settled).toBe(true)
  })
})
