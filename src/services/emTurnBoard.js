/**
 * Which board this window has open and loaded, so Em's turn edits only the
 * board it started on.
 *
 * The canvas store is one per window: switching boards loads the next board
 * into the same store. A turn that keeps running after you switch must not
 * write into it. Its board actions wait here until its own board is open
 * again (museLocalClient.js), and the runtime holds their deadlines meanwhile
 * (POST /api/muse/board-away).
 *
 * CanvasShell (src/App.jsx) reports the board when it is ready, and null
 * while a board loads or after it closes.
 */

let openBoard = null
// Set once a board view reports. A window without one (tests, scripts) has
// no other board to protect, so nothing waits there.
let tracked = false
const waiters = new Set()

/** The board the canvas holds now, ready to edit; null while none is. */
export function getOpenBoard() {
  return openBoard
}

export function setOpenBoard(boardId) {
  tracked = true
  openBoard = boardId ? String(boardId) : null
  if (!openBoard) return
  for (const waiter of [...waiters]) {
    if (waiter.boardId === openBoard) waiter.done(true)
  }
}

export function isBoardOpen(boardId, { requireTracked = false } = {}) {
  if (!tracked) return !requireTracked
  return Boolean(boardId) && openBoard === String(boardId)
}

/**
 * Resolves true once `boardId` is open and ready, at once if it already is.
 * Resolves false when `signal` aborts or after `timeoutMs` (when given).
 */
export function whenBoardOpen(boardId, { signal, timeoutMs, requireTracked = false } = {}) {
  if (isBoardOpen(boardId, { requireTracked })) return Promise.resolve(true)
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let timer = null
    const waiter = { boardId: String(boardId), done: null }
    const onAbort = () => waiter.done(false)
    waiter.done = (ok) => {
      waiters.delete(waiter)
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(ok)
    }
    waiters.add(waiter)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => waiter.done(false), timeoutMs)
  })
}

export function __resetOpenBoardForTests() {
  openBoard = null
  tracked = false
  for (const waiter of [...waiters]) waiter.done(false)
}
