import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { trigramSimilarity } from '../../server/agent-v2/memory/trigramSimilarity.js'
import { MAX_FEEDBACK_LINES, readFeedbackLogs } from '../../server/local-stubs/feedbackLogStore.js'
import { rotatedFiles } from '../lib/error-journal.js'
import { appDataPaths } from '../lib/paths.js'
import { listDreamNoteKeys, readDreamNote } from '../vault/dream-notes.js'
import { listMemory } from '../vault/memory.js'
import { machineTimeZone } from '../vault/schedules.js'
import { dueDays, dueWeeks, localDay } from './dream-days.js'
import { dreamingEnabled } from './experimental-settings.js'
import { isBoardEditTool } from './dream-sources.js'
import { explicitMemories, MEMORY_SECTION_CAPS } from './local-memory.js'
import { readSavedSkills } from './saved-skills.js'
import { readTurnJournal } from './turn-journal.js'
import { createVaultKv } from './vault-kv.js'

/**
 * Deterministic Stage-1 signal harvester for A6 dreaming.
 *
 * Purely local and read-only: makes no model calls, writes no vault or
 * app-data files, and sends nothing off the machine. Mines objective friction
 * turns, repeated multi-day workflows, memory/fact hygiene pressure, runtime
 * error fingerprints, and dreaming health from files A6 already maintains.
 */

export const DEFAULT_AUDIT_DAYS = 14
export const HIGH_ROUNDS_THRESHOLD = 8
export const SLOW_QUIET_MS = 30_000
export const REEDIT_WINDOW_MS = 30 * 60 * 1000
export const CORRECTION_WINDOW_MS = 10 * 60 * 1000
export const FEEDBACK_MATCH_WINDOW_MS = 5 * 60 * 1000
export const FACT_DUPLICATE_THRESHOLD = 0.72
export const STALE_REMINDER_DAYS = 14
export const COLLABORATOR_BUDGET_CHARS = MEMORY_SECTION_CAPS.collaborator
export const REMINDERS_BUDGET_CHARS = MEMORY_SECTION_CAPS.reminders

const DAY_MS = 86_400_000
const DREAM_STATE_KEY = 'dream:state'
const WORKFLOW_MIN_CHARS = 18
const WORKFLOW_MIN_TOKENS = 3
const WORKFLOW_SIMILARITY = 0.42
const MAX_FACT_COMPARE = 250

const INACTIVE_FACT_STATUS = new Set([
  'dismissed', 'archived', 'inactive', 'excluded', 'rejected', 'deleted', 'disabled', 'superseded',
])

// Proactive runtime helpers recorded in turn.corrections that are normal pre-work, not failure recoveries.
export const PROACTIVE_LOOP_STEPS = new Set([
  'skill_preload',
  'automatic_image_look',
  'automatic_visual_check',
])

const FRICTION_WEIGHTS = Object.freeze({
  thumbs_down: 5,
  turn_failed: 4,
  edits_missing: 4,
  user_stopped: 3,
  follow_up_correction: 3,
  loop_corrections: 2,
  glance_failed: 2,
  heavy_user_reedit: 2,
})

const HIGH_FRICTION_REASONS = new Set(['thumbs_down', 'turn_failed', 'user_stopped', 'edits_missing'])

const CORRECTION_PHRASE_RE = /^(no[,.!\s]|nope\b|actually[,\s]|wait[,\s]|undo\b|stop\b|don'?t\b|never\b|that'?s\s+(not|wrong)|not\s+what\s+i\b|wrong\b|too\s+(long|big|small|much|many|wordy|verbose|cramped))/i

const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'and', 'any', 'are', 'back', 'been', 'before',
  'being', 'both', 'but', 'can', 'could', 'did', 'does', 'doing', 'done', 'down',
  'each', 'even', 'few', 'for', 'from', 'get', 'give', 'going', 'good', 'got',
  'had', 'has', 'have', 'hello', 'help', 'here', 'hey', 'him', 'his', 'how',
  'into', 'its', 'just', 'keep', 'know', 'let', 'like', 'look', 'make', 'may',
  'more', 'most', 'much', 'need', 'new', 'not', 'now', 'off', 'okay', 'one',
  'only', 'other', 'our', 'out', 'over', 'please', 'put', 'really', 'right',
  'same', 'see', 'she', 'should', 'some', 'still', 'sure', 'take', 'tell',
  'than', 'thank', 'thanks', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'thing', 'things', 'think', 'this', 'those', 'through',
  'today', 'too', 'try', 'two', 'under', 'use', 'very', 'want', 'was', 'way',
  'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will',
  'with', 'would', 'yes', 'yesterday', 'yet', 'you', 'your',
])

function parseMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

function clampDays(days) {
  const n = Number(days)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_AUDIT_DAYS
  return Math.min(365, Math.floor(n))
}

function feedbackVerdictOf(row) {
  if (!row || typeof row !== 'object') return null
  if (row.verdict === 'up' || row.verdict === 'down' || row.verdict === 'cleared') return row.verdict
  if (row.reaction === 'up' || row.reaction === 'down') return row.on === false ? 'cleared' : row.reaction
  return null
}

function firstNonEmpty(...values) {
  return values.find((v) => v !== undefined && v !== null && v !== '') ?? null
}

function mergeFeedbackEntry(prev, row, id, verdict) {
  const base = prev || {}
  const turnId = firstNonEmpty(row.turnId, row.context?.turnId, base.turnId)
  const atMs = firstNonEmpty(parseMs(row.timestamp), parseMs(row.messageAt), base.atMs)
  const messageAtMs = firstNonEmpty(parseMs(row.messageAt), base.messageAtMs)
  return {
    messageId: id,
    verdict,
    surfaceId: String(firstNonEmpty(row.sessionId, base.surfaceId, 'home')),
    turnId,
    note: String(firstNonEmpty(row.note, base.note, '')).trim(),
    atMs,
    messageAtMs,
    at: firstNonEmpty(row.timestamp, base.at),
    context: firstNonEmpty(row.context, base.context),
  }
}

/**
 * Reduce chronological feedback.jsonl rows per messageId so a cleared 👎 is
 * dropped and a follow-up note enriches the existing rating without double-counting.
 */
export function resolveFeedbackRatings(rows = []) {
  const byMessage = new Map()
  let cleared = 0
  for (const row of rows) {
    const verdict = feedbackVerdictOf(row)
    const id = verdict ? String(row.messageId || row.id || '').trim() : ''
    if (!id) continue
    if (verdict === 'cleared') {
      if (byMessage.delete(id)) cleared += 1
      continue
    }
    byMessage.set(id, mergeFeedbackEntry(byMessage.get(id), row, id, verdict))
  }
  const active = [...byMessage.values()]
  return {
    active,
    thumbsUp: active.filter((item) => item.verdict === 'up').length,
    thumbsDown: active.filter((item) => item.verdict === 'down').length,
    cleared,
  }
}

function closestTurnIndex(turns, rating) {
  const targetMs = rating.messageAtMs ?? rating.atMs
  if (targetMs == null) return -1
  let best = -1
  let bestGap = FEEDBACK_MATCH_WINDOW_MS + 1
  for (let i = 0; i < turns.length; i += 1) {
    if (turns[i].surfaceId !== rating.surfaceId) continue
    const gap = Math.abs(turns[i]._atMs - targetMs)
    if (gap < bestGap) {
      best = i
      bestGap = gap
    }
  }
  return best
}

function matchFeedbackToTurns(turns, activeRatings) {
  const byTurnId = new Map()
  turns.forEach((turn, index) => {
    if (turn.turnId) byTurnId.set(turn.turnId, index)
  })
  const matchedByTurn = new Map()
  const unmatchedDown = []
  for (const rating of activeRatings) {
    const index = rating.turnId && byTurnId.has(rating.turnId)
      ? byTurnId.get(rating.turnId)
      : closestTurnIndex(turns, rating)
    if (index >= 0) matchedByTurn.set(index, rating)
    else if (rating.verdict === 'down') unmatchedDown.push(rating)
  }
  return { matchedByTurn, unmatchedDown }
}

function indexNextTurnBySurface(turns) {
  const lastBySurface = new Map()
  const nextTurn = new Array(turns.length).fill(null)
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const surface = turns[i].surfaceId
    if (lastBySurface.has(surface)) nextTurn[i] = turns[lastBySurface.get(surface)]
    lastBySurface.set(surface, i)
  }
  return nextTurn
}

