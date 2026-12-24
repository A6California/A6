import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'
import { streamEm } from '../src/services/museLocalClient.js'
import { pasteShapeCopies } from '../src/canvas-engine/utils/pasteShapeCopies.js'
import { commitTextEditHistory } from '../src/canvas-engine/utils/commitTextEditHistory.js'

/**
 * Undo on the real board store: one Em turn is one step, an Em delete comes
 * back exactly as it was, and a duplicate is its own step.
 */

const store = () => useCanvasStore.getState()

/** What a person sees: every shape's place, size and props (no derived meta). */
function board() {
  return Object.fromEntries(Object.values(store().shapes).map((s) => [s.id, { x: s.x, y: s.y, w: s.w, h: s.h, parentId: s.parentId, props: s.props }]))
}

function note(id, content, x, y) {
  store().addShape({ id, type: 'note', x, y, w: 200, h: 120, props: { content, color: 'yellow', variant: 'card' } })
}

/** An Em reply that asks the window to run these actions, one by one. */
function turnStream(actions) {
  const lines = actions.map((action, i) => `data: ${JSON.stringify({ type: 'action_request', actionId: `a${i}`, ...action })}\n`)
  lines.push('data: {"type":"content","content":"Done."}\n', 'data: [DONE]\n')
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
}

function mockEmTurn(actions) {
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).includes('/api/muse/v2')) return new Response(turnStream(actions), { status: 200 })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }))
}

