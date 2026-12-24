/**
 * Em's running turns by conversation thread, outside the panel.
 *
 * A turn belongs to the thread it started in (a board's thread, or a comment
 * pin's). Each thread can run one Work-Lane turn (owns board edits) and one
 * concurrent Chat-Lane turn (read-only + coordination) at the same time,
 * sharing one ordered live `rows` timeline. When the person starts talking
 * while long work runs, the work turn's placeholder detaches into the top
 * running bar and its final reply appends cleanly at the bottom when done.
 *
 * A page that unloads mid-turn (reload, close) cannot finish the turn: its
 * rows are saved with the reply marked `interrupted`, so the thread says so
 * after the reload instead of looking like you pressed Stop.
 */

import { readLocalConversation, writeLocalConversation } from './museConversationSession.js'
import { boardSurfaceId } from './emBoardActivity.js'

const turns = new Map()
const chatTurns = new Map()
const queues = new Map()
const tasks = new Map()
const listeners = new Set()
const summaryListeners = new Set()
let version = 0
let summaryVersion = 0
let lastSummaryKey = ''
let rowSeq = 0

function notify() {
  version += 1
  for (const listener of [...listeners]) listener()
}

function turnSummaryKey() {
  const summary = activeTurnBoardsSummary()
  return Object.keys(summary)
    .sort()
    .map((board) => {
      const entry = summary[board]
      return `${board}:${entry.waitingForBoard ? 1 : 0}:${entry.hasApproval ? 1 : 0}`
    })
    .join('|')
}

function notifySummaryIfChanged() {
  const nextKey = turnSummaryKey()
  if (nextKey === lastSummaryKey) return
  lastSummaryKey = nextKey
  summaryVersion += 1
  for (const listener of [...summaryListeners]) listener()
}

export function nextTurnRowId(prefix = 'row') {
  rowSeq += 1
  return `${prefix}-${rowSeq}`
}