function detectHeavyReedit(turn, nextTurn) {
  if (!nextTurn?.boardNote) return null
  if (!(turn.tools || []).some(isBoardEditTool)) return null
  const gap = nextTurn._atMs - turn._atMs
  if (gap < 0 || gap > REEDIT_WINDOW_MS) return null
  const removed = Number(nextTurn.boardNote.removed) || 0
  const edited = Number(nextTurn.boardNote.edited) || 0
  const moved = Number(nextTurn.boardNote.moved) || 0
  if (removed >= 2 || edited + removed + moved >= 4) return { removed, edited, moved }
  return null
}

function detectFollowUpCorrection(turn, nextTurn) {
  if (!nextTurn?.userPreview) return null
  const gap = nextTurn._atMs - turn._atMs
  if (gap < 0 || gap > CORRECTION_WINDOW_MS) return null
  return CORRECTION_PHRASE_RE.test(nextTurn.userPreview.trim()) ? nextTurn.userPreview : null
}

function steeringCorrectionsOf(turn) {
  const out = {}
  for (const [name, fires] of Object.entries(turn.corrections || {})) {
    if (!PROACTIVE_LOOP_STEPS.has(name) && fires > 0) out[name] = fires
  }
  return out
}

function pushCoreTurnReasons(turn, rating, reasons) {
  if (turn.ok === false) reasons.push('turn_failed')
  if (turn.stopped === true) reasons.push('user_stopped')
  if (rating?.verdict === 'down') reasons.push('thumbs_down')
  if (Number(turn.editsLanded?.missing) > 0) reasons.push('edits_missing')
  if (Object.keys(steeringCorrectionsOf(turn)).length > 0) reasons.push('loop_corrections')
  if (Number(turn.glance?.failed) > 0 || Number(turn.glance?.refused) > 0) reasons.push('glance_failed')
}

export function evaluateTurnFriction(turn, { rating = null, nextTurn = null } = {}) {
  const reasons = []
  pushCoreTurnReasons(turn, rating, reasons)
  const reedit = detectHeavyReedit(turn, nextTurn)
  if (reedit) reasons.push('heavy_user_reedit')
  const followUpPreview = detectFollowUpCorrection(turn, nextTurn)
  if (followUpPreview) reasons.push('follow_up_correction')
  const severity = reasons.reduce((sum, reason) => sum + (FRICTION_WEIGHTS[reason] || 1), 0)
  return {
    reasons,
    severity,
    reedit,
    followUpPreview,
    highRounds: Number(turn.rounds) >= HIGH_ROUNDS_THRESHOLD,
    slowQuiet: Number(turn.longestQuietMs) >= SLOW_QUIET_MS,
    steeringCorrections: steeringCorrectionsOf(turn),
    note: rating?.verdict === 'down' ? rating.note : '',
    verdict: rating?.verdict || null,
  }
}

function bumpMap(map, key, patch) {
  const prev = map.get(key) || { total: 0, friction: 0 }
  map.set(key, { total: prev.total + (patch.total || 0), friction: prev.friction + (patch.friction || 0) })
}

function rankRates(map, keyName, limit = 8) {
  return [...map.entries()]
    .filter(([, value]) => value.friction > 0)
    .map(([key, value]) => ({
      [keyName]: key,
      frictionTurns: value.friction,
      totalTurns: value.total,
      frictionRate: value.total ? Math.round((value.friction / value.total) * 1000) / 1000 : 0,
    }))
    .sort((a, b) => b.frictionTurns - a.frictionTurns || b.frictionRate - a.frictionRate)
    .slice(0, limit)
}

function compactFrictionTurn(item) {
  const { turn, evalResult, day } = item
  return {
    at: turn.at,
    day,
    surfaceId: turn.surfaceId,
    ...(turn.turnId ? { turnId: turn.turnId } : {}),
    ...(turn.traceId ? { traceId: turn.traceId } : {}),
    profile: turn.profile || 'unknown',
    reasons: evalResult.reasons,
    severity: evalResult.severity,
    rounds: turn.rounds ?? null,
    ms: turn.ms ?? null,
    tools: turn.tools || [],
    ...(turn.corrections && Object.keys(turn.corrections).length ? { corrections: turn.corrections } : {}),
    ...(turn.error ? { error: turn.error } : {}),
    userPreview: turn.userPreview || '',
    ...(evalResult.note ? { note: evalResult.note } : {}),
    ...(evalResult.followUpPreview ? { followUpPreview: evalResult.followUpPreview } : {}),
    ...(evalResult.reedit ? { reedit: evalResult.reedit } : {}),
  }
}

