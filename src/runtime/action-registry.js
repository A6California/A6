/**
 * In-process pending-action registry for the local Em v2 client bridge.
 * No KV — one Node process owns both the SSE stream and /api/muse/action-result.
 *
 * A turn's board actions run in the window on that board. When the person
 * opens another board while Em works, the window holds them until the turn's
 * board is open again (src/services/emTurnBoard.js) and says so here
 * (POST /api/muse/board-away): the deadlines of that board's actions stop
 * until it is back, so Em neither gives up on them nor writes elsewhere.
 */

const pending = new Map()
const STALE_MS = 30_000
/** Boards whose window is away; their actions' deadlines wait. */
const away = new Set()

export function configureActionRegistryKv() {
  // local runtime: no-op (hosted A6 used KV for cross-isolate acks)
}

setInterval(() => {
  const now = Date.now()
  for (const [id, entry] of pending) {
    if (isHeld(entry)) continue
    if (now - entry.ts > STALE_MS) {
      if (entry.timer) clearTimeout(entry.timer)
      pending.delete(id)
    }
  }
}, 15_000).unref?.()

function isHeld(entry) {
  return Boolean(entry?.surfaceId) && away.has(entry.surfaceId)
}

/** `surfaceId`: the board the action is for, so a board-away hold can find it. */
export function registerPendingAction(actionId, timeoutMs = 8000, { surfaceId = null } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const settle = (payload) => {
      if (settled) return
      settled = true
      const entry = pending.get(actionId)
      if (entry?.timer) clearTimeout(entry.timer)
      pending.delete(actionId)
      resolve(payload)
    }
    pending.set(actionId, {
      surfaceId: surfaceId ? String(surfaceId) : null,
      resolve: (result, error) => settle({ result, error, timedOut: false }),
      startDeadline: () => {
        const entry = pending.get(actionId)
        if (!entry || settled || entry.timer || isHeld(entry)) return
        entry.ts = Date.now()
        entry.timer = setTimeout(() => {
          settle({ result: null, error: null, timedOut: true })
        }, timeoutMs)
      },
      timer: null,
      ts: Date.now(),
    })
  })
}

export function startPendingActionDeadline(actionId) {
  const entry = pending.get(actionId)
  if (!entry?.startDeadline) return false
  entry.deadlineAsked = true
  entry.startDeadline()
  return true
}

export async function resolvePendingAction(actionId, result, error = null) {
  const entry = pending.get(actionId)
  if (!entry) return false
  entry.resolve(result, error)
  return true
}

/**
 * The window left `surfaceId` (away) or opened it again. Away: its pending
 * actions' deadlines stop. Back: each starts a fresh deadline.
 */
export function setBoardAway(surfaceId, isAway) {
  const id = String(surfaceId || '').trim()
  if (!id) return 0
  if (isAway) away.add(id)
  else away.delete(id)
  let touched = 0
  for (const entry of pending.values()) {
    if (entry.surfaceId !== id) continue
    touched += 1
    if (isAway) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
    } else if (entry.deadlineAsked) {
      entry.startDeadline()
    }
  }
  return touched
}

export function isBoardAway(surfaceId) {
  return away.has(String(surfaceId || ''))
}

export function __resetActionRegistryForTests() {
  for (const entry of pending.values()) {
    if (entry.timer) clearTimeout(entry.timer)
  }
  pending.clear()
  away.clear()
}
