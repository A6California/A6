import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { getShapeVerificationStyle } from '../../utils/museShapeFingerprint.js'

describe('Em can set the note and document shadow', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('keeps shadow when Em styles a sticky, a card, and a document', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'sticky-1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { variant: 'sticky', content: 'Sticky', color: 'yellow' } })
    store.addShape({ id: 'card-1', type: 'note', x: 240, y: 0, w: 280, h: 180, props: { variant: 'card', content: 'Card', color: '#F4F3EE' } })
    store.addShape({ id: 'doc-1', type: 'document', x: 560, y: 0, w: 240, h: 200, props: { title: 'Doc', content: '' } })
    const editor = createCanvasAdapter(null)

    const off = await executeEmCanvasAction(editor, 'manipulate', {
      operation: 'style',
      targets: ['sticky-1', 'card-1', 'doc-1'],
      params: { shadow: 'off' },
    })
    expect(off.success).toBe(true)

    const shapes = useCanvasStore.getState().shapes
    expect(shapes['sticky-1'].props.shadow).toBe(false)
    expect(shapes['card-1'].props.shadow).toBe(false)
    expect(shapes['doc-1'].props.shadow).toBe(false)
    expect(shapes['sticky-1'].props.content).toBe('Sticky')
    expect(getShapeVerificationStyle(shapes['sticky-1']).shadow).toBe(false)

    await executeEmCanvasAction(editor, 'manipulate', {
      operation: 'style',
      targets: ['sticky-1'],
      params: { shadow: true },
    })
    expect(useCanvasStore.getState().shapes['sticky-1'].props.shadow).toBe(true)
    expect(useCanvasStore.getState().shapes['card-1'].props.shadow).toBe(false)
  })

  it('places a new sticky flat when create asks for shadow off', async () => {
    const editor = createCanvasAdapter(null)
    const created = await executeEmCanvasAction(editor, 'create', {
      type: 'note',
      config: { id: 'flat-1', x: 40, y: 40, w: 200, h: 200, variant: 'sticky', content: 'Flat', shadow: 'off' },
    })
    expect(created.success).toBe(true)
    expect(useCanvasStore.getState().shapes['flat-1'].props.shadow).toBe(false)
    expect(useCanvasStore.getState().shapes['flat-1'].props.variant).toBe('sticky')
  })

  it('does not write shadow onto a shape that has no shadow control', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'text-1', type: 'text', x: 0, y: 0, w: 120, h: 40, props: { content: 'Label' } })
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'manipulate', {
      operation: 'style',
      targets: ['text-1'],
      params: { shadow: false },
    })
    expect(useCanvasStore.getState().shapes['text-1'].props.shadow).toBeUndefined()
  })
})