function bumpProfile(byProfile, item) {
  const profile = item.turn.profile || 'unknown'
  if (!byProfile[profile]) byProfile[profile] = { turns: 0, frictionTurns: 0, thumbsUp: 0, thumbsDown: 0 }
  byProfile[profile].turns += 1
  if (item.evalResult.reasons.length) byProfile[profile].frictionTurns += 1
  if (item.evalResult.verdict === 'up') byProfile[profile].thumbsUp += 1
  if (item.evalResult.verdict === 'down') byProfile[profile].thumbsDown += 1
}

function recordTurnAggregates(item, state) {
  const hasFriction = item.evalResult.reasons.length > 0
  if (hasFriction) state.frictionCount += 1
  for (const reason of item.evalResult.reasons) {
    state.countsByReason[reason] = (state.countsByReason[reason] || 0) + 1
  }
  for (const [name, fires] of Object.entries(item.evalResult.steeringCorrections || {})) {
    const prev = state.corrections.get(name) || { name, fires: 0, turns: 0 }
    state.corrections.set(name, { name, fires: prev.fires + fires, turns: prev.turns + 1 })
  }
  for (const tool of item.turn.tools || []) bumpMap(state.tools, tool, { total: 1, friction: hasFriction ? 1 : 0 })
  for (const skill of item.turn.skills || []) {
    if (skill?.id) bumpMap(state.skills, skill.id, { total: 1, friction: hasFriction ? 1 : 0 })
  }
  bumpProfile(state.byProfile, item)
}

function percentile(sorted, p) {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p))
  return sorted[idx]
}

function summarizePerformance(evaluated) {
  const durations = evaluated.map((item) => item.turn.ms).filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b)
  const highRoundTurns = evaluated.filter((item) => item.evalResult.highRounds).length
  const slowQuietTurns = evaluated.filter((item) => item.evalResult.slowQuiet).length
  return {
    highRoundTurns,
    slowQuietTurns,
    p50Ms: percentile(durations, 0.5),
    p90Ms: percentile(durations, 0.9),
    maxMs: durations.length ? durations[durations.length - 1] : null,
  }
}

function aggregateFriction(evaluated, unmatchedDown) {
  const state = {
    frictionCount: 0,
    countsByReason: {},
    corrections: new Map(),
    tools: new Map(),
    skills: new Map(),
    byProfile: {},
  }
  for (const item of evaluated) recordTurnAggregates(item, state)
  if (unmatchedDown.length) {
    state.countsByReason.thumbs_down = (state.countsByReason.thumbs_down || 0) + unmatchedDown.length
  }
  const topTurns = evaluated
    .filter((item) => item.evalResult.reasons.length > 0)
    .sort((a, b) => b.evalResult.severity - a.evalResult.severity || b.turn._atMs - a.turn._atMs)
    .slice(0, 15)
    .map(compactFrictionTurn)

  return {
    frictionTurns: state.frictionCount,
    frictionRate: evaluated.length ? Math.round((state.frictionCount / evaluated.length) * 1000) / 1000 : 0,
    countsByReason: state.countsByReason,
    topCorrections: [...state.corrections.values()].sort((a, b) => b.fires - a.fires).slice(0, 10),
    topFrictionTools: rankRates(state.tools, 'tool'),
    topFrictionSkills: rankRates(state.skills, 'id'),
    byProfile: state.byProfile,
    topTurns,
    unmatchedDown: unmatchedDown.map((item) => ({
      at: item.at,
      surfaceId: item.surfaceId,
      ...(item.turnId ? { turnId: item.turnId } : {}),
      note: item.note,
    })),
  }
}

function stemToken(token) {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3)
  if (token.length > 4 && /(s|x|z|ch|sh)es$/.test(token)) return token.slice(0, -2)
  if (token.length > 3 && token.endsWith('s') && !/(ss|us|is)$/.test(token)) return token.slice(0, -1)
  return token
}

export function extractWorkflowTokens(text) {
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z\s-]/g, ' ')
  const tokens = new Set()
  for (const raw of cleaned.split(/\s+/)) {
    const word = raw.replace(/^-+|-+$/g, '')
    if (word.length < 3 || STOPWORDS.has(word)) continue
    const stemmed = stemToken(word)
    if (stemmed.length >= 3 && !STOPWORDS.has(stemmed)) tokens.add(stemmed)
  }
  return [...tokens]
}

