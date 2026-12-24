import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'

async function style(editor, id, params) {
  return executeEmCanvasAction(editor, 'manipulate', {
    operation: 'style',
    targets: [id],
    params,
  })
}

describe('Em look settings land on the board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('sets vertical align and text align on notes and cards, and text align on text', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'sticky', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { variant: 'sticky', content: 'Sticky' } })
    store.addShape({ id: 'card', type: 'note', x: 220, y: 0, w: 280, h: 160, props: { variant: 'card', content: 'Card' } })
    store.addShape({ id: 'label', type: 'text', x: 0, y: 220, w: 160, h: 40, props: { content: 'Label' } })
    const editor = createCanvasAdapter(null)

    expect((await style(editor, 'sticky', { verticalAlign: 'top', textAlign: 'left' })).success).toBe(true)
    expect((await style(editor, 'card', { verticalAlign: 'bottom', textAlign: 'center' })).success).toBe(true)
    expect((await style(editor, 'label', { textAlign: 'right' })).success).toBe(true)

    const shapes = useCanvasStore.getState().shapes
    expect(shapes.sticky.props.verticalAlign).toBe('top')
    expect(shapes.sticky.props.textAlign).toBe('left')
    expect(shapes.card.props.verticalAlign).toBe('bottom')
    expect(shapes.card.props.textAlign).toBe('center')
    expect(shapes.label.props.textAlign).toBe('right')
    expect(shapes.label.props.verticalAlign).toBeUndefined()
  })

  it('writes a document title and paper color, including when color is the word used', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'doc', type: 'document', x: 0, y: 0, w: 240, h: 180, props: { title: 'Old', content: '<p>Body</p>' } })
    const editor = createCanvasAdapter(null)

    await style(editor, 'doc', { title: 'Notes', background: '#F3EDE2' })
    expect(useCanvasStore.getState().shapes.doc.props.title).toBe('Notes')
    expect(useCanvasStore.getState().shapes.doc.props.background).toBe('#F3EDE2')

    await style(editor, 'doc', { color: '#E7F0E4' })
    const doc = useCanvasStore.getState().shapes.doc.props
    expect(doc.background).toBe('#E7F0E4')
    expect(doc.color).toBeUndefined()
    expect(doc.content).toBe('<p>Body</p>')
  })

  it('sets image frame, hairline, and rotation, and grows the box for the matte', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'photo', type: 'image', x: 0, y: 0, w: 160, h: 120, props: { src: 'data:image/png;base64,xx', alt: 'Photo' } })
    const editor = createCanvasAdapter(null)

    await style(editor, 'photo', { matteFrame: true, hairlineBorder: 'on', rotation: 90 })
    const photo = useCanvasStore.getState().shapes.photo
    expect(photo.props.matteFrame).toBe(true)
    expect(photo.props.hairlineBorder).toBe(true)
    expect(photo.rotation).toBe(90)
    expect(photo.h).toBe(170)
    expect(photo.props.alt).toBe('Photo')
  })

  it('keeps shape color as the fill and writes stroke, dash, opacity, and geo', async () => {
    const store = useCanvasStore.getState()
    store.addShape({
      id: 'box',
      type: 'primitive',
      x: 0, y: 0, w: 120, h: 80,
      props: { geo: 'rectangle', fill: '#F4F3EE', stroke: 'rgba(0,0,0,0.15)', dash: 'solid', opacity: 1 },
    })
    const editor = createCanvasAdapter(null)

    await style(editor, 'box', { color: '#F5CA49', stroke: '#1F1F1F', dash: 'dashed', opacity: 40, geo: 'ellipse' })
    const box = useCanvasStore.getState().shapes.box.props
    expect(box.fill).toBe('#F5CA49')
    expect(box.stroke).toBe('#1F1F1F')
    expect(box.dash).toBe('dashed')
    expect(box.opacity).toBe(0.4)
    expect(box.geo).toBe('ellipse')
  })

  it('creates a sticky with align already set', async () => {
    const editor = createCanvasAdapter(null)
    const created = await executeEmCanvasAction(editor, 'create', {
      type: 'note',
      config: {
        id: 'made',
        x: 0, y: 0, w: 200, h: 200,
        content: 'Hi',
        variant: 'sticky',
        verticalAlign: 'bottom',
        textAlign: 'left',
      },
    })
    expect(created.success).toBe(true)
    expect(useCanvasStore.getState().shapes.made.props.verticalAlign).toBe('bottom')
    expect(useCanvasStore.getState().shapes.made.props.textAlign).toBe('left')
    expect(useCanvasStore.getState().shapes.made.props.variant).toBe('sticky')
  })

  it('does not store opacity on a note, card, document, text, or image', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'sticky', type: 'note', x: 0, y: 0, w: 80, h: 80, props: { variant: 'sticky', content: 'A' } })
    store.addShape({ id: 'card', type: 'note', x: 100, y: 0, w: 80, h: 80, props: { variant: 'card', content: 'B' } })
    store.addShape({ id: 'doc', type: 'document', x: 0, y: 100, w: 80, h: 80, props: { title: 'D', content: '' } })
    store.addShape({ id: 'label', type: 'text', x: 100, y: 100, w: 80, h: 40, props: { content: 'T' } })
    store.addShape({ id: 'photo', type: 'image', x: 200, y: 0, w: 80, h: 80, props: { src: 'x' } })
    const editor = createCanvasAdapter(null)
    for (const id of ['sticky', 'card', 'doc', 'label', 'photo']) {
      await style(editor, id, { opacity: 0.4 })
    }
    const shapes = useCanvasStore.getState().shapes
    for (const id of ['sticky', 'card', 'doc', 'label', 'photo']) {
      expect(shapes[id].props.opacity).toBeUndefined()
    }
  })

  it('creates a primitive that can be seen when no opacity is given', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeEmCanvasAction(editor, 'create', {
      type: 'primitive',
      config: { x: 0, y: 0, w: 280, h: 100, geo: 'rectangle', label: 'Add payment', fill: '#C2E5FF' },
    })
    expect(result.success).not.toBe(false)
    const shape = Object.values(useCanvasStore.getState().shapes).find((s) => s.type === 'primitive')
    expect(shape).toBeTruthy()
    expect(shape.props.opacity).not.toBe(0)
  })
})

