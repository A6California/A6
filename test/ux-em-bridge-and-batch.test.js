import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/canvas-engine/computed/mermaidRenderer.js', () => ({
  renderMermaidToSvg: vi.fn(async (source) => {
    const label = source.includes('Retry') ? 'Updated with Retry' : 'Rendered flow'
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 260"><text>${label}</text></svg>`,
    }
  }),
}))

import { createClientBridge } from '../src/runtime/client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { __resetLessonLogForTests, listLessons, markEmEdit, startLessonWatch } from '../src/canvas-engine/ai/lessonLog.js'
import { getComputedStatus } from '../src/canvas-engine/computed/computedObject.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { batchAction } from '../src/services/canvas-actions/batchActions.js'
import { applyStandaloneUpdate } from '../src/services/canvas-actions/updateShapeConfig.js'
import { bridgeOnBoard, seedBoard } from './support/bridgeOnBoard.js'
import { applyBatchUpdate, applyStyleOperation, shapeUpdatesFromConfig } from './support/windowBatchBeforeEngine.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const store = () => useCanvasStore.getState()

function makeBridge(shapes, handler, opts = { actionTimeoutMs: 40, batchTimeoutMs: 40 }) {
  const requests = []
  const sse = {
    write(event) {
      if (event.type !== 'action_request') return
      requests.push(event)
      const out = handler(event)
      if (out === undefined) return
      queueMicrotask(() => resolvePendingAction(event.actionId, out.result ?? null, out.error ?? null))
    },
  }
  return {
    bridge: createClientBridge(sse, () => ({ shapes }), opts),
    requests,
  }
}

/** The bridge on a real board that holds these items, and Em's copy of them. */
function onBoard(shapes) {
  seedBoard(Object.values(shapes))
  return bridgeOnBoard()
}

beforeEach(() => {
  store().reset()
  history.clear()
  __resetLessonLogForTests()
})

afterEach(() => {
  __resetActionRegistryForTests()
  vi.restoreAllMocks()
})

/** What the window answers for a list: one line per step (the shape batchActions.js gives). */
function listAnswer(lines) {
  const landed = lines.filter((line) => line.success !== false)
  const ids = (key) => [...new Set(landed.flatMap((line) => line[key] || []))]
  const errors = lines.map((line) => line.error).filter(Boolean)
  return {
    action: 'batch',
    requested: lines.length,
    applied: landed.length,
    confirmedCount: landed.filter((line) => line.confirmed !== false).length,
    createdIds: ids('createdIds'),
    updatedIds: ids('updatedIds'),
    manipulatedIds: ids('manipulatedIds'),
    deletedIds: ids('deletedIds'),
    operationResults: lines,
    success: errors.length === 0,
    errors,
    warnings: [],
  }
}

const moveStep = (id, x, y) => ({ id: 'move', actionType: 'manipulate', params: { operation: 'move', targets: [id], params: { x, y } } })
const styleStep = (id, params) => ({ id: 'style', actionType: 'manipulate', params: { operation: 'style', targets: [id], params } })
const updateStep = (id, config) => ({ id: 'update', actionType: 'update', params: { id, config } })
const deleteStep = (ids) => ({ id: 'delete', actionType: 'manipulate', params: { operation: 'delete', targets: ids } })

