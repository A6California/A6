import { randomUUID } from 'node:crypto'
import { registerPendingAction, startPendingActionDeadline } from './action-registry.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { BOARD_STATE_ACTION } from '../../shared/boardBridgeManifest.js'

/**
 * Which A6 windows have a board open, so an outside agent (over MCP) can act
 * on one. Canvas actions run in the window, exactly as they do for Em: the
 * runtime emits an `mcp_action` on the event stream (`GET /api/muse/events`)
 * addressed to one window, the window runs it and posts the result to
 * `POST /api/muse/action-result`.
 *
 * Windows say they are here with `POST /api/mcp/presence` (on open, on focus,
 * every 20 s, and `gone` on close). In memory only; a window not heard from
 * in 45 s is treated as closed.
 */

export const PRESENCE_TTL_MS = 45_000
export const MCP_ACTION_EVENT = 'mcp_action'
/** The "Apply these changes?" card for an outside agent's call, and its end (`step`). */
export const MCP_APPROVAL_EVENT = 'mcp_approval'
export { BOARD_STATE_ACTION }

function trimField(value, maxLen) {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : ''
}

function buildWindowEntry({ id, board, title, focused, before, at }) {
  const resolvedTitle = typeof title === 'string'
    ? title.trim().slice(0, 200)
    : (before?.surfaceId === board ? before.title : '')
  // A board switch inside the same window counts as focus too.
  const focusedAt = focused === true || before?.surfaceId !== board ? at : (before?.focusedAt || 0)
  return { windowId: id, surfaceId: board, title: resolvedTitle, seenAt: at, focusedAt }
}

export function createBoardLinks({ now = () => Date.now() } = {}) {
  const windows = new Map()

  function prune() {
    const cutoff = now() - PRESENCE_TTL_MS
    for (const [id, entry] of windows) {
      if (entry.seenAt < cutoff) windows.delete(id)
    }
  }

  return {
    /** Record a window's heartbeat. Returns false for a malformed report. */
    report({ windowId, surfaceId, title, focused, gone } = {}) {
      const id = trimField(windowId, 80)
      if (!id) return false
      if (gone === true) {
        // A late "gone" from the board this window just left must not drop the next one.
        const named = trimField(surfaceId, 200)
        if (!named || windows.get(id)?.surfaceId === named) windows.delete(id)
        return true
      }
      const board = trimField(surfaceId, 200)
      if (!board) return false
      windows.set(id, buildWindowEntry({ id, board, title, focused, before: windows.get(id), at: now() }))
      return true
    },

    /** Open boards, most recently focused first (one row per window). */
    list() {
      prune()
      return [...windows.values()].sort((a, b) => b.focusedAt - a.focusedAt)
    },

    /**
     * The window to act in: the most recently focused window showing `board`,
     * or, with no board named, the most recently focused window.
     */
    pick(board) {
      const open = this.list()
      const wanted = typeof board === 'string' ? board.trim() : ''
      if (!wanted) return open[0] || null
      return open.find((entry) => entry.surfaceId === wanted)
        || open.find((entry) => entry.surfaceId.toLowerCase() === wanted.toLowerCase())
        || null
    },
  }
}

/**
 * The event-stream writer one MCP call hands to Em's client bridge. Action
 * requests and the bulk-change card travel to the window; Em's chat and
 * progress events have no reader here and are dropped.
 */
export function createWindowWriter(events, target, { agent = null } = {}) {
  return {
    write(event) {
      // The bulk-change card (bulk-approval.js) shows in this window, naming the agent.
      if (event?.type === 'approval_request' || event?.type === 'approval_settled') {
        events?.emit({ ...event, type: MCP_APPROVAL_EVENT, step: event.type, windowId: target.windowId, surfaceId: target.surfaceId, agent })
        return
      }
      if (event?.type !== 'action_request') return
      events?.emit({
        type: MCP_ACTION_EVENT,
        windowId: target.windowId,
        surfaceId: target.surfaceId,
        actionId: event.actionId,
        actionType: event.actionType,
        params: event.params || {},
      })
    },
    end() {},
  }
}

/** Ask one window for something and wait for its answer. */
export async function askWindow(events, target, actionType, params = {}, { timeoutMs = 5000 } = {}) {
  const actionId = `mcp_${randomUUID()}`
  const pending = registerPendingAction(actionId, timeoutMs)
  createWindowWriter(events, target).write({ type: 'action_request', actionId, actionType, params })
  startPendingActionDeadline(actionId)
  const { result, error, timedOut } = await pending
  if (error) return { error: String(error) }
  if (timedOut || !result) return { error: 'The A6 window did not answer in time. Is the board still open?' }
  return result
}

export async function handleBoardPresenceApi(req, res, links) {
  if (req.method !== 'POST' || new URL(req.url, 'http://127.0.0.1').pathname !== '/api/mcp/presence') return false
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const ok = links.report(body)
  res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok }))
  return true
}
