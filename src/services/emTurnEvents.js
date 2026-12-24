/**
 * One Em turn's stream events, applied to that turn's rows and panel state.
 *
 * The panel builds this per turn with `rows` (the turn's own thread, see
 * emTurnThreads.js) and `ui` (task, queue, approval: only when the panel still
 * shows the turn's thread), so an event never lands in another board's chat.
 */

import { applyPlanEvent, dropFoldedMessages } from './museTaskPlan.js'
import { appendTrace, describeBoardAction, describeThinkingTrace, describeToolOutcome } from './museBoardAction.js'
import { formatEmError } from '../pages/settingsKeys.js'
import { isEmReaction, normalizeReactions } from '../../shared/museReactions.js'

/** The trail line while a turn's edit waits for its board to be open again. */
export const BOARD_WAIT_LINE = 'Waiting for this board to be open again'

function findAssistantIndex(messages, anchor) {
  if (!anchor?.assistantRowId) return -1
  return messages.findIndex((m) => m?._rowId === anchor.assistantRowId)
}

function findUserRowBySpec(messages, userRow) {
  if (typeof userRow === 'string') return messages.findIndex((m) => m?._rowId === userRow)
  if (!userRow || typeof userRow !== 'object') return -1
  const exact = messages.indexOf(userRow)
  if (exact >= 0) return exact
  if (userRow._rowId) {
    const byId = messages.findIndex((m) => m?._rowId === userRow._rowId)
    if (byId >= 0) return byId
  }
  return messages.findLastIndex((m) => (
    m?.role === 'user'
    && !m.midTurn
    && m.content === userRow.content
    && (userRow.at == null || m.at === userRow.at)
  ))
}

function findLastBefore(messages, endIdx, predicate) {
  for (let i = Math.min(endIdx, messages.length - 1); i >= 0; i -= 1) {
    if (predicate(messages[i])) return i
  }
  return -1
}

function findTurnStartUserIndex(messages, anchor) {
  const bySpec = findUserRowBySpec(messages, anchor?.userRow)
  if (bySpec >= 0) return bySpec
  const assistantIdx = findAssistantIndex(messages, anchor)
  if (assistantIdx >= 0) {
    return findLastBefore(messages, assistantIdx - 1, (m) => m?.role === 'user' && !m.midTurn)
  }
  return messages.findLastIndex((m) => m.role === 'user' && !m.midTurn)
}

function findMidTurnEndIndex(messages, startUserIdx) {
  let i = startUserIdx
  while (i + 1 < messages.length && messages[i + 1]?.role === 'user' && messages[i + 1]?.midTurn) i += 1
  return i
}

/**
 * Where Em's reaction goes: `done` (a change landed) on the latest message of
 * the turn, also one you sent while Em worked, since Em acts on your latest
 * word; an expressive glyph on the message that started the turn.
 */
function reactionTarget(messages, reaction, anchor = null) {
  if (reaction !== 'done') return findTurnStartUserIndex(messages, anchor)
  const assistantIdx = findAssistantIndex(messages, anchor)
  if (assistantIdx >= 0) return findLastBefore(messages, assistantIdx - 1, (m) => m?.role === 'user')
  if (anchor?.userRow) {
    const startIdx = findUserRowBySpec(messages, anchor.userRow)
    if (startIdx >= 0) return findMidTurnEndIndex(messages, startIdx)
  }
  return messages.findLastIndex((m) => m.role === 'user')
}

/** Attach one Em reaction (`done` or an expressive glyph) to its user message (see reactionTarget). */
export function applyEmReaction(messages, reaction, anchor = null) {
  if (!isEmReaction(reaction)) return messages
  const at = reactionTarget(messages, reaction, anchor)
  if (at < 0) return messages
  const current = messages[at].reactions || []
  if (current.some((r) => r.id === reaction && r.by === 'em')) return messages
  const next = [...messages]
  next[at] = { ...next[at], reactions: normalizeReactions([...current, { id: reaction, by: 'em' }]) }
  return next
}

function midTurnInsertIndex(messages, anchor) {
  const assistantIdx = findAssistantIndex(messages, anchor)
  if (assistantIdx >= 0) return assistantIdx
  if (anchor?.userRow) {
    const startIdx = findUserRowBySpec(messages, anchor.userRow)
    if (startIdx >= 0) return findMidTurnEndIndex(messages, startIdx) + 1
  }
  return Math.max(0, messages.length - 1)
}

