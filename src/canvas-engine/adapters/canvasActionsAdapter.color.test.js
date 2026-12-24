import { beforeEach, describe, expect, it } from 'vitest'
import { createCanvasAdapter } from './canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { CATEGORY, EMPHASIS, EMPHASIS_TINT } from '../layout/boardTokens.js'
import { contrastRatio, primitiveLabelColor } from '../utils/colorContrast.js'

// A6-585: a colour edit lands on the prop each type paints from, and a
// receipt never says "done" for a change the board did not take.

async function style(editor, id, params) {
  return executeEmCanvasAction(editor, 'manipulate', {
    operation: 'style',
    targets: [id],
    params,
  })
}

function seed() {
  const store = useCanvasStore.getState()
  store.addShape({ id: 'page', type: 'frame', x: 0, y: 0, w: 600, h: 400, props: { label: '', background: '#ffffff', layout: { type: 'stack' } } })
  store.addShape({ id: 'box', type: 'frame', parentId: 'page', x: 10, y: 10, w: 200, h: 100, props: { label: '', background: 'transparent', layout: { type: 'stack' }, layoutItem: {} } })
  store.addShape({ id: 'note', type: 'note', x: 700, y: 0, w: 150, h: 150, props: { content: 'hi', color: '#F5CA49' } })
  store.addShape({ id: 'prim', type: 'primitive', x: 900, y: 0, w: 100, h: 100, props: { geo: 'rectangle', fill: '#eeeeee' } })
  store.addShape({ id: 'doc', type: 'document', x: 0, y: 500, w: 200, h: 200, props: { title: 'D', content: '<p>x</p>' } })
  store.addShape({ id: 'img', type: 'image', x: 300, y: 500, w: 200, h: 200, props: { src: 'data:image/png;base64,xx' } })
}

const shapes = () => useCanvasStore.getState().shapes

describe('colour words land on the drawn prop', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  it.each([
    ['background'], ['fill'], ['color'],
  ])('a layout box takes %s as its background', async (word) => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'box', { [word]: '#E86B5F' })
    expect(shapes().box.props.background).toBe('#E86B5F')
    expect(result.confirmed).not.toBe(false)
    expect(result.ignored).toBeUndefined()
  })

  it('a note takes fill as its colour', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'note', { fill: '#7BB3D6' })
    expect(shapes().note.props.color).toBe('#7BB3D6')
    expect(shapes().note.props.fill).toBeUndefined()
    expect(result.confirmed).not.toBe(false)
  })

  it('a primitive takes background as its fill', async () => {
    const editor = createCanvasAdapter(null)
    await style(editor, 'prim', { background: '#8ECFA0' })
    expect(shapes().prim.props.fill).toBe('#8ECFA0')
  })

  it('a document takes fill as its paper', async () => {
    const editor = createCanvasAdapter(null)
    await style(editor, 'doc', { fill: '#F3EDE2' })
    expect(shapes().doc.props.background).toBe('#F3EDE2')
  })

  it('resolves palette names to the drawn colour, from the soft set agents use (A6-587)', async () => {
    const editor = createCanvasAdapter(null)
    await style(editor, 'box', { fill: 'blue' })
    expect(shapes().box.props.background).toBe(CATEGORY.blue)
  })
})

describe('receipts report what the board did not take', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  it('refuses a colour it cannot draw instead of painting it dark grey', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'note', { color: 'chartreuse-ish' })
    expect(shapes().note.props.color).toBe('#F5CA49')
    expect(result.confirmed).toBe(false)
    expect(result.ignored).toEqual([expect.objectContaining({ id: 'note', word: 'color' })])
    expect(result.error).toMatch(/not a colour A6 can draw/)
  })

  it('reports a colour on an image as ignored', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'img', { fill: '#E86B5F' })
    expect(shapes().img.props.fill).toBeUndefined()
    expect(result.confirmed).toBe(false)
    expect(result.ignored[0]).toMatchObject({ id: 'img', word: 'fill' })
  })

  it('reports a word the type does not use', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'note', { banana: 1 })
    expect(result.confirmed).toBe(false)
    expect(result.ignored[0]).toMatchObject({ id: 'note', word: 'banana' })
  })

  it('keeps the parts that landed and names the parts that did not', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeEmCanvasAction(editor, 'manipulate', {
      operation: 'style',
      targets: ['box', 'img'],
      params: { fill: '#E86B5F' },
    })
    expect(shapes().box.props.background).toBe('#E86B5F')
    expect(result.manipulatedIds).toContain('box')
    expect(result.confirmed).toBe(false)
    expect(result.ignored.map(item => item.id)).toEqual(['img'])
  })

  it('setting a value the shape already has is not a failure', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'box', { background: 'transparent' })
    expect(result.confirmed).not.toBe(false)
  })
})

