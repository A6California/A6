import { afterEach, describe, expect, it } from 'vitest'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { bridgeOnBoard, seedBoard } from './support/bridgeOnBoard.js'

afterEach(() => __resetActionRegistryForTests())

/** A board that answers each action_request with `answer(event)`, or never (null). */
function bridgeWith(answer) {
  const state = { shapes: {} }
  const sse = {
    write(event) {
      if (event.type !== 'action_request') return
      const reply = answer(event)
      if (reply) queueMicrotask(() => resolvePendingAction(event.actionId, reply.result ?? null, reply.error ?? null))
    },
  }
  return { bridge: createClientBridge(sse, () => state, { actionTimeoutMs: 50, batchTimeoutMs: 50 }), state }
}

/** One create, sent the way every tool sends it now: a list with one step. */
const createOne = (bridge, type, config) => bridge.applyCanvasBatch({
  goal: 'Em create shape',
  operations: [{ id: 'create-item', actionType: 'create', params: { type, config } }],
})

/** What the window answers for a one-step list (the shape src/services/canvas-actions/batchActions.js gives). */
const windowAnswer = (line) => {
  const ok = line.success !== false
  return {
    action: 'batch',
    requested: 1,
    applied: ok ? 1 : 0,
    createdIds: line.createdIds || [],
    updatedIds: [],
    manipulatedIds: [],
    deletedIds: [],
    operationResults: [{ id: 'create-item', actionType: 'create', action: 'create', ...line }],
    success: ok,
    errors: line.error ? [line.error] : [],
  }
}

describe('local client bridge: creates the board did not confirm', () => {
  it('a timeout carries a reason and stays out of the turn scene', async () => {
    const { bridge, state } = bridgeWith(() => null)
    const result = await createOne(bridge, 'note', { x: 0, y: 0, content: 'Timeline' })
    expect(result).toMatchObject({ confirmed: false, applied: 0, errors: ['Canvas batch timed out before client confirmation.'] })
    // observe_canvas reads this state; a phantom here would "confirm" it.
    expect(Object.keys(state.shapes)).toEqual([])
  })

  it.each([
    ['note', { x: 0, y: 0, content: 'Risks' }],
    ['document', { x: 0, y: 0, w: 400, h: 300, content: 'draft' }],
    ['image', { x: 0, y: 0, w: 400, h: 300, src: 'a6-asset://hash' }],
  ])('a %s the board did not make, with no reason given, is not a confirmation', async (type, config) => {
    const { bridge, state } = bridgeWith(() => ({ result: windowAnswer({ success: false, createdIds: [] }) }))
    const result = await createOne(bridge, type, config)
    expect(result.confirmed).toBe(false)
    expect(result.operationResults[0].success).toBe(false)
    expect(result.createdIds).toEqual([])
    expect(Object.keys(state.shapes)).toEqual([])
  })

  it('a confirmed create keeps the board id and joins the scene', async () => {
    seedBoard()
    const { bridge, copy } = bridgeOnBoard()
    const result = await createOne(bridge, 'note', { x: 0, y: 0, content: 'Budget' })
    const [id] = Object.keys(useCanvasStore.getState().shapes)
    expect(id).toBeTruthy()
    expect(result).toMatchObject({ confirmed: true, createdIds: [id] })
    expect(Object.keys(copy.shapes)).toEqual([id])
    expect(copy.shapes[id]).toMatchObject({ id, type: 'note', props: { content: 'Budget' } })
  })

  it('an arrow the board refused is not mirrored', async () => {
    const { bridge, state } = bridgeWith(() => ({ error: 'Canvas is read-only' }))
    state.shapes.a = { id: 'a', type: 'note', x: 0, y: 0, w: 100, h: 100, props: {} }
    state.shapes.b = { id: 'b', type: 'note', x: 300, y: 0, w: 100, h: 100, props: {} }
    const result = await createOne(bridge, 'arrow', { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } })
    expect(result).toMatchObject({ confirmed: false, applied: 0, errors: ['Canvas is read-only'] })
    expect(Object.keys(state.shapes)).toEqual(['a', 'b'])
  })
})