export function subscribeThreadTurns(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Changes whenever a turn starts, ends, or thread state changes (useSyncExternalStore). */
export function threadTurnsVersion() {
  return version
}

export function subscribeTurnSummary(listener) {
  summaryListeners.add(listener)
  return () => summaryListeners.delete(listener)
}

/** Changes only when a board's busy/waiting/approval summary changes (useSyncExternalStore). */
export function turnSummaryVersion() {
  return summaryVersion
}

/** The running Work-Lane turn of `thread`, or null. */
export function threadTurn(thread) {
  return turns.get(thread) || null
}

/** The running concurrent Chat-Lane turn of `thread`, or null. */
export function threadChatTurn(thread) {
  return chatTurns.get(thread) || null
}

export function isThreadBusy(thread) {
  return turns.has(thread)
}

export function isChatBusy(thread) {
  return chatTurns.has(thread)
}

export function isAnyTurnBusy(thread) {
  return turns.has(thread) || chatTurns.has(thread)
}

function liveRowsFor(thread) {
  return turns.get(thread)?.rows || chatTurns.get(thread)?.rows || null
}

function setLiveRows(thread, next) {
  const work = turns.get(thread)
  const chat = chatTurns.get(thread)
  if (work) work.rows = next
  if (chat) chat.rows = next
  notify()
}

/** Start a Work-Lane turn on `thread` from the rows it begins with. */
export function beginThreadTurn(
  thread,
  { controller = null, startedAt = Date.now(), rows = [], userMessage = '', assistantRowId = null } = {},
) {
  const entry = {
    controller,
    startedAt,
    rows,
    approval: null,
    waitingForBoard: false,
    userMessage: String(userMessage || '').trim(),
    assistantRowId,
    activity: '',
    detached: false,
    detachedTraces: [],
    openingLength: 0,
    openingText: '',
    streamDone: false,
    flushPacer: null,
  }
  turns.set(thread, entry)
  const chat = chatTurns.get(thread)
  if (chat) chat.rows = rows
  notify()
  notifySummaryIfChanged()
  return entry
}

/** Detach an active Work-Lane placeholder before appending a concurrent chat turn below it. */
function detachWorkRow(workEntry, rows) {
  if (!workEntry || workEntry.detached) return rows
  workEntry.detached = true
  const idx = workEntry.assistantRowId
    ? rows.findIndex((row) => row?._rowId === workEntry.assistantRowId)
    : rows.findLastIndex((row) => row?.role === 'assistant')
  if (idx < 0) return rows
  const row = rows[idx]
  workEntry.detachedTraces = [...(row.traces || row.actions || [])]
  if (row.activity && !workEntry.activity) workEntry.activity = row.activity
  const next = [...rows]
  if (row.content && row.content.trim()) {
    workEntry.openingLength = row.content.length
    workEntry.openingText = row.content
    const { _rowId: _drop, activity: _act, ...settledOpening } = row
    next[idx] = settledOpening
    return next
  }
  next.splice(idx, 1)
  return next
}

/** Start a concurrent Chat-Lane turn on `thread` while Work Lane may still be running. */
export function beginChatTurn(thread, { controller = null, startedAt = Date.now(), userRow, assistantRow } = {}) {
  const base = liveRowsFor(thread) || readLocalConversation(thread)
  const work = turns.get(thread)
  const prepared = work ? detachWorkRow(work, base) : base
  const rows = [...prepared, userRow, assistantRow]
  const entry = {
    controller,
    startedAt,
    rows,
    approval: null,
    assistantRowId: assistantRow?._rowId || null,
    lane: 'chat',
  }
  chatTurns.set(thread, entry)
  if (work) work.rows = rows
  notify()
  return entry
}

/** Change the running turn's rows. False when `thread` has no running turn. */
export function updateThreadTurnRows(thread, updater) {
  const current = liveRowsFor(thread)
  if (!current) return false
  const next = updater(current)
  if (next === current) return true
  setLiveRows(thread, next)
  return true
}

/** Update one row by its stable `_rowId` without touching rows from another lane. */
export function updateThreadRowById(thread, rowId, updater) {
  const current = liveRowsFor(thread)
  if (!current || !rowId) return false
  const idx = current.findIndex((row) => row?._rowId === rowId)
  if (idx < 0) return false
  const updated = updater(current[idx])
  if (updated === current[idx]) return true
  const next = [...current]
  next[idx] = updated
  setLiveRows(thread, next)
  return true
}

/** Append a detached Work-Lane completion row at the bottom of the thread timeline. */
export function appendDetachedWorkReply(thread, replyRow) {
  const current = liveRowsFor(thread)
  if (!current) return false
  setLiveRows(thread, [...current, replyRow])
  return true
}

/** Record latest Work-Lane trace line so the top running bar stays current while detached. */
export function setThreadTurnActivity(thread, line) {
  const entry = turns.get(thread)
  const clean = String(line || '').trim()
  if (!entry || !clean || entry.activity === clean) return
  entry.activity = clean
  notify()
}

export function setThreadTurnApproval(thread, approval, { lane = 'work' } = {}) {
  const entry = lane === 'chat' ? (chatTurns.get(thread) || turns.get(thread)) : (turns.get(thread) || chatTurns.get(thread))
  if (!entry || entry.approval === approval) return
  entry.approval = approval
  notify()
  notifySummaryIfChanged()
}

/** Mark whether the running turn on `thread` is waiting for its board to reopen. */
export function setThreadTurnWaiting(thread, waiting) {
  const entry = turns.get(thread)
  const flag = Boolean(waiting)
  if (!entry || entry.waitingForBoard === flag) return
  entry.waitingForBoard = flag
  notify()
  notifySummaryIfChanged()
}

/** Queued follow-up messages for `thread` (kept across board switches). */
const EMPTY_QUEUE = Object.freeze([])
export function threadQueue(thread) {
  return queues.get(thread) || EMPTY_QUEUE
}

export function setThreadQueue(thread, nextOrUpdater) {
  const prev = queues.get(thread) || EMPTY_QUEUE
  const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater
  const list = Array.isArray(next) ? next : EMPTY_QUEUE
  if (list === prev || (!list.length && !prev.length)) return list
  if (list.length) queues.set(thread, list)
  else queues.delete(thread)
  notify()
  return list
}

/** Cached active task for `surface` (kept across board switches so checklist state never flickers). */
export function boardTask(surface) {
  return tasks.get(surface) || null
}

export function setBoardTask(surface, nextOrUpdater) {
  const prev = tasks.get(surface) || null
  const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater
  if (next === prev) return next
  if (next) tasks.set(surface, next)
  else tasks.delete(surface)
  notify()
  return next
}

/**
 * Active turns aggregated by board surfaceId (comment-pin threads roll up to
 * their parent board) for sidebar activity indicators.
 */
export function activeTurnBoardsSummary() {
  const summary = {}
  for (const [thread, entry] of turns) {
    const board = boardSurfaceId(thread)
    if (!board) continue
    const prev = summary[board] || { busy: false, waitingForBoard: false, hasApproval: false }
    summary[board] = {
      busy: true,
      waitingForBoard: prev.waitingForBoard || Boolean(entry.waitingForBoard),
      hasApproval: prev.hasApproval || Boolean(entry.approval),
    }
  }
  return summary
}

/**
 * End the Work-Lane turn: its rows go to the thread's local cache and are returned,
 * for the panel showing the thread to take into its state.
 */
export function endThreadTurn(thread, entry) {
  if (!entry || turns.get(thread) !== entry) return null
  const finalRows = entry.rows
  turns.delete(thread)
  writeLocalConversation(thread, finalRows)
  notify()
  notifySummaryIfChanged()
  return finalRows
}

/** End the concurrent Chat-Lane turn and persist the shared timeline to local cache. */
export function endChatTurn(thread, entry) {
  if (!entry || chatTurns.get(thread) !== entry) return null
  const finalRows = entry.rows
  chatTurns.delete(thread)
  writeLocalConversation(thread, finalRows)
  notify()
  return finalRows
}

/** Rows to show for `thread`: the running turn's, else the local cache. */
export function threadRows(thread) {
  return liveRowsFor(thread) || readLocalConversation(thread)
}

/** The running turn's reply row, marked: the page went away before Em finished. */
export function markInterrupted(rows = []) {
  const at = rows.findLastIndex((row) => row?.role === 'assistant')
  if (at < 0 || at !== rows.length - 1) return [...rows, { role: 'assistant', content: '', interrupted: true }]
  const next = [...rows]
  next[at] = { ...next[at], interrupted: true, activity: undefined }
  return next
}

/** Save every running turn as interrupted: the page is going away. */
export function saveInterruptedTurns() {
  const activeThreads = new Set([...turns.keys(), ...chatTurns.keys()])
  for (const thread of activeThreads) {
    const rows = liveRowsFor(thread)
    if (rows) writeLocalConversation(thread, markInterrupted(rows))
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', saveInterruptedTurns)
}

export function __resetThreadTurnsForTests() {
  turns.clear()
  chatTurns.clear()
  queues.clear()
  tasks.clear()
  notify()
  notifySummaryIfChanged()
}