describe('clearing a colour', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('fill none on a mind-map node clears its fill', async () => {
    useCanvasStore.getState().addShape({ id: 'idea', type: 'mindnode', x: 0, y: 0, w: 168, h: 48, props: { content: 'Idea', fill: '#fef9c3' } })
    const editor = createCanvasAdapter(null)
    await style(editor, 'idea', { fill: 'none' })
    expect(useCanvasStore.getState().shapes.idea.props.fill || null).toBeFalsy()
  })
})

describe('palette names as people say them (A6-585 phase 2)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  it('takes "light blue" and "gray"', async () => {
    const editor = createCanvasAdapter(null)
    await style(editor, 'box', { fill: 'light blue' })
    expect(shapes().box.props.background).toBe(CATEGORY.blue)
    await style(editor, 'box', { fill: 'Gray' })
    expect(shapes().box.props.background).toBe(CATEGORY.gray)
  })
})

describe('the update and batch paths speak the same look words (A6-585 phase 2)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  it('a batch update lands fill on a frame background, even when the caller guesses the type wrong', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeEmCanvasAction(editor, 'batch', {
      batch: { id: 'tx', operations: [{ id: 'op1', actionType: 'update', params: { id: 'box', type: 'note', config: { fill: 'blue' } } }] },
    })
    expect(shapes().box.props.background).toBe(CATEGORY.blue)
    expect(result.operationResults[0].confirmed).toBeUndefined()
  })

  it('a batch update says which words the type does not draw', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeEmCanvasAction(editor, 'batch', {
      batch: { id: 'tx', operations: [{ id: 'op1', actionType: 'update', params: { id: 'box', config: { fill: 'blue', fontSize: 30 } } }] },
    })
    expect(shapes().box.props.background).toBe(CATEGORY.blue)
    expect(shapes().box.props.fontSize).toBeUndefined()
    expect(result.operationResults[0]).toEqual(expect.objectContaining({
      confirmed: false,
      ignored: [expect.objectContaining({ id: 'box', word: 'fontSize', state: 'not_supported' })],
    }))
  })
})

describe('a batch update restyles an arrow line (change_board)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('sets routing, ends and label, and a straight arrow loses its bend', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'A' } })
    store.addShape({ id: 'n2', type: 'note', x: 300, y: 0, w: 100, h: 100, props: { content: 'B' } })
    store.addShape({ id: 'arr', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { routing: 'direct', bend: 0.4, startBinding: { shapeId: 'n1' }, endBinding: { shapeId: 'n2' } } })
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'batch', {
      batch: { id: 'tx', operations: [{ id: 'op1', actionType: 'update', params: { id: 'arr', config: { routing: 'elbow', bend: 0, arrowheadStart: 'dot', label: 'yes' } } }] },
    })
    expect(shapes().arr.props).toMatchObject({ routing: 'elbow', bend: 0, arrowheadStart: 'dot', label: 'yes' })
    await executeEmCanvasAction(editor, 'batch', {
      batch: { id: 'tx2', operations: [{ id: 'op1', actionType: 'update', params: { id: 'arr', config: { routing: 'direct', bend: 0 } } }] },
    })
    expect(shapes().arr.props).toMatchObject({ routing: 'direct', bend: 0 })
  })
})

describe('update uses the shape type from the board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  it('applies a frame background when the caller names no type', async () => {
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'update', { id: 'box', config: { background: '#123456' } })
    expect(shapes().box.props.background).toBe('#123456')
  })
})

describe('agent-built work takes the soft set (A6-587)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  const create = (editor, type, config) => executeEmCanvasAction(editor, 'create', { type, config: { x: 0, y: 0, ...config } })
  const only = (type) => Object.values(shapes()).filter(s => s.type === type && !['note', 'prim', 'box', 'page', 'doc', 'img'].includes(s.id))

  it('colour words on a new sticky, box and frame resolve to the soft hex', async () => {
    const editor = createCanvasAdapter(null)
    await create(editor, 'note', { text: 'a', color: 'blue' })
    await create(editor, 'note', { text: 'b', fill: 'pink' })
    await create(editor, 'primitive', { fill: 'teal', label: 'x' })
    await create(editor, 'frame', { label: 'F', fill: 'green' })
    expect(only('note').map(s => s.props.color)).toEqual([CATEGORY.blue, CATEGORY.pink])
    expect(only('primitive')[0].props.fill).toBe(CATEGORY.teal)
    expect(only('frame')[0].props.background).toBe(CATEGORY.green)
  })

  it('a new agent sticky with no colour is the soft yellow, not dark grey', async () => {
    const editor = createCanvasAdapter(null)
    await create(editor, 'note', { text: 'hi' })
    expect(only('note')[0].props.color).toBe(CATEGORY.yellow)
  })

  it('an explicit hex is drawn as given', async () => {
    const editor = createCanvasAdapter(null)
    await create(editor, 'note', { text: 'hi', color: '#F5CA49' })
    expect(only('note')[0].props.color).toBe('#F5CA49')
    await style(editor, 'note', { color: '#7BB3D6' })
    expect(shapes().note.props.color).toBe('#7BB3D6')
  })

  it('a colour word on an edit of a sticky gives the soft hex', async () => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'note', { color: 'teal' })
    expect(shapes().note.props.color).toBe(CATEGORY.teal)
    expect(result.confirmed).not.toBe(false)
  })

  it('a mind-map node fill word (build_map, style) gives the soft hex', async () => {
    useCanvasStore.getState().addShape({ id: 'idea', type: 'mindnode', x: 0, y: 0, w: 168, h: 48, props: { content: 'Idea' } })
    const editor = createCanvasAdapter(null)
    await style(editor, 'idea', { fill: 'green' })
    expect(shapes().idea.props.fill.toUpperCase()).toBe(CATEGORY.green)
    await style(editor, 'idea', { fill: '#F5CA49' })
    expect(shapes().idea.props.fill.toUpperCase()).toBe('#F5CA49')
  })

  it('text keeps the bright set: a pastel letter does not read', async () => {
    const editor = createCanvasAdapter(null)
    await create(editor, 'text', { text: 't', color: 'red' })
    expect(only('text')[0].props.color).toBe('#E86B5F')
  })
})