/** Rows Em read mid-turn join the chat just above the reply. */
function insertMidTurnRows(messages, arrived, anchor = null) {
  const next = [...messages]
  const rows = arrived.map((m) => ({ role: 'user', content: m.text, at: m.at || Date.now(), midTurn: true }))
  next.splice(midTurnInsertIndex(messages, anchor), 0, ...rows)
  return next
}

/** Em looked at the board: one line on the user row, never the image. */
function noteLooked(messages, looked, anchor = null) {
  if (!looked) return messages
  const at = findTurnStartUserIndex(messages, anchor)
  if (at < 0) return messages
  const next = [...messages]
  next[at] = { ...next[at], looked }
  return next
}

const PLAN_EVENTS = ['plan_created', 'plan_updated', 'plan_done', 'task']

/**
 * `rows(updater)`: change the turn's rows. `patchAssistant(updater)`: change
 * its reply row. `pacer`: Em's words at reading pace. `ui`: `{ setTask,
 * setQueue, setApproval, clearApproval, onDone }`.
 * Optional `assistantRowId` / `userRow` anchor events to the owning turn on
 * a shared Work+Chat timeline.
 * Returns `{ onEvent, text }`; `text()` is the reply so far.
 */
export function createTurnEventHandler({ rows, patchAssistant, pacer, ui, assistantRowId = null, userRow = null }) {
  const anchor = assistantRowId || userRow ? { assistantRowId, userRow } : null
  let assistant = ''
  const traceLine = (line) => {
    if (!line) return
    ui.onActivity?.(line)
    patchAssistant((last) => ({ ...last, traces: appendTrace(last.traces || last.actions, line), activity: line }))
  }
  const handlers = {
    turn_messages: (event) => {
      const arrived = (event.messages || []).filter((m) => m?.id && m?.text)
      if (!arrived.length) return
      ui.setQueue((prev) => dropFoldedMessages(prev, arrived.map((m) => m.id)))
      rows((prev) => insertMidTurnRows(prev, arrived, anchor))
    },
    work_followup: (event) => {
      if (event?.text) ui.onWorkFollowup?.(event)
    },
    approval_request: (event) => ui.setApproval(event),
    approval_settled: (event) => ui.clearApproval(event.approvalId),
    content: (event) => {
      if (!event.content) return
      assistant += event.content
      pacer.push(assistant)
    },
    content_set: (event) => {
      assistant = event.content || ''
      pacer.set(assistant)
    },
    thinking: (event) => {
      const line = describeThinkingTrace(event)
      if (line && event.transient) {
        ui.onActivity?.(line)
        patchAssistant((last) => ({ ...last, activity: line }))
      } else {
        traceLine(line)
      }
    },
    // What a search found ("Found 12 lines in 3 files"): the doing line already showed.
    tool_invoked: (event) => traceLine(describeToolOutcome(event)),
    // A board read-back after an edit has no line of its own.
    action_request: (event) => traceLine(describeBoardAction(event)),
    board_wait: () => {
      traceLine(BOARD_WAIT_LINE)
      ui.setBoardWaiting?.(true)
    },
    board_back: () => ui.setBoardWaiting?.(false),
    glance: (event) => rows((prev) => noteLooked(prev, String(event.looked || ''), anchor)),
    em_reaction: (event) => {
      if (event.on === 'user') rows((prev) => applyEmReaction(prev, event.reaction, anchor))
    },
    // The loop's count of this turn's edits that landed; the latest wins.
    board_check: ({ attempted, landed, missing }) => patchAssistant((last) => ({ ...last, boardCheck: { attempted, landed, missing } })),
    done: (event) => {
      const modelPatch = {
        ...(event.model ? { model: event.model } : {}),
        ...(event.effort ? { effort: event.effort } : {}),
        ...(event.effortOverride ? { effortOverride: event.effortOverride } : {}),
      }
      patchAssistant((last) => ({ ...last, ...modelPatch, activity: undefined }))
      ui.onDone(event)
    },
    error: (event) => {
      assistant = formatEmError(event.message || event.error?.message || 'Em ran into an issue.')
      pacer.set(assistant)
      patchAssistant((last) => ({ ...last, content: assistant, activity: undefined }))
    },
  }
  for (const type of PLAN_EVENTS) handlers[type] = (event) => ui.setTask((prev) => applyPlanEvent(prev, event))
  return {
    onEvent: (event) => handlers[event?.type]?.(event),
    text: () => assistant,
  }
}
