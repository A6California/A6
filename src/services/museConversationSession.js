/**
 * Per-surface Em chat for A6-local.
 *
 * The panel remounts on every route change (Home → Settings → Home, or
 * another board). Turns are already written to vault threads via
 * surfaceStore; this module keeps the sidebar in sync:
 *   1. localStorage for instant remount
 *   2. GET /api/muse/surface-conversation for vault recovery
 */

import { messageAt, normalizeReactions } from '../../shared/museReactions.js'

export const CONVERSATION_STORAGE_PREFIX = 'a6:muse-conversation:'

export function conversationStorageKey(surfaceId) {
  const id = String(surfaceId || 'home').trim() || 'home'
  return `${CONVERSATION_STORAGE_PREFIX}${id}`
}

function tracesOf(message) {
  const raw = message?.traces || message?.actions
  if (!Array.isArray(raw)) return []
  return raw.filter((line) => typeof line === 'string' && line.trim())
}

/** How long Em's turn took, in ms, when the panel timed it (local only). */
function durationOf(message) {
  const ms = Number(message?.durationMs)
  return message?.role === 'assistant' && Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0
}

function isChatRow(message) {
  return Boolean(message) && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
}

/** An assistant row with nothing to show: no words, no trail, not cut off. */
function isEmptyReply(message, traces) {
  return message.role === 'assistant' && !message.content.trim() && !traces.length && message.interrupted !== true
}

const INTRO_ROW_KINDS = new Set(['intro', 'greeting', 'loading'])

/**
 * True for ephemeral non-conversation rows that a first-meeting intro may
 * replace or update: a loading placeholder, a static greeting, or the
 * streaming/settled first-meeting intro itself. Never true for user rows or
 * real/restored Em replies.
 */
export function isFirstMeetingIntroRow(message) {
  if (!message || typeof message !== 'object' || message.role === 'user') return false
  return Boolean(
    message.meetGreet === true
    || message.greeting === true
    || message.loadingPlaceholder === true
    || INTRO_ROW_KINDS.has(message.kind),
  )
}

/**
 * A first-meeting intro may only replace an empty thread, a loading
 * placeholder, a static greeting, or its own streaming intro row. Once any
 * real or restored conversation row is present, the intro must yield.
 */
export function canApplyFirstMeetingIntro(messages) {
  if (!Array.isArray(messages) || !messages.length) return true
  return messages.every(isFirstMeetingIntroRow)
}

/**
 * Apply a streaming or settled first-meeting intro onto `messages` only when
 * no real or restored conversation exists. Restored threads stay untouched.
 */
export function applyFirstMeetingIntro(messages, content, { streaming = false } = {}) {
  const rows = Array.isArray(messages) ? messages : []
  if (!canApplyFirstMeetingIntro(rows)) return rows
  const text = typeof content === 'string' ? content : ''
  if (!text.trim() && !streaming) return rows
  return [{
    role: 'assistant',
    content: text,
    meetGreet: true,
    ...(streaming ? { streaming: true } : {}),
  }]
}

/** Local-only model & effort fields kept beside traces for Em's trail. */
function modelMetaOf(message) {
  if (message?.role !== 'assistant' || typeof message.model !== 'string' || !message.model.trim()) return {}
  const model = message.model.trim().slice(0, 120)
  const effort = message.effort === 'low' || message.effort === 'medium' || message.effort === 'high' ? message.effort : ''
  const effortOverride = message.effortOverride === 'high' || message.effortOverride === 'low' ? message.effortOverride : ''
  return {
    model,
    ...(effort ? { effort } : {}),
    ...(effortOverride ? { effortOverride } : {}),
  }
}

/** Local/thread metadata for assistant rows created by voice-delegated board work. */
function voiceRowMetaOf(message) {
  if (message?.role !== 'assistant') return {}
  const label = typeof message.workLabel === 'string' ? message.workLabel.trim().slice(0, 80) : ''
  return {
    ...(message.fromVoice === true ? { fromVoice: true } : {}),
    ...(label ? { workLabel: label } : {}),
  }
}

/** The optional fields one row keeps: glance line, trail, turn time, sent time, reactions, cut off, intro flag. */
function rowExtras(message, traces) {
  const extras = { ...modelMetaOf(message), ...voiceRowMetaOf(message) }
  // What Em looked at on this turn, as one line (never the picture).
  if (message.role === 'user' && typeof message.looked === 'string' && message.looked.startsWith('(looked at: ')) extras.looked = message.looked.slice(0, 160)
  if (traces.length) extras.traces = traces
  const durationMs = durationOf(message)
  if (durationMs) extras.durationMs = durationMs
  // When it was sent, and reactions on it (both also saved on the vault row).
  const at = messageAt(message)
  if (at) extras.at = at
  const reactions = normalizeReactions(message.reactions)
  if (reactions.length) extras.reactions = reactions
  // The page reloaded or closed before Em finished this reply (emTurnThreads.js).
  if (message.role === 'assistant' && message.interrupted === true) extras.interrupted = true
  // Ephemeral first-meeting intro/greeting marker so restored vault history supersedes it.
  if (message.role === 'assistant' && message.meetGreet === true) extras.meetGreet = true
  if (message.role === 'assistant' && message.greeting === true) extras.greeting = true
  return extras
}

