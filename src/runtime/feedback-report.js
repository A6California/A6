/**
 * A beta tester's 👎 becomes a bug report for the A6 team.
 *
 * Only while Beta tester mode is on: the person has already chosen to send
 * whole turns to A6, so a report about one of them is inside that choice.
 * Everyone else's 👎 stays a rating on their Mac, as before; they can still
 * ask Em to report a bug.
 *
 * It goes the same way as Em's report_bug (src/sync/bug-reports.js): saved on
 * this Mac first, sent only when the Mac is connected to A6 Beta, and on
 * a-6.org filed in Linear Triage as a `user-report`, where the nightly User Bug
 * Loop picks it up.
 *
 * The note after a 👎 arrives as its own request. So a 👎 waits a short while
 * for its note: the note files it at once, the wait running out files it
 * without one, and taking the 👎 back cancels it.
 *
 * What goes: the person's note, the turn's context card (ids, profile, model,
 * tool and skill names, outcome, version). Never Em's reply, chat text or
 * board content.
 */

import { packageInfo } from '../lib/package-info.js'
import { buildReport, fileBugReport } from '../sync/bug-reports.js'
import { scrubError, surfaceKind } from '../sync/diagnostics.js'
import { readBetaTester } from './beta-tester.js'
import { findTurnRow, turnJournalPath } from './turn-journal.js'

/** How long a 👎 waits for its note before it is filed without one. */
export const NOTE_WAIT_MS = 3 * 60 * 1000

const waiting = new Map()

const list = (values) => (Array.isArray(values) && values.length ? values.join(', ') : 'none')

/** The report's words: the note, then the context card as plain lines a person or agent can read. */
export function feedbackReportArgs({ note = '', context = null, surfaceId = 'home' } = {}) {
  const said = String(note || '').trim()
  const card = context || {}
  // Paths and URLs out of the error, as diagnostics sharing does.
  const error = card.error ? scrubError(card.error) : null
  const lines = [
    said
      ? `The person gave Em's reply a 👎 and wrote: "${said}"`
      : 'The person gave Em\'s reply a 👎 without a note. Diagnose it from the turn below.',
    '',
    'Turn context (from the A6 turn journal):',
    `- turn id: ${card.turnId || 'unknown (reply from before turn ids)'}`,
    `- trace id: ${card.traceId || 'none (Beta tester trace not recorded)'}`,
    `- Em profile: ${card.profile || 'unknown'}`,
    `- model: ${card.model || 'unknown'}${card.reasoningMode ? ` (${card.reasoningMode})` : ''}`,
    `- tools called: ${list(card.toolsCalled)}`,
    `- tools offered: ${list(card.toolsOffered)}`,
    `- skills loaded: ${list(card.skills)}`,
    `- outcome: ${card.ok === false ? `failed${error ? `: ${error}` : ''}` : 'finished'}${card.rounds != null ? `, ${card.rounds} rounds` : ''}${card.ms != null ? `, ${card.ms} ms` : ''}`,
    `- A6 version: ${card.appVersion || 'unknown'}`,
  ]
  const short = said ? said.replace(/\s+/g, ' ').slice(0, 80) : 'no note'
  return {
    title: `👎 on Em's reply: ${short}`,
    description: lines.join('\n'),
    severity: 'unsure',
    kind: 'feedback',
    via: 'thumbs-down',
    surfaceId,
    // The same ids as fields, so the issue's table links the turn and its trace.
    turnId: card.turnId,
    traceId: card.traceId,
    profile: card.profile,
    model: card.model,
    recentTools: Array.isArray(card.toolsCalled) ? card.toolsCalled : [],
    recentErrors: error ? [error] : [],
  }
}

async function send(vaultRoot, item, ctx) {
  const report = await buildReport(vaultRoot, feedbackReportArgs(item), { env: ctx.env, platform: ctx.platform })
  report.context.surfaceId = surfaceKind(item.surfaceId)
  return fileBugReport(vaultRoot, report, { fetchImpl: ctx.bugReportFetch }, { env: ctx.env, platform: ctx.platform })
}

/**
 * React to one logged rating. `feedback` is what reactToMessage logged:
 * { messageId, event: 'down' | 'note' | 'cleared', note, context, surfaceId }.
 * Returns a promise that settles when anything filed now is saved (tests wait on it).
 */
export async function onFeedbackLogged(vaultRoot, feedback, ctx = {}) {
  if (!feedback?.messageId) return null
  const key = `${vaultRoot}\u0000${feedback.messageId}`
  const held = waiting.get(key)

  if (feedback.event === 'cleared') {
    if (held) { clearTimeout(held.timer); waiting.delete(key) }
    return null
  }

  const beta = await readBetaTester(vaultRoot, ctx).catch(() => ({ enabled: false }))
  if (!beta.enabled) return null

  if (feedback.event === 'note') {
    if (held) { clearTimeout(held.timer); waiting.delete(key) }
    return send(vaultRoot, { ...(held?.item || {}), ...feedback }, ctx).catch(() => null)
  }

  if (feedback.event === 'down' && !held) {
    const item = { ...feedback }
    const delay = Number.isFinite(ctx.feedbackNoteWaitMs) ? ctx.feedbackNoteWaitMs : NOTE_WAIT_MS
    const timer = setTimeout(() => {
      waiting.delete(key)
      send(vaultRoot, item, ctx).then((entry) => ctx.onFeedbackReport?.(entry), () => ctx.onFeedbackReport?.(null))
    }, delay)
    timer.unref?.()
    waiting.set(key, { timer, item })
  }
  return null
}

