/**
 * A6-585 phase 0: a board in a test, driven through the same path an outside
 * agent uses over MCP (src/runtime/mcp.js).
 *
 *   tool call -> Em's tool layer -> client bridge -> window runner -> store
 *
 * Each call reads a fresh copy of the board first, as MCP does, so a call
 * never sees the previous call's in-memory copy. Every call is recorded with
 * its time, its receipt, and a board diff, and every write is audited: the
 * receipt is compared with a fresh read of the board.
 */

import { useCanvasStore } from '../../src/canvas-engine/core/store.js'
import { createCanvasAdapter } from '../../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { collectCanvasContext, executeLocalAction } from '../../src/services/museLocalClient.js'
import { buildStoreState } from '../../src/runtime/store-state.js'
import { createClientBridge } from '../../src/runtime/client-bridge.js'
import { resolvePendingAction } from '../../src/runtime/action-registry.js'
import { executeToolCall } from '../../server/agent-v2/tools/index.js'
import { layoutPatches } from '../../src/canvas-engine/layout/flowLayout.js'

const READ_TOOLS = new Set([
  'observe_canvas', 'read_shape_content', 'read_mind_map', 'glance', 'see_board',
  'read_style', 'list_styles', 'navigate_canvas',
])

/**
 * Re-solve live layouts the way the app's layout controller does after each
 * change (layoutController.js: up to 6 passes per burst), so the board a
 * check reads is the board the person would see.
 */
export function settleLayouts(maxPasses = 6) {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const state = useCanvasStore.getState()
    const shapes = Object.values(state.shapes)
    if (!shapes.some(s => s.type === 'frame' && s.props?.layout)) return
    const patches = layoutPatches(shapes)
    if (!patches.length) return
    state.updateShapes(patches)
  }
}

/** Plain copy of the board's shapes, for diffs. */
export function boardShapes() {
  return JSON.parse(JSON.stringify(useCanvasStore.getState().shapes || {}))
}

function flat(shape) {
  const out = {}
  for (const key of ['type', 'parentId', 'x', 'y', 'w', 'h']) out[key] = shape?.[key]
  for (const [key, value] of Object.entries(shape?.props || {})) out[`props.${key}`] = value
  for (const [key, value] of Object.entries(shape?.meta || {})) out[`meta.${key}`] = value
  return out
}

const round = value => (typeof value === 'number' ? Math.round(value * 10) / 10 : value)

/** What changed between two boards: added, removed, and changed keys per shape. */
export function diffBoards(before, after) {
  const added = Object.keys(after).filter(id => !before[id])
  const removed = Object.keys(before).filter(id => !after[id])
  const changed = {}
  for (const id of Object.keys(after)) {
    if (!before[id]) continue
    const a = flat(before[id])
    const b = flat(after[id])
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter(key => JSON.stringify(round(a[key])) !== JSON.stringify(round(b[key])))
    if (keys.length) changed[id] = keys
  }
  return { added, removed, changed }
}

/**
 * A lie is a receipt that says the change landed while the board shows it
 * did not: confirmed, yet nothing on the board changed. A receipt that says
 * "not applied" is honest whatever the board shows.
 */
export function auditReceipt(name, result, diff) {
  if (READ_TOOLS.has(name)) return null
  const claimsDone = result && !result.error && result.confirmed !== false && result.success !== false
    && result.status !== 'error'
  const boardMoved = diff.added.length || diff.removed.length || Object.keys(diff.changed).length
  if (claimsDone && !boardMoved && !result.noop) return { tool: name, kind: 'confirmed_but_unchanged' }
  return null
}

export function createBoardHarness({ viewport = { x: 0, y: 0, w: 1440, h: 900 }, oneTurn = false } = {}) {
  const editor = createCanvasAdapter(null)
  const calls = []
  // oneTurn: keep one copy of the board across calls, like Em's turn does
  // (muse.js reads the board once and the bridge puts each change into it).
  let turnState = null

  async function call(name, args = {}) {
    const storeState = oneTurn
      ? (turnState ||= buildStoreState(collectCanvasContext(editor)))
      : buildStoreState(collectCanvasContext(editor))
    const sse = {
      write(event) {
        if (event?.type !== 'action_request') return
        Promise.resolve(executeLocalAction(editor, event.actionType, event.params || {}))
          .then(result => resolvePendingAction(event.actionId, result))
          .catch(error => resolvePendingAction(event.actionId, { success: false, error: error.message }))
      },
    }
    const clientBridge = createClientBridge(sse, () => storeState, { actionTimeoutMs: 2000 })
    const before = boardShapes()
    const started = performance.now()
    const result = await executeToolCall({ name, arguments: args }, {
      clientBridge,
      getStoreState: () => storeState,
      viewport,
      camera: storeState.camera || null,
      surfaceId: 'contract-board',
      userId: 'local',
      userEmail: 'local',
      sseWriter: sse,
      localRuntime: true,
    })
    const ms = performance.now() - started
    settleLayouts()
    const diff = diffBoards(before, boardShapes())
    const lie = auditReceipt(name, result, diff)
    const entry = { name, args, result, ms, diff, lie }
    calls.push(entry)
    return entry
  }

  return {
    editor,
    calls,
    call,
    shapes: () => useCanvasStore.getState().shapes,
    reset() {
      turnState = null
      useCanvasStore.getState().reset()
      calls.length = 0
    },
    lies: () => calls.filter(entry => entry.lie).map(entry => ({ ...entry.lie, args: entry.args })),
  }
}
