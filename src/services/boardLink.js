/**
 * Lets an outside agent (over MCP, src/runtime/mcp.js) act on the board open
 * in this window. The window tells the runtime it is here
 * (`POST /api/mcp/presence`), listens on the runtime event stream for
 * `mcp_action` events addressed to it, runs each one with Em's own action
 * runner, and posts the result back like an Em action. A call that would
 * delete several of your items first shows the "Apply these changes?" card
 * here (`mcp_approval`, src/services/mcpApproval.js).
 */

import { BOARD_STATE_ACTION, executeLocalAction, sendActionResult } from './museLocalClient.js'
import { subscribeEmEvents } from './museRuntimeEvents.js'
import { clearMcpApproval, MCP_APPROVAL_EVENT, takeMcpApprovalEvent } from './mcpApproval.js'

export { BOARD_STATE_ACTION }
export const HEARTBEAT_MS = 20_000
export const MCP_ACTION_EVENT = 'mcp_action'

function newWindowId() {
  try {
    return globalThis.crypto.randomUUID()
  } catch {
    return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

/** One id per page load: two windows on the same board stay apart. */
export const windowId = newWindowId()

function editorFromWindow() {
  return typeof window === 'undefined' ? null : window.__NCE_EDITOR__ || null
}

function report(body) {
  return fetch('/api/mcp/presence', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ windowId, ...body }),
    keepalive: true,
  }).catch(() => {})
}

/**
 * Run one action the runtime addressed to this window. A board read
 * (BOARD_STATE_ACTION, `settle` to let layouts run first) goes through the
 * same runner as Em's own reads.
 */
export async function runBoardLinkAction(event, editor = editorFromWindow()) {
  const { actionId, actionType, params } = event
  try {
    const result = await executeLocalAction(editor, actionType, params || {})
    await sendActionResult(actionId, result, result?.error || null)
  } catch (error) {
    await sendActionResult(actionId, null, error?.message || 'The action failed in the window')
  }
}

/**
 * Start the link for one board. Returns the stop function (for a React effect).
 *
 * @param {{ surfaceId: string }} options
 */
export function startBoardLink({ surfaceId }) {
  if (!surfaceId || typeof window === 'undefined') return () => {}
  // An outside agent's first see_board should not wait on loading the capture code.
  import('../canvas-engine/export/glanceRenderer.js').then((m) => m.warmGlance()).catch(() => {})
  const focused = () => typeof document !== 'undefined' && document.hasFocus?.() === true
  const beat = () => report({ surfaceId, focused: focused() })
  const onFocus = () => report({ surfaceId, focused: true })
  const onVisible = () => { if (document.visibilityState === 'visible') beat() }
  const onLeave = () => report({ surfaceId, gone: true })

  const unsubscribe = subscribeEmEvents((event) => {
    if (event?.windowId !== windowId) return
    // An agent's call that would delete several of your items waits on the card (mcpApproval.js).
    if (event.type === MCP_APPROVAL_EVENT) return takeMcpApprovalEvent(event)
    if (event.type !== MCP_ACTION_EVENT || !event.actionId) return
    runBoardLinkAction(event)
  })
  beat()
  const timer = setInterval(beat, HEARTBEAT_MS)
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pagehide', onLeave)

  return () => {
    clearInterval(timer)
    unsubscribe()
    clearMcpApproval(surfaceId)
    window.removeEventListener('focus', onFocus)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('pagehide', onLeave)
    report({ surfaceId, gone: true })
  }
}
