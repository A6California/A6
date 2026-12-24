/**
 * Unified per-board activity state across running turns, waiting board edits,
 * approvals, unread replies, and background jobs.
 *
 * One calm signal per board (highest priority wins):
 *   - `attention`: solid yellow dot (changes waiting to land, approval needed,
 *     unread Em reply while away, or finished background result)
 *   - `working`: quiet breathing dot (Em turn or background job in progress)
 *   - `idle`: nothing shown
 *
 * Safe to import from Node / Electron main (no top-level DOM access).
 */

import { isBoardRoute, surfaceHref } from '../../shared/surfaceRoute.js'

const attentionByBoard = new Map()
const runningJobsByBoard = new Map()
const listeners = new Set()
let version = 0

function notify() {
  version += 1
  for (const listener of [...listeners]) listener()
}

/** Map a board or comment-pin thread (`project-q4.pin-1`) to its board surfaceId. */
export function boardSurfaceId(threadOrSurface) {
  const raw = String(threadOrSurface || '').trim()
  if (!raw) return ''
  const pinAt = raw.indexOf('.pin-')
  return pinAt > 0 ? raw.slice(0, pinAt) : raw
}

/** Derive the board surfaceId from an app pathname, or null on non-board routes (Desk). */
export function surfaceIdFromPath(pathname) {
  const path = String(pathname || '')
  if (path === '/home') return 'home'
  const daily = path.match(/^\/canvas\/([^/]+)$/)
  if (daily) return `daily-${daily[1]}`
  const project = path.match(/^\/project\/([^/]+)$/)
  if (project) return `project-${project[1]}`
  return null
}