describe('UX-155: Em\'s copy of the board follows only what the board confirmed (move with restyle, arrow change, delete)', () => {
  const yellowNote = () => ({
    n1: { id: 'n1', type: 'note', x: 10, y: 20, w: 200, h: 120, props: { color: '#F5CA49' } },
  })

  it('takes neither the move nor the restyle when the list times out', async () => {
    const shapes = yellowNote()
    const { bridge, requests } = makeBridge(shapes, () => undefined)
    const res = await bridge.applyCanvasBatch({ operations: [moveStep('n1', 200, 300), styleStep('n1', { color: '#E86B5F' })] })
    expect(res.confirmed).toBe(false)
    expect(res.errors).toEqual(['Canvas batch timed out before client confirmation.'])
    // One request for the whole list, and no look at the board afterwards.
    expect(requests.map((r) => r.actionType)).toEqual(['batch'])
    expect(shapes.n1).toMatchObject({ x: 10, y: 20 })
    expect(shapes.n1.props.color).toBe('#F5CA49')
  })

  it('takes nothing when the window fails on the whole list, or on its first step', async () => {
    const failedMove = listAnswer([
      { id: 'move', actionType: 'manipulate', action: 'move', success: false, error: 'read-only' },
      { id: 'style', actionType: 'manipulate', action: 'style', success: false, error: 'read-only' },
    ])
    for (const bad of [{ error: 'read-only' }, { result: failedMove }]) {
      const shapes = yellowNote()
      const { bridge, requests } = makeBridge(shapes, () => bad)
      const res = await bridge.applyCanvasBatch({ operations: [moveStep('n1', 200, 300), styleStep('n1', { color: '#E86B5F' })] })
      expect(res.confirmed).toBe(false)
      expect(res.errors).toContain('read-only')
      expect(requests.map((r) => r.actionType)).toEqual(['batch'])
      expect(shapes.n1).toMatchObject({ x: 10, y: 20 })
      expect(shapes.n1.props.color).toBe('#F5CA49')
    }
  })

  it('takes nothing when the window says the list failed and gives no line per step', async () => {
    for (const bare of [{ success: false }, { confirmed: false }, { success: false, operationResults: [] }]) {
      const shapes = {
        ...yellowNote(),
        f1: { id: 'f1', type: 'frame', x: 0, y: 400, w: 400, h: 300, props: {} },
      }
      const { bridge, requests } = makeBridge(shapes, () => ({ result: bare }))
      const res = await bridge.applyCanvasBatch({
        operations: [
          moveStep('n1', 200, 300),
          styleStep('n1', { color: '#E86B5F' }),
          deleteStep(['f1']),
          { id: 'make', actionType: 'create', params: { type: 'note', config: { id: 'new-note', content: 'New' } } },
        ],
      })
      expect(res.confirmed).toBe(false)
      // Nothing says which steps landed, so Em's copy is not touched and the board is not asked again.
      expect(requests.map((r) => r.actionType)).toEqual(['batch'])
      expect(shapes.n1).toMatchObject({ x: 10, y: 20 })
      expect(shapes.n1.props.color).toBe('#F5CA49')
      expect(Object.keys(shapes)).toEqual(['n1', 'f1'])
    }
  })

  it('takes only the confirmed move when the step after it fails', async () => {
    const { n1 } = yellowNote()
    const { bridge, copy } = onBoard({ n1: { ...n1, props: { ...n1.props, content: 'Idea' } } })
    // The board refuses an update that would empty the note, with everything else in that step.
    const res = await bridge.applyCanvasBatch({
      operations: [moveStep('n1', 200, 300), updateStep('n1', { content: '', w: 400, h: 300, color: '#E86B5F' })],
    })
    expect(res.confirmed).toBe(false)
    expect(res.errors).toEqual([res.operationResults[1].error])
    expect(res.operationResults.map((line) => line.success)).toEqual([true, false])
    expect(copy.shapes.n1).toMatchObject({ x: 200, y: 300, w: 200, h: 120 })
    expect(copy.shapes.n1.props).toMatchObject({ color: '#F5CA49', content: 'Idea' })
  })

  it('takes both the move and the restyle, and confirms, when both land', async () => {
    const { bridge, copy } = onBoard(yellowNote())
    const res = await bridge.applyCanvasBatch({ operations: [moveStep('n1', 200, 300), styleStep('n1', { color: '#E86B5F' })] })
    expect(res.confirmed).toBe(true)
    expect(copy.shapes.n1).toMatchObject({ x: 200, y: 300 })
    expect(copy.shapes.n1.props.color).toBe('#E86B5F')
  })

  it('takes an arrow change only when the board confirms it', async () => {
    const oldArrow = () => ({
      a1: { id: 'a1', type: 'arrow', x: 0, y: 0, w: 100, h: 1, props: { label: 'Old', routing: 'curved' } },
    })
    const change = { operations: [updateStep('a1', { label: 'Next', routing: 'elbow' })] }
    const cases = [
      { result: listAnswer([{ id: 'update', actionType: 'update', action: 'update', success: false, error: 'locked' }]) },
      { error: 'read-only' },
      undefined,
    ]
    for (const answer of cases) {
      const shapes = oldArrow()
      const { bridge } = makeBridge(shapes, () => answer)
      const res = await bridge.applyCanvasBatch(change)
      expect(res.confirmed).toBe(false)
      expect(shapes.a1.props).toMatchObject({ label: 'Old', routing: 'curved' })
    }

    const { bridge, copy } = onBoard(oldArrow())
    const res = await bridge.applyCanvasBatch(change)
    expect(res.confirmed).toBe(true)
    expect(copy.shapes.a1.props).toMatchObject({ label: 'Next', routing: 'elbow' })
  })

  it('deletes from Em\'s copy only when confirmed, and takes the full list of what the board deleted', async () => {
    const failures = [
      { result: listAnswer([{ id: 'delete', actionType: 'manipulate', action: 'delete', success: false, error: 'locked' }]) },
      { error: 'locked' },
      undefined,
    ]
    for (const answer of failures) {
      const shapes = {
        f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: {} },
        c1: { id: 'c1', type: 'note', parentId: 'f1', x: 10, y: 10, w: 100, h: 100, props: {} },
      }
      const { bridge } = makeBridge(shapes, () => answer)
      const res = await bridge.applyCanvasBatch({ operations: [deleteStep(['f1'])] })
      expect(res.confirmed).toBe(false)
      expect(res.deletedIds).toEqual([])
      expect(res.errors.length).toBeGreaterThan(0)
      expect(shapes.f1).toBeDefined()
      expect(shapes.c1).toBeDefined()
    }

    const { bridge, copy } = onBoard({
      f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: {} },
      c1: { id: 'c1', type: 'note', parentId: 'f1', x: 10, y: 10, w: 100, h: 100, props: {} },
      c2: { id: 'c2', type: 'note', parentId: 'f1', x: 120, y: 10, w: 100, h: 100, props: {} },
      keep: { id: 'keep', type: 'note', x: 500, y: 0, w: 100, h: 100, props: {} },
    })
    const res = await bridge.applyCanvasBatch({ operations: [deleteStep(['f1'])] })
    expect(res).toMatchObject({ confirmed: true, deletedIds: ['f1', 'c1', 'c2'] })
    expect(Object.keys(copy.shapes)).toEqual(['keep'])
  })
})