describe('a batch align lines up the edge asked for (change_board)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('right, center and bottom land from the real sizes', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'wide', type: 'note', x: 0, y: 0, w: 300, h: 100, props: { content: 'Wide' } })
    store.addShape({ id: 'thin', type: 'note', x: 40, y: 200, w: 100, h: 160, props: { content: 'Thin' } })
    const editor = createCanvasAdapter(null)
    const align = (alignment) => executeEmCanvasAction(editor, 'batch', {
      batch: { id: `tx-${alignment}`, operations: [{ id: 'op1', actionType: 'manipulate', params: { operation: 'align', targets: ['wide', 'thin'], params: { alignment } } }] },
    })
    const box = (id) => useCanvasStore.getState().shapes[id]

    await align('right')
    expect(box('wide').x + box('wide').w).toBe(box('thin').x + box('thin').w)
    await align('center')
    expect(box('wide').x + box('wide').w / 2).toBe(box('thin').x + box('thin').w / 2)
    await align('bottom')
    expect(box('wide').y + box('wide').h).toBe(box('thin').y + box('thin').h)
  })
})

describe('change_board puts items inside a frame on the real board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('a new frame with new notes, and an old note moved in, all land inside and move with it', async () => {
    const { compileChanges } = await import('../../../server/agent-v2/tools/changeBoard.js')
    const store = useCanvasStore.getState()
    store.addShape({ id: 'old', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'Old', variant: 'sticky' } })
    let n = 0
    const compiled = compileChanges({ changes: [
      { op: 'create', type: 'frame', label: 'Box', ref: 'box' },
      { op: 'create', type: 'note', text: 'One', into: 'box' },
      { op: 'create', type: 'note', text: 'Two', into: 'box' },
      { op: 'move', ids: ['old'], into: 'box' },
    ] }, { shapes: useCanvasStore.getState().shapes, newId: () => `n${++n}` })
    expect(compiled.error).toBeUndefined()
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'batch', { batch: { id: 'tx', operations: compiled.operations } })
    const all = useCanvasStore.getState().shapes
    const frame = all.n1
    for (const id of ['n2', 'n3', 'old']) {
      const kid = all[id]
      expect(kid.parentId).toBe('n1')
      expect(kid.x >= frame.x && kid.y >= frame.y && kid.x + kid.w <= frame.x + frame.w && kid.y + kid.h <= frame.y + frame.h).toBe(true)
    }
    const before = all.old.x
    await executeEmCanvasAction(editor, 'manipulate', { operation: 'move', targets: ['n1'], params: { dx: 100, dy: 0 } })
    expect(useCanvasStore.getState().shapes.old.x).toBe(before + 100)
  })
})