const trimId = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '')
const firstString = (...values) => values.find((v) => typeof v === 'string' && v.trim())?.trim() || undefined

function appVersion() {
  try { return packageInfo().version || null } catch { return null }
}

function assignPresent(target, pairs) {
  for (const [key, value] of pairs) {
    if (value != null && value !== '') target[key] = value
  }
  return target
}

function turnContextCard(turn, version) {
  if (!turn || typeof turn !== 'object') return null
  const card = {
    turnAt: turn.at || null,
    toolsCalled: Array.isArray(turn.tools) ? turn.tools : [],
    skills: Array.isArray(turn.skills) ? turn.skills.map((s) => s.id) : [],
    ok: turn.ok === true,
  }
  return assignPresent(card, [
    ['turnId', turn.turnId],
    ['traceId', turn.traceId],
    ['profile', turn.profile],
    ['model', turn.timing?.model],
    ['reasoningMode', firstString(turn.reasoningMode, turn.jev?.reasoningMode)],
    ['toolsOffered', Array.isArray(turn.toolsOffered) ? turn.toolsOffered : null],
    ['error', turn.error ? String(turn.error).slice(0, 300) : null],
    ['rounds', turn.rounds],
    ['ms', turn.ms],
    ['intent', firstString(turn.jev?.intent, turn.intent)],
    ['appVersion', version],
  ])
}

/** Find the most recent prior assistant message's turnId in a thread. */
export function findPriorAssistantTurnId(conversation, excludeTurnId = null) {
  if (!Array.isArray(conversation)) return null
  const skip = trimId(excludeTurnId)
  for (let i = conversation.length - 1; i >= 0; i -= 1) {
    const row = conversation[i]
    const id = row?.role === 'assistant' ? trimId(row.turnId) : ''
    if (id && id !== skip) return id
  }
  return null
}

async function loadThreadConversation({ conversation, surfaceStore, userId, threadSurfaceId }) {
  if (Array.isArray(conversation)) return conversation
  if (!surfaceStore?.getConversation || !threadSurfaceId) return []
  return surfaceStore.getConversation(userId || 'local', threadSurfaceId).catch(() => [])
}

function targetTurnFromRow(turnId, row, currentTurn) {
  const fallback = currentTurn || {}
  return {
    turnId: firstString(row?.turnId, turnId),
    // Never leak the filing turn's traceId onto an earlier turn.
    traceId: firstString(row?.traceId),
    profile: firstString(row?.profile, fallback.profile),
    model: firstString(row?.timing?.model, fallback.model),
    promptVersion: firstString(row?.prompt),
    recentTools: Array.isArray(row?.tools) ? row.tools : [],
    recentErrors: row?.error ? [row.error] : [],
    context: turnContextCard(row, appVersion()),
    fromPriorTurn: true,
  }
}

function fallbackCurrentTurn(currentTurn) {
  const turn = currentTurn || {}
  return {
    turnId: firstString(turn.turnId),
    traceId: firstString(turn.traceId),
    profile: firstString(turn.profile),
    model: firstString(turn.model),
    promptVersion: firstString(turn.promptVersion),
    recentTools: null,
    recentErrors: null,
    context: null,
    fromPriorTurn: false,
  }
}

/**
 * Resolve which Em turn a chat-filed bug report or feedback rating points at.
 *
 * Defaults to the most recent prior assistant turn on this board/thread before
 * the filing turn (or an explicit `referencedTurnId` when provided), reading
 * its trace, model, profile, tools, and error from the turn journal. Falls
 * back to `currentTurn` only when no prior assistant turn exists.
 */
export async function resolveChatFeedbackTurn(options) {
  const opts = options || {}
  const explicit = trimId(opts.referencedTurnId)
  const currentTurnId = trimId(opts.currentTurn?.turnId)
  if (explicit && explicit === currentTurnId) return fallbackCurrentTurn(opts.currentTurn)
  const rows = explicit ? [] : await loadThreadConversation(opts)
  const targetTurnId = explicit || findPriorAssistantTurnId(rows, currentTurnId)
  if (!targetTurnId) return fallbackCurrentTurn(opts.currentTurn)
  const turnsFile = opts.vaultRoot ? turnJournalPath(opts.vaultRoot, { env: opts.env, platform: opts.platform }) : null
  const row = turnsFile ? await findTurnRow(turnsFile, targetTurnId) : null
  return targetTurnFromRow(targetTurnId, row, opts.currentTurn)
}