function workflowSimilarity(a, b) {
  let shared = 0
  for (const token of a.tokenSet) {
    if (b.tokenSet.has(token)) shared += 1
  }
  const union = a.tokenSet.size + b.tokenSet.size - shared
  const jaccard = union > 0 ? shared / union : 0
  if (shared >= 3 && jaccard >= 0.35) return Math.max(jaccard, WORKFLOW_SIMILARITY)
  const tri = trigramSimilarity(a.normalized, b.normalized)
  return Math.max(jaccard, tri * 0.85)
}

function matchingExistingSkill(clusterTokens, existingSkills) {
  for (const skill of existingSkills) {
    const skillTokens = new Set(extractWorkflowTokens(`${skill.name} ${skill.description || ''}`))
    let hits = 0
    for (const token of clusterTokens) {
      if (skillTokens.has(token)) hits += 1
    }
    if (hits >= 2) return skill.name
  }
  return null
}

function summarizeCluster(cluster, existingSkills) {
  const freq = new Map()
  const tools = new Set()
  const skills = new Set()
  const days = new Set()
  for (const entry of cluster) {
    days.add(entry.day)
    for (const token of entry.tokens) freq.set(token, (freq.get(token) || 0) + 1)
    for (const tool of entry.tools) tools.add(tool)
    for (const skill of entry.skills) skills.add(skill)
  }
  const topTokens = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t)
  const existingSkill = matchingExistingSkill(topTokens, existingSkills)
  return {
    label: topTokens.join(' '),
    count: cluster.length,
    distinctDays: days.size,
    days: [...days].sort(),
    toolsUsed: [...tools].slice(0, 6),
    skillsLoaded: [...skills],
    ...(existingSkill ? { existingSkill } : {}),
    samples: cluster.slice(-3).map((entry) => entry.preview),
  }
}

export function mineWorkflowCandidates(evaluated, existingSkills = []) {
  const eligible = []
  for (const item of evaluated) {
    if (item.turn.ok !== true) continue
    if (item.evalResult.reasons.some((reason) => HIGH_FRICTION_REASONS.has(reason))) continue
    const preview = String(item.turn.userPreview || '').trim()
    if (preview.length < WORKFLOW_MIN_CHARS) continue
    const tokens = extractWorkflowTokens(preview)
    if (tokens.length < WORKFLOW_MIN_TOKENS) continue
    eligible.push({
      day: item.day,
      preview,
      tokens,
      tokenSet: new Set(tokens),
      normalized: tokens.join(' '),
      tools: item.turn.tools || [],
      skills: (item.turn.skills || []).map((s) => s.id).filter(Boolean),
    })
  }

  const clusters = []
  for (const entry of eligible) {
    const match = clusters.find((cluster) => workflowSimilarity(cluster[0], entry) >= WORKFLOW_SIMILARITY)
    if (match) match.push(entry)
    else clusters.push([entry])
  }

  return clusters
    .map((cluster) => summarizeCluster(cluster, existingSkills))
    .filter((cluster) => cluster.distinctDays >= 2)
    .sort((a, b) => b.distinctDays - a.distinctDays || b.count - a.count)
    .slice(0, 8)
}

function factText(fact) {
  return String(fact?.content ?? fact?.text ?? '').replace(/\s+/g, ' ').trim()
}

function findDuplicateFacts(activeFacts) {
  const sample = activeFacts.slice(-MAX_FACT_COMPARE)
  const pairs = []
  for (let i = 0; i < sample.length; i += 1) {
    const aText = factText(sample[i])
    if (!aText) continue
    for (let j = i + 1; j < sample.length; j += 1) {
      const bText = factText(sample[j])
      if (!bText) continue
      const score = trigramSimilarity(aText, bText)
      if (score < FACT_DUPLICATE_THRESHOLD) continue
      pairs.push({
        similarity: Math.round(score * 100) / 100,
        a: { id: sample[i].id || null, type: sample[i].type || null, text: aText.slice(0, 120) },
        b: { id: sample[j].id || null, type: sample[j].type || null, text: bText.slice(0, 120) },
      })
    }
  }
  return pairs.sort((a, b) => b.similarity - a.similarity).slice(0, 10)
}