describe('UX-156: batchActions reports unconfirmed ops honestly', () => {
  it('does not inflate confirmedCount or top-level success when an op returns confirmed: false', async () => {
    store().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { background: '#ffffff' } })
    store().addShape({ id: 'img1', type: 'image', x: 500, y: 0, w: 200, h: 150, props: { src: 'data:image/png;base64,aa' } })
    const editor = createCanvasAdapter(null)
    const res = await batchAction(editor, {
      batch: {
        id: 'tx-partial',
        operations: [
          { id: 'op1', actionType: 'manipulate', params: { operation: 'style', targets: ['f1'], params: { fill: '#A8DAFF' } } },
          { id: 'op2', actionType: 'manipulate', params: { operation: 'style', targets: ['img1'], params: { fill: '#A8DAFF' } } },
        ],
      },
    })
    expect(res.requested).toBe(2)
    expect(res.applied).toBe(2)
    expect(res.confirmedCount).toBe(1)
    expect(res.success).toBe(false)
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]).toContain('Not applied')
    expect(res.undo.available).toBe(true)
  })
})

describe('UX-157: batchActions preserves generated IDs across Undo → Redo', () => {
  it('preserves generated IDs for plain and computed creates and restores renderedPatches on redo', async () => {
    const base = createCanvasAdapter(null)
    let counter = 0
    const generated = []
    const editor = {
      ...base,
      createShape(shape) {
        const nextShape = shape.id ? shape : { ...shape, id: `gen-${++counter}` }
        generated.push(nextShape.id)
        return base.createShape(nextShape)
      },
    }

    const resPlain = await batchAction(editor, {
      batch: {
        goal: 'Create note without explicit id',
        operations: [
          { id: 'op1', actionType: 'create', params: { type: 'note', config: { x: 0, y: 0, content: 'Draft' } } },
        ],
      },
    })
    const plainId = resPlain.createdIds[0]
    expect(plainId).toBeTruthy()
    history.undo()
    expect(store().shapes[plainId]).toBeUndefined()
    history.redo()
    expect(store().shapes[plainId]).toBeDefined()
    expect(store().shapes[plainId].props.content).toBe('Draft')
    history.undo()
    expect(store().shapes[plainId]).toBeUndefined()

    history.clear()
    let compCounter = 0
    let firstCompId = null
    const compEditor = {
      ...base,
      createShape(shape) {
        const nextShape = { ...shape, id: shape.id || `gen-diag-${++compCounter}` }
        if (!firstCompId) firstCompId = nextShape.id
        return base.createShape(nextShape)
      },
    }
    const resComp = await batchAction(compEditor, {
      batch: {
        goal: 'Create and render computed diagram without explicit id',
        operations: [
          {
            id: 'op-create',
            actionType: 'create',
            params: { type: 'computed', config: { x: 20, y: 20, source: 'flowchart LR\n  A --> B' } },
          },
          {
            id: 'op-render',
            actionType: 'manipulate',
            params: { operation: 'render', targets: [firstCompId || 'pending'] },
          },
        ],
      },
    })
    // Run a second check where the adapter reassigns IDs if config.id is missing.
    expect(resComp.createdIds).toHaveLength(1)
    const compId = resComp.createdIds[0]
    history.undo()
    expect(store().shapes[compId]).toBeUndefined()
    history.redo()
    expect(store().shapes[compId]).toBeDefined()
    expect(store().shapes[compId].id).toBe(compId)

    // Explicit check for renderedPatches matching the pinned ID when a custom editor generates IDs on first run.
    history.clear()
    store().reset()
    // The board engine makes the ids now, so an editor can no longer hand out
    // its own. The diagram is named here, and the render step draws that name.
    const renderedRes = await batchAction(base, {
      batch: {
        goal: 'Create computed and render pinned id',
        operations: [
          {
            id: 'op-c',
            actionType: 'create',
            params: { type: 'computed', config: { id: 'pin-1', x: 10, y: 10, source: 'flowchart TD\n  A --> B' } },
          },
          {
            id: 'op-r',
            actionType: 'manipulate',
            params: { operation: 'render', targets: ['pin-1'] },
          },
        ],
      },
    })
    expect(renderedRes.success).toBe(true)
    expect(renderedRes.createdIds).toEqual(['pin-1'])
    expect(store().shapes['pin-1'].props.lastGoodOutput).toContain('Rendered flow')
    history.undo()
    expect(store().shapes['pin-1']).toBeUndefined()
    history.redo()
    expect(store().shapes['pin-1']).toBeDefined()
    expect(store().shapes['pin-1'].props.lastGoodOutput).toContain('Rendered flow')
    expect(getComputedStatus(store().shapes['pin-1'].props)).toBe('ready')
  })

  it('preserves generated copy ID across Undo → Redo → Undo when copyOf omits config.id', async () => {
    store().addShape({ id: 'src-note', type: 'note', x: 0, y: 0, w: 200, h: 180, props: { content: 'Original' } })
    const editor = createCanvasAdapter(null)
    const res = await batchAction(editor, {
      batch: {
        goal: 'Duplicate note',
        operations: [
          { id: 'op1', actionType: 'create', params: { type: 'note', config: { copyOf: 'src-note', x: 400, y: 0 } } },
        ],
      },
    })
    expect(res.success).toBe(true)
    const copyId = res.createdIds[0]
    expect(copyId).toBeTruthy()
    history.undo()
    expect(store().shapes[copyId]).toBeUndefined()
    history.redo()
    expect(store().shapes[copyId]).toBeDefined()
    expect(store().shapes[copyId].props.content).toBe('Original')
    expect(Object.keys(store().shapes).sort()).toEqual([copyId, 'src-note'].sort())
    history.undo()
    expect(store().shapes[copyId]).toBeUndefined()
  })
})