export function subscribeBoardActivity(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function boardActivityVersion() {
  return version
}

/** Record an attention signal on a board (`board_wait`, `approval`, `done`). */
export function noteBoardAttention(surfaceId, { reason = 'done', boardTitle = '', href = null } = {}) {
  const id = boardSurfaceId(surfaceId)
  if (!id) return
  attentionByBoard.set(id, {
    reason,
    boardTitle: String(boardTitle || '').trim(),
    href: href || surfaceHref(id),
    at: Date.now(),
  })
  notify()
}

/** Clear an attention signal on `surfaceId` (all reasons if `reason` is omitted). */
export function clearBoardAttention(surfaceId, reason = null) {
  const id = boardSurfaceId(surfaceId)
  const current = attentionByBoard.get(id)
  if (!current) return
  if (reason && current.reason !== reason) return
  attentionByBoard.delete(id)
  notify()
}

/** The person opened `surfaceId`: unread `done` clears at once. */
export function markBoardViewed(surfaceId) {
  clearBoardAttention(surfaceId, 'done')
}

/** Track a running background job on `surfaceId` (from `job_progress`). */
export function noteRunningJob(surfaceId, jobId, active) {
  const id = boardSurfaceId(surfaceId)
  if (!id || !jobId) return
  const jobs = runningJobsByBoard.get(id) || new Set()
  const had = jobs.has(jobId)
  if (active && !had) {
    jobs.add(jobId)
    runningJobsByBoard.set(id, jobs)
    notify()
  } else if (!active && had) {
    jobs.delete(jobId)
    if (!jobs.size) runningJobsByBoard.delete(id)
    notify()
  }
}

export function getBoardAttentionSnapshot() {
  return attentionByBoard
}

export function getRunningJobsSnapshot() {
  return runningJobsByBoard
}

function attentionLabel(reason, readyCount = 0) {
  if (reason === 'board_wait') return 'Changes ready to land on this board'
  if (reason === 'approval') return 'Em is waiting for your go-ahead on this board'
  if (reason === 'job_ready') return readyCount > 1 ? `${readyCount} results ready on this board` : 'A background result is waiting on this board'
  return 'Em finished on this board'
}

/**
 * Resolve one board's activity from ready jobs, active client turns,
 * recorded attention signals, and running background jobs.
 */
export function resolveOneBoardActivity({ readyCount = 0, turn = null, attention = null, runningJobs = 0 }) {
  if (turn?.waitingForBoard) {
    return { state: 'attention', reason: 'board_wait', count: 1, label: attentionLabel('board_wait') }
  }
  if (turn?.hasApproval) {
    return { state: 'attention', reason: 'approval', count: 1, label: attentionLabel('approval') }
  }
  if (readyCount > 0) {
    return { state: 'attention', reason: 'job_ready', count: readyCount, label: attentionLabel('job_ready', readyCount) }
  }
  if (attention) {
    return { state: 'attention', reason: attention.reason, count: 1, label: attentionLabel(attention.reason) }
  }
  if (turn?.busy || runningJobs > 0) {
    return { state: 'working', reason: 'working', count: 0, label: 'Em is working on this board' }
  }
  return null
}

function keysOf(collection) {
  if (!collection) return []
  return collection instanceof Map ? [...collection.keys()] : Object.keys(collection)
}

function readFrom(collection, id) {
  if (!collection) return null
  return collection instanceof Map ? (collection.get(id) ?? null) : (collection[id] ?? null)
}

function runningCountFor(runningJobs, id) {
  const entry = readFrom(runningJobs, id)
  if (entry instanceof Set) return entry.size
  return Number(entry) || 0
}

function indexReadyCounts(readyBoards) {
  const counts = new Map()
  for (const board of readyBoards || []) {
    if (board?.surfaceId && board.count > 0) counts.set(board.surfaceId, board.count)
  }
  return counts
}

/**
 * Combine every signal into `{ byBoard, attentionMap }`.
 * `attentionMap` maps `{ [surfaceId]: count }` for boards needing attention
 * (used by `sidebarLists` to float them to the top of Recent).
 */
export function buildBoardActivityMap({
  readyBoards = [],
  activeTurns = {},
  attention = attentionByBoard,
  runningJobs = runningJobsByBoard,
} = {}) {
  const readyCounts = indexReadyCounts(readyBoards)
  const ids = new Set([
    ...readyCounts.keys(),
    ...Object.keys(activeTurns || {}),
    ...keysOf(attention),
    ...keysOf(runningJobs),
  ])
  const byBoard = {}
  const attentionMap = {}
  for (const id of ids) {
    const entry = resolveOneBoardActivity({
      readyCount: readyCounts.get(id) || 0,
      turn: activeTurns?.[id] || null,
      attention: readFrom(attention, id),
      runningJobs: runningCountFor(runningJobs, id),
    })
    if (!entry) continue
    byBoard[id] = entry
    if (entry.state === 'attention') attentionMap[id] = entry.count || 1
  }
  return { byBoard, attentionMap }
}

/** True when any board other than `currentSurfaceId` needs attention. */
export function hasOtherBoardAttention(byBoard, currentSurfaceId) {
  const current = boardSurfaceId(currentSurfaceId)
  return Object.entries(byBoard || {}).some(([id, entry]) => entry?.state === 'attention' && id !== current)
}

/** Human wording for turn-level attention/completion notifications (in-app + Mac + browser). */
export function turnAttentionText(event) {
  const board = String(event?.boardTitle || '').trim()
  if (event?.type === 'turn_attention' && event.reason === 'board_wait') {
    return {
      title: board ? `Changes ready on ${board}` : 'Changes ready',
      body: 'Open this board to land Em’s changes.',
    }
  }
  if (event?.type === 'turn_attention' && event.reason === 'approval') {
    return {
      title: board ? `Approval needed on ${board}` : 'Approval needed',
      body: 'Em is waiting for your go-ahead.',
    }
  }
  if (event?.type === 'turn_done') {
    return {
      title: board ? `Em finished on ${board}` : 'Em finished',
      body: event.landed ? 'Changes landed on the board.' : 'Reply is ready in chat.',
    }
  }
  return null
}

/** True when an SSE event is a turn-level attention event that warrants notifying away users. */
export function isTurnNotifyEvent(event) {
  if (!event?.surfaceId) return false
  if (event.type === 'turn_done') return true
  return event.type === 'turn_attention' && (event.reason === 'board_wait' || event.reason === 'approval')
}

/**
 * Quiet in-app notice for a turn event on another board while A6 is visible.
 * Returns `{ title, body, route, tag }` or null.
 */
export function inAppTurnNotice(event, { onBoard = false, hidden = false } = {}) {
  if (!isTurnNotifyEvent(event) || onBoard || hidden) return null
  const text = turnAttentionText(event)
  if (!text) return null
  const route = event.href || surfaceHref(event.surfaceId)
  if (!isBoardRoute(route)) return null
  return {
    ...text,
    route,
    tag: `a6-turn-${event.surfaceId}-${event.reason || event.type}`,
  }
}

/**
 * Mac host notification for a turn event when A6 is not in front.
 * Returns `{ title, body, route }` or null.
 */
export function desktopTurnNotification(event, { focused = false } = {}) {
  if (!isTurnNotifyEvent(event) || focused) return null
  const text = turnAttentionText(event)
  if (!text) return null
  const route = event.href || surfaceHref(event.surfaceId)
  if (!isBoardRoute(route)) return null
  return { ...text, route }
}

const JOB_END_EVENTS = new Set(['job_ready', 'job_failed', 'job_applied', 'job_discarded'])

function applyTurnDoneEvent(id, event, openBoard) {
  clearBoardAttention(id, 'board_wait')
  clearBoardAttention(id, 'approval')
  if (boardSurfaceId(openBoard) !== id) {
    noteBoardAttention(id, { reason: 'done', boardTitle: event.boardTitle, href: event.href })
  }
}

function applyJobActivityEvent(id, event) {
  if (!event.jobId) return
  if (event.type === 'job_progress') {
    noteRunningJob(id, event.jobId, event.status !== 'done' && event.status !== 'failed')
    return
  }
  if (JOB_END_EVENTS.has(event.type)) noteRunningJob(id, event.jobId, false)
}

/** Apply one runtime SSE event (`turn_attention`, `turn_attention_cleared`, `turn_done`, `job_*`) to the store. */
export function applyBoardActivityEvent(event, { openBoard = null } = {}) {
  if (!event?.type || !event.surfaceId) return
  const id = boardSurfaceId(event.surfaceId)
  if (event.type === 'turn_attention') {
    noteBoardAttention(id, { reason: event.reason || 'board_wait', boardTitle: event.boardTitle, href: event.href })
    return
  }
  if (event.type === 'turn_attention_cleared') {
    clearBoardAttention(id, event.reason || null)
    return
  }
  if (event.type === 'turn_done') {
    applyTurnDoneEvent(id, event, openBoard)
    return
  }
  applyJobActivityEvent(id, event)
}

export function __resetBoardActivityForTests() {
  attentionByBoard.clear()
  runningJobsByBoard.clear()
  notify()
}