function estimatePromptChars(facts, withPrefix) {
  return facts.reduce((total, fact) => {
    const prefix = withPrefix && ['preference', 'goal'].includes(fact.type) ? 12 : 0
    return total + Math.min(200, factText(fact).length) + prefix + 3
  }, 0)
}

function countTruncated(facts, budget, withPrefix) {
  let used = 0
  let kept = 0
  for (const fact of facts) {
    const prefix = withPrefix && ['preference', 'goal'].includes(fact.type) ? 12 : 0
    const len = Math.min(200, factText(fact).length) + prefix + 3
    if (used + len > budget) {
      if (kept === 0) kept = 1
      break
    }
    used += len
    kept += 1
  }
  return Math.max(0, facts.length - kept)
}

export function analyzeFactHygiene(facts = [], nowMs = Date.now()) {
  const active = facts.filter((fact) => fact && !INACTIVE_FACT_STATUS.has(String(fact.status || 'active').toLowerCase()))
  const explicit = explicitMemories(facts)
  const reminders = active.filter((fact) => fact.type === 'reminder' && !fact.executed)
  const legacyInferred = active.filter((fact) => String(fact.source || '').toLowerCase() === 'turn_processor').length
  const staleCutoff = nowMs - STALE_REMINDER_DAYS * DAY_MS
  const staleReminders = reminders
    .filter((fact) => {
      const created = parseMs(fact.createdAt)
      return created != null && created < staleCutoff
    })
    .map((fact) => ({
      id: fact.id || null,
      createdAt: fact.createdAt,
      ageDays: Math.floor((nowMs - parseMs(fact.createdAt)) / DAY_MS),
      text: factText(fact).slice(0, 120),
    }))
    .slice(0, 10)

  const collaboratorChars = estimatePromptChars(explicit, true)
  const remindersChars = estimatePromptChars(reminders.slice(0, 5), false)
  return {
    totalRows: facts.length,
    activeCount: active.length,
    activeExplicit: explicit.length,
    activeReminders: reminders.length,
    legacyInferred,
    collaboratorChars,
    collaboratorBudget: COLLABORATOR_BUDGET_CHARS,
    collaboratorOverBudget: collaboratorChars > COLLABORATOR_BUDGET_CHARS,
    collaboratorDroppedFacts: countTruncated(explicit, COLLABORATOR_BUDGET_CHARS, true),
    remindersChars,
    remindersBudget: REMINDERS_BUDGET_CHARS,
    remindersOverBudget: remindersChars > REMINDERS_BUDGET_CHARS,
    duplicatePairs: findDuplicateFacts(active),
    staleReminders,
  }
}

function parseErrorRow(line, cutoffMs) {
  if (!line.trim()) return null
  let row
  try { row = JSON.parse(line) } catch { return null }
  const atMs = parseMs(row.at)
  return atMs != null && atMs >= cutoffMs ? { row, atMs } : null
}

function recordErrorRow(grouped, row, atMs) {
  const type = row.type || 'Error'
  const message = String(row.message || '').slice(0, 160)
  const fp = String(row.fingerprint || `${type}:${message}`)
  const prev = grouped.get(fp)
  const newer = !prev || atMs > prev._lastMs
  grouped.set(fp, {
    fingerprint: fp,
    count: (prev?.count || 0) + 1,
    type,
    message,
    source: row.source || null,
    lastAt: newer ? row.at : prev.lastAt,
    _lastMs: newer ? atMs : prev._lastMs,
  })
}

async function readRecentErrors(vaultRoot, ctx, cutoffMs) {
  const files = rotatedFiles(appDataPaths(vaultRoot, ctx.env, ctx.platform).errors)
  const grouped = new Map()
  let total = 0
  for (const file of files) {
    if (!existsSync(file)) continue
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const line of text.split(/\r?\n/)) {
      const parsed = parseErrorRow(line, cutoffMs)
      if (!parsed) continue
      total += 1
      recordErrorRow(grouped, parsed.row, parsed.atMs)
    }
  }
  const top = [...grouped.values()]
    .sort((a, b) => b.count - a.count || b._lastMs - a._lastMs)
    .slice(0, 5)
    .map(({ _lastMs, ...rest }) => rest)
  return { total, uniqueFingerprints: grouped.size, top }
}