/** Role+content rows safe for the model and for disk. Optional traces and turn time stay local. */
export function slimConversationMessages(messages) {
  if (!Array.isArray(messages)) return []
  const out = []
  for (const message of messages) {
    if (!isChatRow(message)) continue
    const traces = tracesOf(message)
    if (isEmptyReply(message, traces)) continue
    out.push({ role: message.role, content: message.content, ...rowExtras(message, traces) })
  }
  return out
}

/** True when `messages` contains at least one real/persisted conversation row (not an intro placeholder). */
export function hasRealConversation(messages) {
  if (!Array.isArray(messages)) return false
  return slimConversationMessages(messages).some((row) => !isFirstMeetingIntroRow(row))
}

export function toPanelMessages(messages) {
  return slimConversationMessages(messages).map((message) => ({
    role: message.role,
    content: message.content,
    ...modelMetaOf(message),
    ...voiceRowMetaOf(message),
    ...(message.looked ? { looked: message.looked } : {}),
    ...(message.traces?.length ? { traces: message.traces, actions: message.traces } : {}),
    ...(message.durationMs ? { durationMs: message.durationMs } : {}),
    ...(message.at ? { at: message.at } : {}),
    ...(message.reactions?.length ? { reactions: message.reactions } : {}),
    ...(message.interrupted ? { interrupted: true } : {}),
    ...(message.meetGreet ? { meetGreet: true } : {}),
    ...(message.greeting ? { greeting: true } : {}),
  }))
}

export function readLocalConversation(surfaceId) {
  try {
    const raw = localStorage.getItem(conversationStorageKey(surfaceId))
    if (!raw) return []
    return toPanelMessages(JSON.parse(raw))
  } catch {
    return []
  }
}

export function writeLocalConversation(surfaceId, messages) {
  try {
    const slim = slimConversationMessages(messages)
    // An ephemeral first-meeting intro never overwrites an existing real thread in localStorage.
    if (slim.length && !hasRealConversation(slim) && hasRealConversation(readLocalConversation(surfaceId))) {
      return
    }
    localStorage.setItem(conversationStorageKey(surfaceId), JSON.stringify(slim))
  } catch {
    /* quota / private mode */
  }
}

/**
 * What Em reads as history: role + content, the board glance line, and on its
 * replies the glyphs you reacted with (`reacted`, ids). Times stay local.
 */
export function modelChatHistory(messages) {
  return slimConversationMessages(messages)
    .filter((row) => !isFirstMeetingIntroRow(row))
    .map(({ role, content, looked, reactions }) => {
      const row = looked ? { role, content, looked } : { role, content }
      const reacted = role === 'assistant' ? (reactions || []).filter((r) => r.by === 'user').map((r) => r.id) : []
      return reacted.length ? { ...row, reacted } : row
    })
}

/**
 * Prefer the longer transcript. When lengths match, keep vault wording
 * and reattach local traces and turn times (vault rows carry no traces), plus
 * a time or reactions only one side has. Any restored vault message always
 * supersedes ephemeral first-meeting intro or placeholder rows.
 */
export function mergeSessionMessages(local, vault) {
  const rawLocal = Array.isArray(local) ? local : []
  const b = toPanelMessages(vault)
  const a = toPanelMessages(b.length ? rawLocal.filter((row) => !isFirstMeetingIntroRow(row)) : rawLocal)
  if (!b.length) return a
  if (!a.length) return b
  const primary = b.length >= a.length ? b : a
  const tracesFrom = primary === b ? a : b
  return primary.map((message, index) => {
    const other = tracesFrom[index]
    if (other?.role !== message.role) return message
    return carryRowExtras(message, other)
  })
}

/** Fields only `other` has (traces, turn time, model/effort, sent time, reactions, cut off), added to `message`. */
function carryRowExtras(message, other) {
  return {
    ...message,
    ...(!message.traces?.length && other.traces?.length ? { traces: other.traces, actions: other.traces } : {}),
    ...(!message.durationMs && other.durationMs ? { durationMs: other.durationMs } : {}),
    ...(!message.model && other.model ? modelMetaOf(other) : {}),
    ...carryTimestampsAndFlags(message, other),
  }
}

function carryTimestampsAndFlags(message, other) {
  return {
    ...(!message.at && other.at ? { at: other.at } : {}),
    ...(!message.reactions?.length && other.reactions?.length ? { reactions: other.reactions } : {}),
    ...(!message.interrupted && other.interrupted ? { interrupted: true } : {}),
  }
}

/**
 * The vault load can land after the user has already sent in this session.
 * Rows from `sessionStart` on are this session's turns (including the live,
 * still-empty assistant row Em streams into): keep them as-is, after the
 * loaded history. Rows the vault already holds from this turn are not repeated.
 */
export function mergeLateVaultMessages(local, vault, sessionStart) {
  const rows = Array.isArray(local) ? local : []
  if (!Number.isInteger(sessionStart) || sessionStart < 0 || sessionStart >= rows.length) {
    return mergeSessionMessages(rows, vault)
  }
  const fresh = rows.slice(sessionStart)
  let history = mergeSessionMessages(rows.slice(0, sessionStart), vault)
  for (let n = Math.min(history.length, fresh.length); n > 0; n -= 1) {
    const tail = history.slice(-n)
    if (tail.every((row, i) => row.role === fresh[i].role && row.content === fresh[i].content)) {
      history = history.slice(0, -n)
      break
    }
  }
  return [...history, ...fresh]
}
