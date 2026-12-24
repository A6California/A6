import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { runEditionsTool } from '../src/runtime/local-editions.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { listStarterEditions } from '../src/editions/starters.js'

// "Clone a starter" (Em's editions tool) draws a ready-made Edition on the
// board so the person can tweak it. These tests use the real bridge and a real
// board, so the tool's answer is checked against what is on the canvas.

/** The real bridge, answered by a real board in this process. */
function onBoard() {
  const editor = createCanvasAdapter(null)
  const sse = {
    write({ actionId, actionType, type, params }) {
      const kind = actionType || type
      Promise.resolve()
        .then(() => executeLocalAction(editor, kind, params || {}))
        .then((result) => resolvePendingAction(actionId, result))
        .catch((error) => resolvePendingAction(actionId, { success: false, error: error.message }))
    },
  }
  const mirror = { shapes: {} }
  return createClientBridge(sse, () => mirror, { actionTimeoutMs: 2000 })
}

describe('clone a starter puts the starter on the board', () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => useCanvasStore.getState().reset())
  afterEach(() => __resetActionRegistryForTests())

  for (const starter of listStarterEditions()) {
    it(`${starter.id}: every item the tool says it made is on the canvas`, async () => {
      const result = await runEditionsTool(
        { action: 'clone_starter', starterId: starter.id },
        { getStoreState: () => ({ shapes: {} }), clientBridge: onBoard() },
      )
      const onCanvas = Object.keys(useCanvasStore.getState().shapes)
      expect(result.ok).toBe(true)
      expect(result.shapeIds.length).toBeGreaterThan(0)
      expect(onCanvas).toEqual(expect.arrayContaining(result.shapeIds))
    })
  }

  it('says it failed when the board refuses the starter', async () => {
    const bridge = { applyCanvasBatch: async () => ({ success: false, errors: ['The board is read-only.'] }) }
    const result = await runEditionsTool(
      { action: 'clone_starter', starterId: 'morning-page' },
      { getStoreState: () => ({ shapes: {} }), clientBridge: bridge },
    )
    expect(result.ok).toBe(false)
    expect(result.error).toBe('The board is read-only.')
  })
})