async function countLocalTraces(vaultRoot, ctx) {
  const dir = appDataPaths(vaultRoot, ctx.env, ctx.platform).traces
  if (!existsSync(dir)) return 0
  const entries = await readdir(dir).catch(() => [])
  return entries.filter((name) => name.endsWith('.json')).length
}

function summarizeDreamRuns(rows) {
  const dreamRows = rows.filter((row) => row?.kind === 'dream')
  const summary = {
    runs: dreamRows.length,
    ok: 0,
    empty: 0,
    kept: 0,
    failed: 0,
    totalCostUsd: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
  }
  for (const row of dreamRows) {
    if (row.status in summary) summary[row.status] += 1
    if (Number.isFinite(row.costUsd)) summary.totalCostUsd += row.costUsd
    if (Number.isFinite(row.promptTokens)) summary.totalPromptTokens += row.promptTokens
    if (Number.isFinite(row.completionTokens)) summary.totalCompletionTokens += row.completionTokens
  }
  summary.totalCostUsd = Math.round(summary.totalCostUsd * 1_000_000) / 1_000_000
  const recentRuns = dreamRows.slice(-10).reverse().map((row) => ({
    at: row.at,
    scope: row.scope,
    key: row.key,
    status: row.status,
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.final ? { final: true } : {}),
    sources: row.sources ?? 0,
    chars: row.chars ?? 0,
    ms: row.ms ?? null,
    costUsd: row.costUsd ?? null,
  }))
  return { summary, recentRuns }
}

function bucketDreamState(bucket = {}) {
  const failed = []
  const gaveUp = []
  for (const [key, entry] of Object.entries(bucket)) {
    if (entry?.status === 'failed') failed.push({ key, reason: entry.reason || null, failures: entry.failures || 1 })
    if (entry?.status === 'gave-up') gaveUp.push({ key, reason: entry.reason || null, failures: entry.failures || 2 })
  }
  return { failed, gaveUp }
}

async function countEditedNotes(vaultRoot, keys) {
  let edited = 0
  for (const key of keys) {
    const note = await readDreamNote(vaultRoot, key).catch(() => null)
    if (note?.edited) edited += 1
  }
  return edited
}

function normalizeDreamState(raw) {
  if (!raw || typeof raw !== 'object') return { days: {}, weeks: {} }
  return { days: raw.days || {}, weeks: raw.weeks || {} }
}

/**
 * Current dreaming health & schedule state for a vault (read-only).
 */
export async function inspectDreamStatus({
  vaultRoot,
  ctx = {},
  now = new Date(),
  timeZone = ctx.timeZone || machineTimeZone(),
  journal = null,
} = {}) {
  const env = ctx.env || process.env
  const kv = createVaultKv(vaultRoot, ctx)
  const [enabled, stateRaw, noteKeys, rows, tracesAvailable] = await Promise.all([
    dreamingEnabled(vaultRoot, ctx),
    kv.get(DREAM_STATE_KEY).catch(() => null),
    listDreamNoteKeys(vaultRoot).catch(() => ({ days: [], weeks: [] })),
    journal ? Promise.resolve(journal) : readTurnJournal(vaultRoot, ctx).catch(() => []),
    countLocalTraces(vaultRoot, ctx),
  ])
  const state = normalizeDreamState(stateRaw)
  const [editedDays, editedWeeks] = await Promise.all([
    countEditedNotes(vaultRoot, noteKeys.days),
    countEditedNotes(vaultRoot, noteKeys.weeks),
  ])
  const { summary: spend, recentRuns } = summarizeDreamRuns(rows)
  const dayState = bucketDreamState(state.days)
  const weekState = bucketDreamState(state.weeks)
  return {
    enabled,
    modelOverride: String(env.A6_DREAM_MODEL || '').trim() || null,
    timeZone,
    notes: {
      days: noteKeys.days.length,
      weeks: noteKeys.weeks.length,
      editedDays,
      editedWeeks,
      latestDay: noteKeys.days.at(-1) || null,
      latestWeek: noteKeys.weeks.at(-1) || null,
    },
    due: {
      days: dueDays({ now, timeZone, state, existingNotes: new Set(noteKeys.days) }),
      weeks: dueWeeks({ now, timeZone, state, existingNotes: new Set(noteKeys.weeks) }),
    },
    state: {
      failedDays: dayState.failed,
      gaveUpDays: dayState.gaveUp,
      failedWeeks: weekState.failed,
      gaveUpWeeks: weekState.gaveUp,
    },
    spend,
    recentRuns,
    tracesAvailable,
  }
}

