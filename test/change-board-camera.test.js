// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { resolvePendingAction } from '../src/runtime/action-registry.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'
import { history } from '../src/canvas-engine/core/history.js'
import { handler as changeBoard } from '../server/agent-v2/tools/changeBoard.js'
import { describeEditCall, settleEdit } from '../server/agent-v2/memory/editsLanded.js'

/**
 * change_board's camera moves, through the real bridge and board executor.
 * Espen, Nov 15 2026: "can you zoom to it?" read "2 edits didn't land", and
 * new work should come into view as it lands.
 */
function onRealBoard() {
  const editor = createCanvasAdapter(null)
  const sent = []
  const state = { shapes: {} }
  const sse = {
    write(event) {
      if (event.type !== 'action_request') return
      sent.push({ type: event.actionType, params: event.params })
      Promise.resolve(executeEmCanvasAction(editor, event.actionType, event.params))
        .then((result) => resolvePendingAction(event.actionId, result, result?.error || null))
        .catch((error) => resolvePendingAction(event.actionId, null, error.message))
    },
  }
  const clientBridge = createClientBridge(sse, () => state, { actionTimeoutMs: 500 })
  const ctx = { clientBridge, getStoreState: () => ({ shapes: useCanvasStore.getState().shapes }) }
  return { ctx, sent }
}

describe('change_board moves the view on the real board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })

  it('zooming to an item far away lands, and the edit check agrees', async () => {
    const { ctx, sent } = onRealBoard()
    const made = await changeBoard({ changes: [{ op: 'create', type: 'note', text: 'Far away', x: 5000, y: 4000 }] }, ctx)
    const id = made.createdIds[0]
    const args = { changes: [{ op: 'show', ids: [id] }] }
    const out = await changeBoard(args, ctx)
    expect(out.errors).toBeUndefined()
    expect(out).toMatchObject({ confirmed: true, requested: 1, applied: 1 })
    expect(settleEdit(describeEditCall({ name: 'change_board', arguments: args }, null), out).confirmed).toBe(true)
    expect(sent.at(-1)).toMatchObject({ type: 'navigate', params: { operation: 'camera_focus_on_shape' } })
  })

  it('new work out of sight brings the view to it, gently', async () => {
    const { ctx, sent } = onRealBoard()
    const out = await changeBoard({ changes: [{ op: 'create', type: 'note', text: 'Over there', x: 9000, y: 9000 }] }, ctx)
    expect(out.confirmed).toBe(true)
    const move = sent.find((s) => s.type === 'navigate')
    expect(move.params).toMatchObject({ operation: 'camera_focus_on_shape', gentle: true, shape_ids: out.createdIds })
  })
})
