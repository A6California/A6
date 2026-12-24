/**
 * Reactions on Em chat messages, from the hover row in the sidebar.
 *
 *   POST /api/muse/reaction
 *     { surfaceId, role, content, at?, reaction, on, note? }
 *
 * The reaction is saved on the message's row in the vault thread
 * (threads/<surfaceId>.jsonl), so it survives a reload and a rebuild.
 * Reactions on Em's replies also go to the local feedback log in app-data:
 * 👍 / 👎 as a rating, the other four as a mood signal only.
 */
import { createSurfaceStore } from '../../server/agent-v2/index.js'
import { appendFeedbackLog } from '../../server/local-stubs/feedbackLogStore.js'
import { appDataPaths } from '../lib/paths.js'
import { createVaultKv } from './vault-kv.js'
import { isUserReaction, messageAt, normalizeReactions, ratingOf, toggleReaction } from '../../shared/museReactions.js'
import { readJsonBody } from './request.js'
import { findTurnRow } from './turn-journal.js'
import { onFeedbackLogged } from './feedback-report.js'
import { packageInfo } from '../lib/package-info.js'

const NOTE_MAX = 500

function appVersion() {
  try { return packageInfo().version || null } catch { return null }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Which saved row the panel means. Rows are matched by role and text; when
 * the same text appears twice, the one closest in time wins, else the latest.
 */
export function findMessageRow(conversation, { role, content, at } = {}) {
  const rows = Array.isArray(conversation) ? conversation : []
  const text = String(content || '').trim()
  if (!text || (role !== 'user' && role !== 'assistant')) return -1
  const hits = []
  rows.forEach((row, index) => {
    if (row?.role === role && String(row?.content || '').trim() === text) hits.push(index)
  })
  if (!hits.length) return -1
  const wanted = Number(at)
  if (hits.length === 1 || !Number.isFinite(wanted) || wanted <= 0) return hits[hits.length - 1]
  let best = hits[hits.length - 1]
  let bestGap = Infinity
  for (const index of hits) {
    const t = messageAt(rows[index])
    if (!t) continue
    const gap = Math.abs(t - wanted)
    if (gap < bestGap) { best = index; bestGap = gap }
  }
  return best
}

/** Set one reaction on or off. `on` is explicit so a retried request is harmless. */
export function setReaction(reactions, id, on, by = 'user') {
  const list = normalizeReactions(reactions)
  const has = list.some((r) => r.id === id && r.by === by)
  if (Boolean(on) === has) return list
  return toggleReaction(list, id, by)
}

/**
 * The context card a 👎 carries: what the turn behind the reply was, taken
 * from its journal row. Names, ids and counts only — the same kind of fields
 * the journal already holds; never chat text or board content.
 */
export function feedbackContext(turn, { version = null } = {}) {
  if (!turn || typeof turn !== 'object') return version ? { appVersion: version } : null
  return {
    ...(turn.turnId ? { turnId: turn.turnId } : {}),
    ...(turn.traceId ? { traceId: turn.traceId } : {}),
    turnAt: turn.at || null,
    ...(turn.profile ? { profile: turn.profile } : {}),
    ...(turn.timing?.model ? { model: turn.timing.model } : {}),
    ...(turn.reasoningMode || turn.jev?.reasoningMode ? { reasoningMode: turn.reasoningMode || turn.jev.reasoningMode } : {}),
    toolsCalled: Array.isArray(turn.tools) ? turn.tools : [],
    ...(Array.isArray(turn.toolsOffered) ? { toolsOffered: turn.toolsOffered } : {}),
    skills: Array.isArray(turn.skills) ? turn.skills.map((s) => s.id) : [],
    ok: turn.ok === true,
    ...(turn.error ? { error: String(turn.error).slice(0, 300) } : {}),
    ...(turn.rounds != null ? { rounds: turn.rounds } : {}),
    ...(turn.ms != null ? { ms: turn.ms } : {}),
    ...(turn.jev?.intent || turn.intent ? { intent: turn.jev?.intent || turn.intent } : {}),
    ...(version ? { appVersion: version } : {}),
  }
}

/**
 * The prompt the reply's turn read, from its journal stamp. A turn from before stamps names only its
 * profile: today's file may not be the one it read, so its hash would be a guess.
 */
export function promptVersionOf(turn) {
  if (typeof turn?.prompt === 'string' && turn.prompt) return turn.prompt
  return turn?.profile ? `em-${turn.profile}-unstamped` : 'em-unknown'
}

function feedbackEntry({ surfaceId, row, index, reaction, on, note, context = null, promptVersion = 'em-unknown' }) {
  const rating = ratingOf(reaction)
  const at = messageAt(row)
  return {
    sessionId: String(surfaceId).slice(0, 200),
    promptVersion,
    messageId: `msg-${surfaceId}-${at || `row${index}`}`.slice(0, 240),
    kind: rating ? 'rating' : 'reaction',
    ...(rating ? { verdict: on ? rating : 'cleared' } : {}),
    reaction,
    on: Boolean(on),
    ...(note ? { note } : {}),
    source: 'panel',
    agentType: 'home',
    ...(at ? { messageAt: at } : {}),
    ...(row.turnId ? { turnId: row.turnId } : {}),
    ...(context ? { context } : {}),
    outputPreview: String(row.content || '').slice(0, 600),
  }
}

/**
 * Save a reaction on a row and, for Em's replies, log it locally.
 * @returns {Promise<{ ok: boolean, status?: number, error?: string, reactions?: Array, at?: number }>}
 */
export async function reactToMessage({ store, userId = 'local', surfaceId, role, content, at, reaction, on = true, note = '', feedbackPath, turnsPath = null }) {
  if (!surfaceId) return { ok: false, status: 400, error: 'surfaceId required' }
  if (!isUserReaction(reaction)) return { ok: false, status: 400, error: 'unknown reaction' }
  // People react to Em's replies; Em's own reactions come from the turn itself.
  if (role !== 'assistant') return { ok: false, status: 400, error: 'reactions go on Em replies' }
  const cleanNote = String(note || '').trim().slice(0, NOTE_MAX)
  if (cleanNote && reaction !== 'down') return { ok: false, status: 400, error: 'a note goes with 👎 only' }

  const surface = await store.getSurface(userId, surfaceId)
  const conversation = Array.isArray(surface.conversation) ? [...surface.conversation] : []
  const index = findMessageRow(conversation, { role, content, at })
  if (index < 0) return { ok: false, status: 404, error: 'message not found' }

  const row = conversation[index]
  const before = normalizeReactions(row.reactions)
  const next = setReaction(before, reaction, on)
  const changed = JSON.stringify(before) !== JSON.stringify(next)
  if (changed) {
    const { reactions: _drop, ...rest } = row
    conversation[index] = next.length ? { ...rest, reactions: next } : rest
    await store.saveSurface(userId, surfaceId, { ...surface, conversation })
  }

  let feedback = null
  // A rating that was replaced (👍 → 👎) is logged as cleared first.
  if (feedbackPath) {
    const entries = []
    // A 👎 carries its turn's context card, so whoever reads it starts from the evidence.
    const turn = turnsPath && row.turnId ? await findTurnRow(turnsPath, row.turnId) : null
    const promptVersion = promptVersionOf(turn)
    const context = reaction === 'down' && on ? feedbackContext(turn, { version: appVersion() }) : null
    if (changed) {
      for (const old of before) {
        if (old.by === 'user' && !next.some((r) => r.id === old.id && r.by === 'user')) {
          entries.push(feedbackEntry({ surfaceId, row, index, reaction: old.id, on: false, promptVersion }))
        }
      }
      for (const fresh of next) {
        if (fresh.by === 'user' && !before.some((r) => r.id === fresh.id && r.by === 'user')) {
          entries.push(feedbackEntry({ surfaceId, row, index, reaction: fresh.id, on: true, note: cleanNote, context: fresh.id === 'down' ? context : null, promptVersion }))
        }
      }
    } else if (cleanNote && on) {
      // The note after 👎 arrives as its own request.
      entries.push(feedbackEntry({ surfaceId, row, index, reaction, on: true, note: cleanNote, context, promptVersion }))
    }
    for (const entry of entries) {
      await appendFeedbackLog(entry, { userId, path: feedbackPath }).catch(() => null)
    }
    // What happened to a 👎, for the beta tester report (feedback-report.js).
    const down = entries.find((entry) => entry.reaction === 'down')
    if (down) {
      feedback = {
        messageId: down.messageId,
        surfaceId,
        event: !down.on ? 'cleared' : down.note ? 'note' : 'down',
        note: down.note || '',
        context: down.context || null,
      }
    }
  }

  return { ok: true, reactions: next, ...(messageAt(row) ? { at: messageAt(row) } : {}), ...(feedback ? { feedback } : {}) }
}

export async function handleReactionApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method !== 'POST' || url.pathname !== '/api/muse/reaction') return false
  const body = await readJsonBody(req)
  const store = createSurfaceStore(createVaultKv(vaultRoot, ctx))
  const result = await reactToMessage({
    store,
    userId: String(body.userId || 'local').trim() || 'local',
    surfaceId: String(body.surfaceId || '').trim(),
    role: body.role,
    content: body.content,
    at: body.at,
    reaction: body.reaction,
    on: body.on !== false,
    note: body.note,
    feedbackPath: appDataPaths(vaultRoot, ctx.env, ctx.platform).feedback,
    turnsPath: appDataPaths(vaultRoot, ctx.env, ctx.platform).turns,
  })
  if (!result.ok) {
    sendJson(res, result.status || 400, { error: result.error })
    return true
  }
  const { feedback, ...answer } = result
  sendJson(res, 200, answer)
  // After the answer: a beta tester's 👎 may become a report. Never blocks or fails the reaction.
  if (feedback) {
    const filing = onFeedbackLogged(vaultRoot, feedback, ctx).then((entry) => { if (entry) ctx.onFeedbackReport?.(entry) }).catch(() => null)
    ctx.feedbackReportPending?.(filing)
  }
  return true
}