function positiveTurns(evaluated) {
  return evaluated
    .filter((item) => item.evalResult.verdict === 'up')
    .slice(-8)
    .reverse()
    .map((item) => ({
      day: item.day,
      surfaceId: item.turn.surfaceId,
      userPreview: item.turn.userPreview || '',
      tools: item.turn.tools || [],
    }))
}

/**
 * Run the full deterministic Stage-1 signal audit over a vault's local journals,
 * feedback, errors, facts, skills, and dreaming state.
 */
export async function harvestDreamSignals({
  vaultRoot,
  ctx = {},
  days = DEFAULT_AUDIT_DAYS,
  now = new Date(),
  timeZone = ctx.timeZone || machineTimeZone(),
} = {}) {
  const windowDays = clampDays(days)
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowMs = nowDate.getTime()
  const cutoffMs = nowMs - windowDays * DAY_MS
  const feedbackPath = appDataPaths(vaultRoot, ctx.env, ctx.platform).feedback

  const [journal, feedbackRows, facts, savedSkills, errors] = await Promise.all([
    readTurnJournal(vaultRoot, ctx).catch(() => []),
    readFeedbackLogs({ path: feedbackPath, limit: MAX_FEEDBACK_LINES }).catch(() => []),
    listMemory(vaultRoot, 'facts').catch(() => []),
    readSavedSkills(vaultRoot).catch(() => []),
    readRecentErrors(vaultRoot, ctx, cutoffMs),
  ])
  const dreaming = await inspectDreamStatus({ vaultRoot, ctx, now: nowDate, timeZone, journal })

  const turns = journal
    .filter((row) => !row?.kind && row?.at)
    .map((row) => ({ ...row, surfaceId: String(row.surfaceId || 'home'), _atMs: parseMs(row.at) }))
    .filter((row) => row._atMs != null && row._atMs >= cutoffMs)
    .sort((a, b) => a._atMs - b._atMs)

  const allRatings = resolveFeedbackRatings(feedbackRows)
  const activeInWindow = allRatings.active.filter((item) => {
    const atMs = item.atMs ?? item.messageAtMs
    return atMs == null || atMs >= cutoffMs
  })
  const ratings = {
    active: activeInWindow,
    thumbsUp: activeInWindow.filter((item) => item.verdict === 'up').length,
    thumbsDown: activeInWindow.filter((item) => item.verdict === 'down').length,
  }
  const { matchedByTurn, unmatchedDown } = matchFeedbackToTurns(turns, ratings.active)
  const nextBySurface = indexNextTurnBySurface(turns)

  const evaluated = turns.map((turn, index) => ({
    turn,
    day: localDay(new Date(turn._atMs), timeZone),
    evalResult: evaluateTurnFriction(turn, { rating: matchedByTurn.get(index) || null, nextTurn: nextBySurface[index] }),
  }))

  const friction = aggregateFriction(evaluated, unmatchedDown)
  const performance = summarizePerformance(evaluated)
  const workflows = mineWorkflowCandidates(evaluated, savedSkills)
  const factHygiene = analyzeFactHygiene(facts, nowMs)
  const activeDays = new Set(evaluated.map((item) => item.day)).size
  const boardEditTurns = evaluated.filter((item) => (item.turn.tools || []).some(isBoardEditTool)).length

  return {
    version: 1,
    generatedAt: nowDate.toISOString(),
    window: {
      days: windowDays,
      from: localDay(new Date(cutoffMs), timeZone),
      to: localDay(nowDate, timeZone),
      timeZone,
    },
    summary: {
      turns: evaluated.length,
      activeDays,
      boardEditTurns,
      frictionTurns: friction.frictionTurns,
      frictionRate: friction.frictionRate,
      thumbsUp: ratings.thumbsUp,
      thumbsDown: ratings.thumbsDown,
      errors: errors.total,
      savedSkills: savedSkills.length,
      workflowCandidates: workflows.length,
    },
    friction,
    positive: { topTurns: positiveTurns(evaluated) },
    performance,
    workflows,
    factHygiene,
    errors,
    dreaming,
  }
}