describe('UX-158: Em\'s copy after a list with creates, copies, deletes, ignored words and several steps on one item', () => {
  it('holds only the create that landed when an earlier create fails', async () => {
    const { bridge, copy } = onBoard({})
    const res = await bridge.applyCanvasBatch({
      operations: [
        { id: 'op1', actionType: 'create', params: { type: 'note', config: { id: 'n1', copyOf: 'gone' } } },
        { id: 'op2', actionType: 'create', params: { type: 'note', config: { id: 'n2', content: 'Succeeded note' } } },
      ],
    })
    expect(res.operationResults.map((line) => line.success)).toEqual([false, true])
    expect(copy.shapes.n2).toBeDefined()
    expect(copy.shapes.n2.props.content).toBe('Succeeded note')
    expect(Object.keys(copy.shapes)).toEqual(['n2'])
  })

  it('holds copyOf shapes whole (image, card, arrow with copyEnds) without mutating the source', async () => {
    const { bridge, copy } = onBoard({
      img1: {
        id: 'img1', type: 'image', x: 10, y: 20, w: 320, h: 240, rotation: 0.2,
        props: { src: 'a6-asset://photo', alt: 'Sunset', fit: 'contain' },
        meta: { source: 'upload' },
      },
      card1: {
        id: 'card1', type: 'note', x: 400, y: 20, w: 280, h: 200,
        props: { variant: 'card', content: 'Plan', htmlContent: '<h3>Plan</h3><p>Go</p>' },
        meta: { label: 'card' },
      },
      arr1: {
        id: 'arr1', type: 'arrow', x: 330, y: 120, w: 70, h: 1,
        props: { startBinding: { shapeId: 'img1' }, endBinding: { shapeId: 'card1' }, label: 'links' },
      },
    })
    await bridge.applyCanvasBatch({
      operations: [
        { actionType: 'create', params: { type: 'image', config: { id: 'img-copy', copyOf: 'img1', x: 1500, y: 300 } } },
        { actionType: 'create', params: { type: 'note', config: { id: 'card-copy', copyOf: 'card1', x: 1900, y: 300 } } },
        { actionType: 'create', params: { type: 'arrow', config: { id: 'arr-copy', copyOf: 'arr1', x: 1830, y: 400, copyEnds: { img1: 'img-copy', card1: 'card-copy' } } } },
      ],
    })
    expect(copy.shapes['img-copy']).toMatchObject({ type: 'image', x: 1500, y: 300, w: 320, h: 240, rotation: 0.2 })
    expect(copy.shapes['img-copy'].props).toEqual({ src: 'a6-asset://photo', alt: 'Sunset', fit: 'contain' })
    // The board gives the copy the grid address of its own place, not the original's.
    expect(copy.shapes['img-copy'].meta).toEqual({ source: 'upload', gridAddress: store().shapes['img-copy'].meta.gridAddress })
    expect(copy.shapes['img-copy'].meta.gridAddress).not.toBe(copy.shapes.img1.meta.gridAddress)
    copy.shapes['img-copy'].props.alt = 'Changed'
    expect(copy.shapes.img1.props.alt).toBe('Sunset')
    expect(copy.shapes['card-copy'].props).toMatchObject({ variant: 'card', htmlContent: '<h3>Plan</h3><p>Go</p>' })
    expect(copy.shapes['arr-copy'].props.startBinding).toEqual({ shapeId: 'img-copy' })
    expect(copy.shapes['arr-copy'].props.endBinding).toEqual({ shapeId: 'card-copy' })
  })

  it('loses what was inside a deleted frame, but not an item made again under its id in the same list', async () => {
    const { bridge, copy } = onBoard({
      f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: {} },
      c1: { id: 'c1', type: 'note', parentId: 'f1', x: 10, y: 10, w: 100, h: 100, props: {} },
      c2: { id: 'c2', type: 'note', parentId: 'f1', x: 120, y: 10, w: 100, h: 100, props: {} },
      other: { id: 'other', type: 'note', x: 500, y: 0, w: 100, h: 100, props: {} },
    })
    const res = await bridge.applyCanvasBatch({
      operations: [deleteStep(['f1']), { id: 'again', actionType: 'create', params: { type: 'note', config: { id: 'c2', content: 'Again' } } }],
    })
    expect(res.deletedIds).toEqual(['f1', 'c1', 'c2'])
    expect(Object.keys(copy.shapes).sort()).toEqual(['c2', 'other'])
    expect(copy.shapes.c2.props.content).toBe('Again')
  })

  it('leaves out ignored words per target and a refused colour, and holds every landed step on the same item', async () => {
    const { bridge, copy } = onBoard({
      n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { color: '#F5CA49', fontSize: 16 } },
      f1: { id: 'f1', type: 'frame', x: 300, y: 0, w: 300, h: 200, props: { background: '#ffffff' } },
    })
    await bridge.applyCanvasBatch({
      operations: [
        { actionType: 'manipulate', params: { operation: 'style', targets: ['n1', 'f1'], params: { fill: '#A8DAFF', fontSize: 24 } } },
        styleStep('n1', { textAlign: 'center' }),
        styleStep('f1', { background: 'not-a-colour' }),
      ],
    })
    // The board keeps a fill as a note's color and a frame's background.
    expect(copy.shapes.n1.props).toEqual({ color: '#A8DAFF', fontSize: 24, textAlign: 'center' })
    expect(copy.shapes.f1.props).toEqual({ background: '#A8DAFF' })
  })
})