describe('the emphasis role on any shape (A6-589)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    seed()
  })

  const create = (editor, type, config) => executeEmCanvasAction(editor, 'create', { type, config: { x: 0, y: 0, ...config } })
  const created = (type) => Object.values(shapes()).filter(s => s.type === type && !['note', 'prim', 'box', 'page', 'doc', 'img'].includes(s.id))

  it.each([
    ['prim', 'fill', 'fill'],
    ['note', 'fill', 'color'],
    ['box', 'fill', 'background'],
    ['prim', 'color', 'fill'],
  ])('a style edit on %s with %s: "emphasis" is a call-out (pale brick, brick edge) and is confirmed', async (id, word, prop) => {
    const editor = createCanvasAdapter(null)
    const result = await style(editor, id, { [word]: 'emphasis' })
    expect(shapes()[id].props[prop]).toBe(EMPHASIS_TINT)
    if (id !== 'note') expect(shapes()[id].props.stroke).toBe(EMPHASIS)
    expect(result.ignored).toBeUndefined()
    expect(result.error).toBeUndefined()
    expect(result.confirmed).not.toBe(false)
  })

  it('an update takes the role too', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeEmCanvasAction(editor, 'update', { id: 'prim', config: { fill: 'emphasis' } })
    expect(shapes().prim.props.fill).toBe(EMPHASIS_TINT)
    expect(shapes().prim.props.stroke).toBe(EMPHASIS)
    expect(result.confirmed).not.toBe(false)
    expect(result.ignored).toBeUndefined()
  })

  it('a new box, sticky and text take the role', async () => {
    const editor = createCanvasAdapter(null)
    await create(editor, 'primitive', { fill: 'emphasis', label: 'Go' })
    await create(editor, 'note', { text: 'Key', color: 'emphasis' })
    await create(editor, 'text', { text: 'Heading', color: 'emphasis' })
    expect(created('primitive')[0].props.fill).toBe(EMPHASIS_TINT)
    expect(created('note')[0].props.color).toBe(EMPHASIS_TINT)
    expect(created('text')[0].props.color).toBe(EMPHASIS)
  })

  it('an arrow colour edit takes the role', async () => {
    useCanvasStore.getState().addShape({ id: 'link', type: 'arrow', x: 0, y: 0, w: 100, h: 0, props: { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, color: '#2A2929' } })
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'link', { color: 'emphasis' })
    expect(shapes().link.props.color).toBe(EMPHASIS)
    expect(result.ignored).toBeUndefined()
  })

  it('text on an emphasis fill follows the fill and reads', async () => {
    useCanvasStore.getState().addShape({ id: 'btn', type: 'primitive', x: 0, y: 900, w: 160, h: 48, props: { geo: 'rectangle', fill: '#FFFFFF', label: 'Buy', labelColor: '#1A1917' } })
    const editor = createCanvasAdapter(null)
    const result = await style(editor, 'btn', { fill: 'emphasis' })
    const btn = shapes().btn
    expect(btn.props.fill).toBe(EMPHASIS_TINT)
    const label = btn.props.labelColor || primitiveLabelColor(btn.props.fill, false, btn.props.stroke)
    expect(contrastRatio(label, EMPHASIS_TINT)).toBeGreaterThanOrEqual(4.5)
    expect(result.confirmed).not.toBe(false)
  })

  it('white text on a dark box turns readable when the box becomes a call-out (A6-593)', async () => {
    useCanvasStore.getState().addShape({ id: 'btn', type: 'primitive', x: 0, y: 900, w: 160, h: 48, props: { geo: 'rectangle', fill: '#1A1917', label: 'Buy', labelColor: '#FFFFFF' } })
    const editor = createCanvasAdapter(null)
    await style(editor, 'btn', { fill: 'emphasis' })
    const btn = shapes().btn
    const label = btn.props.labelColor || primitiveLabelColor(btn.props.fill, false, btn.props.stroke)
    expect(contrastRatio(label, EMPHASIS_TINT)).toBeGreaterThanOrEqual(4.5)
  })
})
