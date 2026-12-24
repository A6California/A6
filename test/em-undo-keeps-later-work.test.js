/**
 * Undoing one of Em's changes takes back only what Em changed.
 *
 * Some things land on an item with no undo step of their own: writing in the
 * notes pane, an arrow's label, a picture's final address and description.
 * When they happen after Em's change, undoing that change must leave them be.
 * Before this was held, undo put the whole item back as it was, and the
 * writing was gone for good.
 *
 * Both of Em's ways in are held: a list of steps, and one step on its own.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { batchAction } from '../src/services/canvas-actions/batchActions.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const store = () => useCanvasStore.getState()
const shape = (id) => store().shapes[id]
const editor = () => createCanvasAdapter(null)

const move = (targets, dx) => ({ operation: 'move', targets, params: { dx, dy: 0 } })
const asList = async (...steps) => {
  const receipt = await batchAction(editor(), { batch: { id: 'tx', operations: steps.map((params, i) => ({ id: `s${i}`, actionType: params.operation ? 'manipulate' : 'create', params })) } })
  expect(receipt.errors).toEqual([])
  return receipt
}
const asOneStep = (params) => executeEmCanvasAction(editor(), 'manipulate', params)

/** What the notes pane, the label editor and the picture upload do: a plain write, no undo step. */
const write = (id, props, more = {}) => store().updateShape(id, { props: { ...shape(id).props, ...props }, ...more })

function board() {
  store().addShape({ id: 'doc', type: 'document', x: 0, y: 0, w: 300, h: 400, props: { content: '<p>before</p>' } })
  store().addShape({ id: 'pic', type: 'image', x: 500, y: 0, w: 200, h: 200, props: { src: 'blob:temporary' } })
  store().addShape({ id: 'note', type: 'note', x: 0, y: 600, w: 100, h: 100, props: { content: 'a' } })
  store().addShape({ id: 'link', type: 'arrow', x: 0, y: 0, w: 10, h: 10, props: { startBinding: { shapeId: 'doc' }, endBinding: { shapeId: 'note' } } })
  history.clear()
}

function laterWork() {
  write('doc', { content: '<p>an hour of writing</p>' })
  write('pic', { src: '/assets/final.png' }, { meta: { ...shape('pic').meta, visualSummary: 'a red kite' } })
  write('link', { label: 'leads to' })
}

function expectLaterWorkKept() {
  expect(shape('doc').props.content).toBe('<p>an hour of writing</p>')
  expect(shape('pic').props.src).toBe('/assets/final.png')
  expect(shape('pic').meta.visualSummary).toBe('a red kite')
  expect(shape('link').props.label).toBe('leads to')
}

beforeEach(() => {
  store().reset()
  history.clear()
})

describe.each([
  ['a list of steps', (targets, dx) => asList(move(targets, dx))],
  ['one step on its own', (targets, dx) => asOneStep(move(targets, dx))],
])('Em moves items by %s, then the person works on them', (_, emMoves) => {
  it('undo moves them back and keeps the work; redo moves them on and keeps it', async () => {
    board()
    await emMoves(['doc', 'pic'], 100)
    expect([shape('doc').x, shape('pic').x]).toEqual([100, 600])
    expect(history.stack).toHaveLength(1)
    laterWork()

    history.undo()
    expect([shape('doc').x, shape('pic').x]).toEqual([0, 500])
    expectLaterWorkKept()

    history.redo()
    expect([shape('doc').x, shape('pic').x]).toEqual([100, 600])
    expectLaterWorkKept()
  })

  it('with no work in between, undo and redo are exact', async () => {
    board()
    const before = structuredClone(store().shapes)
    await emMoves(['doc', 'pic'], 100)
    const after = structuredClone(store().shapes)
    history.undo()
    expect(store().shapes).toEqual(before)
    history.redo()
    expect(store().shapes).toEqual(after)
  })

  it('undo does not bring back an item whose page was deleted in between', async () => {
    board()
    const second = store().addPage('Second')
    store().addShape({ id: 'far', type: 'note', pageId: second, x: 0, y: 0, w: 100, h: 100, props: { content: '' } })
    store().setCurrentPage(second)
    history.clear()
    await emMoves(['far'], 50)
    expect(shape('far').x).toBe(50)
    store().deletePage(second)
    history.undo()
    expect(shape('far')).toBeUndefined()
  })
})

describe('Em makes or removes an item, then the person works on the board', () => {
  it('a document Em made, written in, then undone and redone, comes back with the writing', async () => {
    board()
    const { createdIds } = await asList({ config: { type: 'document', x: 900, y: 0, title: 'Plan' } })
    const [made] = createdIds
    expect(shape(made)).toBeTruthy()
    write(made, { content: '<p>an hour of writing</p>' })

    history.undo()
    expect(shape(made)).toBeUndefined()
    history.redo()
    expect(shape(made).props.content).toBe('<p>an hour of writing</p>')
    history.undo()
    expect(shape(made)).toBeUndefined()
  })

  it('a note Em deleted comes back on undo as it was, and goes again on redo', async () => {
    board()
    const before = structuredClone(shape('note'))
    await asList({ operation: 'delete', targets: ['note'] })
    expect(shape('note')).toBeUndefined()
    laterWork()
    history.undo()
    expect(shape('note')).toEqual(before)
    expectLaterWorkKept()
    history.redo()
    expect(shape('note')).toBeUndefined()
    expectLaterWorkKept()
  })
})