describe('UX-159: applyCanvasBatch requires all opResults confirmed, and Em\'s copy holds a mixed list as the board does', () => {
  it('returns confirmed: false when any operationResult has confirmed: false', async () => {
    const shapes = {}
    const { bridge } = makeBridge(shapes, () => ({
      result: {
        success: true,
        applied: 2,
        createdIds: ['n1'],
        updatedIds: [],
        manipulatedIds: [],
        deletedIds: [],
        operationResults: [
          { success: true, confirmed: true, createdIds: ['n1'] },
          { success: true, confirmed: false, error: 'ignored word' },
        ],
      },
    }))
    const res = await bridge.applyCanvasBatch({
      operations: [
        { id: 'op1', actionType: 'create', params: { type: 'note', config: { content: 'A' } } },
        { id: 'op2', actionType: 'update', params: { id: 'n1', config: { shadow: false } } },
      ],
    })
    expect(res.confirmed).toBe(false)
  })

  it('holds a list with a failed create, a create, a frame delete, a refused word and a restyle', async () => {
    const { bridge, copy } = onBoard({
      f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { background: '#ffffff' } },
      c1: { id: 'c1', type: 'note', parentId: 'f1', x: 10, y: 10, w: 100, h: 100, props: {} },
      n1: { id: 'n1', type: 'note', x: 400, y: 0, w: 200, h: 180, props: { color: '#F5CA49' } },
    })
    await bridge.applyCanvasBatch({
      operations: [
        { id: 'op1', actionType: 'create', params: { type: 'note', config: { id: 'bad', copyOf: 'gone' } } },
        { id: 'op2', actionType: 'create', params: { type: 'note', config: { id: 'n2', content: 'Good' } } },
        { id: 'op3', actionType: 'manipulate', params: { operation: 'delete', targets: ['f1'] } },
        { id: 'op4', actionType: 'manipulate', params: { operation: 'style', targets: ['n1'], params: { fontWeight: 700 } } },
        { id: 'op5', actionType: 'manipulate', params: { operation: 'style', targets: ['n1'], params: { textAlign: 'center' } } },
      ],
    })
    expect(copy.shapes.bad).toBeUndefined()
    expect(copy.shapes.n2?.props.content).toBe('Good')
    expect(copy.shapes.f1).toBeUndefined()
    expect(copy.shapes.c1).toBeUndefined()
    expect(copy.shapes.n1.props.fontWeight).toBeUndefined()
    expect(copy.shapes.n1.props.textAlign).toBe('center')
  })
})