beforeEach(() => {
  store().reset()
  history.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('one Em turn is one undo step', () => {
  it('takes back every change of a turn with one undo, and puts them back with one redo', async () => {
    note('milk', 'Buy milk', 100, 100)
    note('eggs', 'Buy eggs', 140, 260)
    const before = board()

    const editor = createCanvasAdapter(null)
    mockEmTurn([
      { actionType: 'update', params: { id: 'milk', config: { w: 120, h: 80 } } },
      { actionType: 'manipulate', params: { operation: 'move', targets: ['eggs'], params: { x: 100, y: 260 } } },
      { actionType: 'create', params: { type: 'note', config: { id: 'bread', x: 100, y: 420, text: 'Buy bread' } } },
      { actionType: 'batch', params: { batch: { goal: 'Line up', operations: [{ id: 'op1', actionType: 'manipulate', params: { operation: 'move', targets: ['milk'], params: { x: 90, y: 100 } } }] } } },
    ])
    await streamEm({ message: 'make Buy milk smaller and line everything up', surfaceId: 'home', editor })
    const after = board()
    expect(after.bread).toBeDefined()
    expect(after.milk.w).toBe(120)
    expect(after.eggs.x).toBe(100)

    history.undo()
    expect(board()).toEqual(before)
    expect(history.canUndo()).toBe(false)

    history.redo()
    expect(board()).toEqual(after)
    expect(history.canRedo()).toBe(false)
  })

  it('keeps the person\'s own earlier edit as its own step', async () => {
    note('milk', 'Buy milk', 100, 100)
    history.execute({ label: 'mine', apply: () => store().updateShape('milk', { x: 300 }), revert: () => store().updateShape('milk', { x: 100 }) })
    const editor = createCanvasAdapter(null)
    mockEmTurn([
      { actionType: 'create', params: { type: 'note', config: { id: 'a', x: 0, y: 400, text: 'A' } } },
      { actionType: 'create', params: { type: 'note', config: { id: 'b', x: 240, y: 400, text: 'B' } } },
    ])
    await streamEm({ message: 'add two notes', surfaceId: 'home', editor })

    history.undo()
    expect(store().shapes.a).toBeUndefined()
    expect(store().shapes.b).toBeUndefined()
    expect(store().shapes.milk.x).toBe(300)
    history.undo()
    expect(store().shapes.milk.x).toBe(100)
  })
})

describe('undo of an Em delete brings the shape back exactly', () => {
  const crop = { imageFillScale: 1.8, imagePanX: -42, imagePanY: 17, fit: 'cover' }

  function croppedImage() {
    store().addShape({
      id: 'sun',
      type: 'image',
      x: 80,
      y: 80,
      w: 180,
      h: 165,
      props: { src: '/a6-asset/0123456789abcdef.png', alt: 'SUN', ...crop },
      meta: { visualSummary: 'A yellow sun with the word SUN' },
    })
  }

  it('keeps the crop after manipulate delete + undo', async () => {
    croppedImage()
    const before = structuredClone(store().shapes.sun)
    await executeEmCanvasAction(createCanvasAdapter(null), 'manipulate', { operation: 'delete', targets: ['sun'] })
    expect(store().shapes.sun).toBeUndefined()
    history.undo()
    expect(store().shapes.sun).toEqual(before)
  })

  it('keeps the crop after a batch delete + undo', async () => {
    croppedImage()
    const before = structuredClone(store().shapes.sun)
    await executeEmCanvasAction(createCanvasAdapter(null), 'batch', {
      batch: { goal: 'Delete the sun', operations: [{ id: 'd', actionType: 'manipulate', params: { operation: 'delete', targets: ['sun'] } }] },
    })
    expect(store().shapes.sun).toBeUndefined()
    history.undo()
    expect(store().shapes.sun).toEqual(before)
  })

  it('puts an Em update back exactly, props it did not touch included', async () => {
    croppedImage()
    const before = structuredClone(store().shapes.sun)
    await executeEmCanvasAction(createCanvasAdapter(null), 'update', { id: 'sun', config: { w: 260, h: 240 } })
    expect(store().shapes.sun.w).toBe(260)
    history.undo()
    expect(store().shapes.sun).toEqual(before)
  })
})

describe('duplicate is its own undo step', () => {
  it('undo after duplicating removes the copies and keeps the text edit made before', () => {
    note('tree', '', 100, 100)
    store().updateShape('tree', { props: { content: 'Tree' } })
    commitTextEditHistory({ store: useCanvasStore, shapeId: 'tree', before: { content: '' }, after: { content: 'Tree' } })
    store().addShape({ id: 's1', type: 'draw', x: 400, y: 100, w: 50, h: 50, props: {} })
    store().addShape({ id: 's2', type: 'draw', x: 460, y: 100, w: 50, h: 50, props: {} })

    const { newIds } = pasteShapeCopies(useCanvasStore, [store().shapes.s1, store().shapes.s2], { dx: 24, dy: 24, label: 'Duplicate' })
    expect(newIds).toHaveLength(2)

    history.undo()
    for (const id of newIds) expect(store().shapes[id]).toBeUndefined()
    expect(store().shapes.tree.props.content).toBe('Tree')

    history.redo()
    for (const id of newIds) expect(store().shapes[id]).toBeDefined()
  })

  it('a copied frame keeps its child', () => {
    store().addShape({ id: 'f', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { name: 'F' } })
    store().addShape({ id: 'c', type: 'note', parentId: 'f', x: 20, y: 20, w: 100, h: 100, props: { content: 'kid' } })
    const { oldToNew } = pasteShapeCopies(useCanvasStore, [store().shapes.f, store().shapes.c], { dx: 24, dy: 24 })
    expect(store().shapes[oldToNew.get('c')].parentId).toBe(oldToNew.get('f'))
  })
})

describe('redo of a paste', () => {
  it('brings the copies back under the same ids, frame parent included', () => {
    store().addShape({ id: 'f', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { name: 'F' } })
    store().addShape({ id: 'c', type: 'note', parentId: 'f', x: 20, y: 20, w: 100, h: 100, props: { content: 'kid' } })
    const { oldToNew } = pasteShapeCopies(useCanvasStore, [store().shapes.f, store().shapes.c], { dx: 24, dy: 24 })
    history.undo()
    history.redo()
    expect(store().shapes[oldToNew.get('f')]).toBeDefined()
    expect(store().shapes[oldToNew.get('c')].parentId).toBe(oldToNew.get('f'))
  })
})
