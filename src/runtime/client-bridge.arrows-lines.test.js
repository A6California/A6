import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClientBridge } from './client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from './action-registry.js'
import { createCanvasAdapter } from '../canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { history } from '../canvas-engine/core/history.js'
import { executeLocalAction } from '../services/museLocalClient.js'
import OLD from './client-bridge.arrows-lines.fixture.json' with { type: 'json' }

// Arrows and lines go through the board's ordinary create, the step every
// tool sends in a list, not the old create_arrow / create_line actions.

function onBoard() {
  const editor = createCanvasAdapter(null)
  const sent = []
  const sse = {
    write({ actionId, actionType, type, params }) {
      const kind = actionType || type
      sent.push(kind)
      Promise.resolve()
        .then(() => executeLocalAction(editor, kind, params || {}))
        .then(result => resolvePendingAction(actionId, result))
        .catch(error => resolvePendingAction(actionId, { success: false, error: error.message }))
    },
  }
  // Em's copy of the board, apart from the board itself, as in a real turn.
  const mirror = { shapes: structuredClone(useCanvasStore.getState().shapes) }
  const bridge = createClientBridge(sse, () => mirror, { actionTimeoutMs: 2000, batchTimeoutMs: 2000 })
  /** One create as a one-step list; answers with the id the board gave it. */
  const create = async (type, config) => {
    const result = await bridge.applyCanvasBatch({
      goal: 'Em create shape',
      operations: [{ id: 'create-item', actionType: 'create', params: { type, config } }],
    })
    return { result, id: result.createdIds?.[0] }
  }
  return { create, sent, mirror, shapes: () => useCanvasStore.getState().shapes }
}

describe('arrows and lines use the board\'s ordinary create', () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })
  afterEach(() => __resetActionRegistryForTests())

  // The reference is what the old actions made on the same board, recorded before step 4
  // removed them (the fixture file): the create step must land the same item.
  const withoutId = ({ id: _id, zIndex: _z, ...shape }) => shape
  const look = { color: 'black', label: '', bend: 0, dash: 'solid', arrowheadStart: 'none', arrowheadEnd: 'arrow', routing: 'curved', elbowAxis: 'auto' }

  it('a joined arrow lands as the old create_arrow did, bound to both items, and one undo takes it back', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'a', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'A' } })
    store.addShape({ id: 'b', type: 'note', x: 400, y: 0, w: 200, h: 200, props: { content: 'B' } })
    const { create, sent, mirror, shapes } = onBoard()
    // From the middle of A (100, 100) to the middle of B (500, 100), joined at both ends.
    const made = await create('arrow', {
      x: 100, y: 100, startX: 0, startY: 0, endX: 400, endY: 0,
      startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' },
      ...look, label: 'then', routing: 'elbow', strokeWidth: 4,
    })
    expect(made.result.confirmed).toBe(true)
    expect(sent).toEqual(['batch'])
    const arrow = structuredClone(shapes()[made.id])
    expect(arrow.props).toMatchObject({ startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' }, label: 'then', routing: 'elbow', strokeWidth: 4 })
    // Em's copy of the board knows the arrow and what it joins.
    expect(mirror.shapes[made.id]).toMatchObject({ type: 'arrow', props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' }, label: 'then' } })
    history.undo()
    expect(useCanvasStore.getState().shapes[made.id]).toBeUndefined()

    expect(withoutId(arrow)).toEqual(OLD.boundArrow)
  })

  it('a loose arrow lands as the old create_arrow did, and an end at 0 stays at 0', async () => {
    const { create, sent, shapes } = onBoard()
    const made = await create('arrow', { x: 300, y: 50, startX: 0, startY: 0, endX: 200, endY: 0, ...look })
    expect(made.result.confirmed).toBe(true)
    expect(sent).toEqual(['batch'])
    const arrow = shapes()[made.id]
    expect(arrow.props.startBinding ?? null).toBeNull()
    expect(withoutId(arrow)).toEqual(OLD.looseArrow)
    // An end at 0 is kept, not turned into the 200 default.
    expect(arrow.props.endY).toBe(0)
  })

  it('a line lands as the old create_line did, and one undo takes it back', async () => {
    const { create, sent, shapes } = onBoard()
    const points = [{ x: 500, y: 40 }, { x: 100, y: 240 }]
    const made = await create('line', { x: 500, y: 40, points, color: 'red', spline: 'line', dash: 'dashed' })
    expect(made.result.confirmed).toBe(true)
    expect(sent).toEqual(['batch'])
    const line = structuredClone(shapes()[made.id])
    history.undo()
    expect(useCanvasStore.getState().shapes[made.id]).toBeUndefined()
    expect(withoutId(line)).toEqual(OLD.line)
  })

  it('a line with one point is refused and nothing lands', async () => {
    const editor = createCanvasAdapter(null)
    const result = await executeLocalAction(editor, 'create', { type: 'line', config: { x: 0, y: 0, points: [{ x: 0, y: 0 }] } })
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/at least 2 points/)
    expect(Object.values(useCanvasStore.getState().shapes).some(s => s.type === 'line')).toBe(false)
  })
})