describe('UX-161: parentId null, meta merging, and withEmWrite on standalone/connector updates', () => {
  it('clears parentId to null on batch and standalone updates', () => {
    store().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: {} })
    store().addShape({ id: 'c1', type: 'note', parentId: 'f1', x: 20, y: 20, w: 120, h: 120, props: { content: 'Child' } })
    const editor = createCanvasAdapter(null)

    expect(shapeUpdatesFromConfig('note', { parentId: null }, store().shapes.c1).parentId).toBeNull()
    applyBatchUpdate(editor, { id: 'c1', config: { parentId: null } })
    expect(store().shapes.c1.parentId).toBeNull()

    store().updateShape('c1', { parentId: 'f1' })
    applyStandaloneUpdate(editor, { id: 'c1', config: { parentId: null } })
    expect(store().shapes.c1.parentId).toBeNull()
  })

  it('merges existing meta, computed meta, contentFit, and config.meta without clobbering', () => {
    const computedShape = {
      id: 'diag1',
      type: 'computed',
      props: { renderer: 'mermaid', source: 'flowchart LR\n  A --> B', sourceRevision: 1 },
      meta: { owner: 'user', computed: { createdBy: 'user', version: 2 } },
    }
    const compUpdates = shapeUpdatesFromConfig('computed', {
      source: 'flowchart LR\n  A --> C',
      meta: { tag: 'updated', computed: { note: 'custom' } },
    }, computedShape)
    expect(compUpdates.meta.owner).toBe('user')
    expect(compUpdates.meta.tag).toBe('updated')
    expect(compUpdates.meta.computed.note).toBe('custom')
    expect(compUpdates.meta.computed.lastSourceEditedAt).toBeTruthy()

    const noteShape = {
      id: 'n1',
      type: 'note',
      x: 0, y: 0, w: 150, h: 150,
      props: { variant: 'sticky', content: 'Hi' },
      meta: { existingKey: 'keep' },
    }
    const noteUpdates = shapeUpdatesFromConfig('note', {
      content: 'A much longer note body that definitely triggers note content fitting on rewrite.',
      meta: { tag: 'fit-test' },
    }, noteShape)
    expect(noteUpdates.meta.existingKey).toBe('keep')
    expect(noteUpdates.meta.tag).toBe('fit-test')
    expect(noteUpdates.meta.contentFit).toBeTruthy()
  })

  it('wraps applyStandaloneUpdate and manipulateConnector through withEmWrite so lesson log ignores them', async () => {
    store().addShape({ id: 'box', type: 'frame', x: 0, y: 0, w: 200, h: 100, props: { label: 'Box', background: '#ffffff' } })
    store().addShape({ id: 'arr', type: 'arrow', x: 0, y: 0, w: 100, h: 1, props: { color: '#2A2929', dash: 'solid' } })
    const stop = startLessonWatch(useCanvasStore, { clock: () => 1_000_000 })
    try {
      markEmEdit('box', ['background'], 1_000_000)
      markEmEdit('arr', ['color'], 1_000_000)
      const editor = createCanvasAdapter(null)
      await executeEmCanvasAction(editor, 'update', { id: 'box', config: { background: '#A8DAFF' } })
      await executeEmCanvasAction(editor, 'manipulate', { operation: 'connector', targets: ['arr'], params: { color: '#E86B5F' } })
      expect(listLessons()).toEqual([])
    } finally {
      stop()
    }
  })
})

describe('UX-162: styleOperation normalizes aliases before look filter, color word order, labelFontSize receipt, and document text', () => {
  it('normalizes size before look filtering so frames refuse it and primitives map it to labelFontSize with receipt evidence', () => {
    store().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { background: '#ffffff' } })
    store().addShape({ id: 'p1', type: 'primitive', x: 350, y: 0, w: 160, h: 100, props: { geo: 'rectangle', label: 'Node' } })
    const editor = createCanvasAdapter(null)

    const frameRes = applyStyleOperation(editor, ['f1'], { size: 24 })
    expect(frameRes.confirmed).toBe(false)
    expect(frameRes.ignored).toEqual([expect.objectContaining({ id: 'f1', word: 'fontSize', state: 'not_supported' })])
    expect(store().shapes.f1.props.fontSize).toBeUndefined()

    const primRes = applyStyleOperation(editor, ['p1'], { size: 24 })
    expect(primRes.success).toBe(true)
    expect(primRes.confirmed).not.toBe(false)
    expect(store().shapes.p1.props.labelFontSize).toBe(24)
    expect(primRes.looks).toEqual([expect.objectContaining({ id: 'p1', word: 'fontSize', prop: 'labelFontSize', state: 'applied' })])
    expect(primRes.evidence[0].styles.labelFontSize).toBe(24)

    const explicitRes = applyStyleOperation(editor, ['p1'], { labelFontSize: 28 })
    expect(explicitRes.evidence[0].styles.labelFontSize).toBe(28)
  })

  it('reports the highest-priority color word per target prop when color resolution fails', () => {
    store().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { background: '#ffffff' } })
    store().addShape({ id: 'n1', type: 'note', x: 350, y: 0, w: 200, h: 180, props: { color: '#F5CA49', content: 'Hi' } })
    const editor = createCanvasAdapter(null)

    const frameRes = applyStyleOperation(editor, ['f1'], { fill: '#A8DAFF', background: 'not-a-color' })
    expect(frameRes.ignored[0].word).toBe('background')
    expect(frameRes.ignored[0].reason).toContain('not-a-color')

    const noteRes = applyStyleOperation(editor, ['n1'], { fill: '#A8DAFF', color: 'not-a-color' })
    expect(noteRes.ignored[0].word).toBe('color')
    expect(noteRes.ignored[0].reason).toContain('not-a-color')
  })

  it('does not write a stray text prop on documents during search/replace', () => {
    store().addShape({
      id: 'doc1',
      type: 'document',
      x: 0, y: 0, w: 400, h: 300,
      props: { title: 'Spec', content: '<p>Price: $10</p>', htmlContent: '<p>Price: $10</p>' },
    })
    const base = createCanvasAdapter(null)
    const patches = []
    const editor = {
      ...base,
      updateShape(id, patch) {
        patches.push({ id, patch })
        return base.updateShape(id, patch)
      },
    }
    const res = applyStyleOperation(editor, ['doc1'], { search: '$10', replace: '$20' })
    expect(res.success).toBe(true)
    expect(patches.some((entry) => entry.patch?.props && Object.prototype.hasOwnProperty.call(entry.patch.props, 'text'))).toBe(false)
    expect(store().shapes.doc1.props.content).toContain('$20')
    expect(store().shapes.doc1.props.htmlContent).toBe('')
    expect(store().shapes.doc1.props.text).toBeUndefined()
  })
})
