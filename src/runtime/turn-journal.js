import { existsSync } from 'node:fs'
import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { appDataPaths } from '../lib/paths.js'
import { writeJsonl } from '../vault/memory.js'
import { compactTiming } from './turn-timing.js'

export const USER_PREVIEW_MAX = 160
export const MAX_TURN_JOURNAL_LINES = 2000
const JEV_STATUSES = new Set(['skipped', 'late', 'upgrade', 'keep', 'abstain', 'invalid', 'error', 'hard-gate', 'missing', 'shadow'])
const EFFORTS = new Set(['fast', 'deliberate', 'deep_research'])
const MODEL_EFFORTS = new Set(['low', 'medium', 'high'])
const BOARDS = new Set(['none', 'look', 'change'])
const INTENTS = new Set(['informational', 'mutation', 'repair', 'confirmation', 'meta_tool_choice'])
const POSTURES = new Set(['orienting', 'exploring', 'shaping', 'committing', 'unclear'])
const MOVEMENTS = new Set(['none', 'light', 'active'])
const NOD_STATUSES = new Set(['shown', 'retracted', 'discarded', 'fallback', 'off'])
const NOD_SOURCES = new Set(['model', 'fixed'])
const SKILL_ID_RE = /^[a-z0-9-]{1,40}$/
const PROFILE_ID_RE = /^[a-z0-9-]{1,24}$/
const PROMPT_STAMP_RE = /^[a-z0-9.-]{1,60}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/
const MAX_TOOLS_OFFERED = 80

/** A random id (turn or trace), or null. Never anything a person wrote. */
function compactUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value) ? value.toLowerCase() : null
}

/** Tool names Em was offered this turn: names only, deduplicated, capped. */
function compactToolNames(names) {
  if (!Array.isArray(names)) return []
  return [...new Set(names.filter((name) => typeof name === 'string' && TOOL_NAME_RE.test(name)))].slice(0, MAX_TOOLS_OFFERED)
}

const SKILL_LOAD_BY = new Set(['runtime', 'nudge', 'model'])
const MAX_SKILL_LOADS = 8

/** Skills the turn loaded and who chose each. Built-in ids or 'user', never a user skill's name. */
function compactSkillLoads(loads) {
  if (!Array.isArray(loads)) return []
  return loads
    .filter((load) => load && SKILL_ID_RE.test(String(load.id || '')) && SKILL_LOAD_BY.has(load.by))
    .slice(0, MAX_SKILL_LOADS)
    .map((load) => ({ id: String(load.id), by: load.by }))
}

const CORRECTION_NAME_RE = /^[a-z][a-z0-9_]{1,47}$/
const MAX_CORRECTIONS = 40

/**
 * How often each loop correction fired this turn (server/agent-v2/loop.js,
 * CORRECTION_NAMES): name → count. Names and whole counts above zero only.
 * {} is a turn the loop counted in which none fired; null is a turn with no
 * counts (it failed before the loop returned, or the loop did not count yet).
 */
export function compactCorrections(corrections) {
  if (!corrections || typeof corrections !== 'object' || Array.isArray(corrections)) return null
  const kept = Object.entries(corrections)
    .filter(([name, fires]) => CORRECTION_NAME_RE.test(name) && Number.isInteger(fires) && fires > 0)
    .slice(0, MAX_CORRECTIONS)
  return Object.fromEntries(kept)
}

/** The journal row's `corrections` field, or nothing when the turn has no counts. */
function correctionsField(corrections) {
  const fires = compactCorrections(corrections)
  return fires ? { corrections: fires } : {}
}

function compactMs(value) {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function compactConfidence(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? Math.round(value * 1000) / 1000
    : null
}

const PROBABILITY_LABELS = {
  effort: EFFORTS,
  board: BOARDS,
  posture: POSTURES,
  movement: MOVEMENTS,
  intent: INTENTS,
}

/** Per-question label → probability, known labels only, 2 decimals. Null when nothing usable. */
function compactProbabilities(value) {
  if (!value || typeof value !== 'object') return null
  const out = {}
  for (const [question, labels] of Object.entries(PROBABILITY_LABELS)) {
    const split = value[question]
    if (!split || typeof split !== 'object') continue
    const kept = {}
    for (const [label, p] of Object.entries(split)) {
      if (!labels.has(label) || typeof p !== 'number' || !Number.isFinite(p)) continue
      kept[label] = Math.round(Math.min(1, Math.max(0, p)) * 100) / 100
    }
    if (Object.keys(kept).length) out[question] = kept
  }
  return Object.keys(out).length ? out : null
}

function compactJev(jev, reasoningMode) {
  if (!jev || typeof jev !== 'object') return null
  return { ...jevEffortFields(jev, reasoningMode), ...jevReadFields(jev) }
}

/** Known label or null. */
function known(set, value) {
  return set.has(value) ? value : null
}

/** How hard Em thought this turn and how long the check took. */
function jevEffortFields(jev, reasoningMode) {
  return {
    status: JEV_STATUSES.has(jev.status) ? jev.status : 'unknown',
    applied: jev.applied === true,
    keywordEffort: known(EFFORTS, jev.keywordEffort),
    jevEffort: known(EFFORTS, jev.jevEffort),
    confidence: compactConfidence(jev.confidence),
    reasoningMode: known(EFFORTS, reasoningMode),
    arm: ['keyword', 'assist'].includes(jev.arm) ? jev.arm : null,
    modelEffort: known(MODEL_EFFORTS, jev.modelEffort),
    waitMs: compactMs(jev.waitMs),
    budgetMs: compactMs(jev.budgetMs),
    jevMs: compactMs(jev.jevMs),
    firstModelMs: compactMs(jev.firstModelMs),
  }
}

/** What the check read about the turn: board, intent, skill, posture, movement. */
function jevReadFields(jev) {
  return {
    board: known(BOARDS, jev.board),
    boardConfidence: compactConfidence(jev.boardConfidence),
    boardHeld: Number.isInteger(jev.boardHeld) && jev.boardHeld >= 0 ? jev.boardHeld : 0,
    intent: known(INTENTS, jev.intent),
    skill: typeof jev.skill === 'string' && SKILL_ID_RE.test(jev.skill) ? jev.skill : null,
    posture: known(POSTURES, jev.posture),
    postureConfidence: compactConfidence(jev.postureConfidence),
    movement: known(MOVEMENTS, jev.movement),
    movementConfidence: compactConfidence(jev.movementConfidence),
    probabilities: compactProbabilities(jev.probabilities),
  }
}

const MEMORY_SECTIONS = new Set(['week', 'this_week', 'yesterday', 'collaborator', 'reminders', 'playbook', 'workspace_index'])
const DREAM_STATUSES = new Set(['ok', 'empty', 'kept', 'failed'])
const DREAM_REASON_RE = /^(http-\d{3}|parse-(truncated|no-json|bad-shape)|timeout|exception)$/
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/
const WEEK_KEY_RE = /^\d{4}-W\d{2}$/

function compactCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null
}

/** Pre-turn memory: sizes and section names only, never text. */
function compactMemory(memory) {
  if (!memory || typeof memory !== 'object') return null
  return {
    chars: compactCount(memory.chars) ?? 0,
    sections: (Array.isArray(memory.sections) ? memory.sections : []).filter((s) => MEMORY_SECTIONS.has(s)),
    capped: memory.capped === true,
    ...(memory.error ? { error: true } : {}),
  }
}

function count(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0
}

/** Counts only — never the note text or shape labels. */
function compactBoardNote(note) {
  if (!note || typeof note !== 'object') return null
  const added = count(note.added)
  const removed = count(note.removed)
  const edited = count(note.edited)
  const moved = count(note.moved)
  const connected = count(note.connected)
  const selection = note.selection === true
  return {
    given: note.given === true,
    changes: added + connected + removed + edited + moved + (selection ? 1 : 0),
    added,
    connected,
    removed,
    edited,
    moved,
    selection,
    looking: note.looking === true,
  }
}

/** User changes seen during Em's turn: rounds with a note, and totals. Never labels. */
function compactBoardWhileWorking(note) {
  if (!note || typeof note !== 'object' || !count(note.notes)) return null
  return {
    notes: count(note.notes),
    added: count(note.added),
    connected: count(note.connected),
    removed: count(note.removed),
    edited: count(note.edited),
    moved: count(note.moved),
    selection: count(note.selection),
  }
}

/** Em's edits from the last reply: counts only, never labels. */
function compactEditsLanded(note) {
  if (!note || typeof note !== 'object') return null
  return {
    given: note.given === true,
    attempted: count(note.attempted),
    confirmed: count(note.confirmed),
    missing: count(note.missing),
  }
}

/** Glances this turn: counts, bytes and render time only, never the image or the key. */
export function compactGlance(glance) {
  if (!glance || typeof glance !== 'object') return null
  const out = {
    auto: count(glance.auto),
    tool: count(glance.tool),
    refused: count(glance.refused),
    failed: count(glance.failed),
    bytes: count(glance.bytes),
    renderMs: count(glance.renderMs),
    keyIdsUsed: glance.keyIdsUsed === true,
    imageRoundsSaved: count(glance.imageRoundsSaved),
    // The empowered profile's pictures on its own edits; absent on a turn without one.
    ...(count(glance.receipts) ? { receipts: count(glance.receipts) } : {}),
  }
  return out.auto || out.tool || out.refused || out.failed || out.receipts ? out : null
}

/** The elsewhere note: whether Em got it, why, and how much. Never the board text. */
export function compactElsewhere(note) {
  if (!note || typeof note !== 'object' || !(Number(note.boards) || Number(note.yesterday))) return null
  return {
    given: Boolean(note.given),
    reason: String(note.reason || ''),
    boards: Number(note.boards) || 0,
    items: Number(note.items) || 0,
    // How many lines of yesterday's daily chat came along; left out when none did.
    ...(Number(note.yesterday) ? { yesterday: Number(note.yesterday) } : {}),
  }
}

/** A comment pin turn: that it was one and how it was anchored. Never the text or the place. */
export function compactComment(comment) {
  if (!comment || typeof comment !== 'object' || comment.pin !== true) return null
  return { pin: true, anchored: comment.anchored === 'shape' ? 'shape' : 'point' }
}

/** The nod (Em's first words): status and timings only, never the line. */
export function compactNod(nod) {
  if (!nod || typeof nod !== 'object' || !NOD_STATUSES.has(nod.status)) return null
  return {
    status: nod.status,
    source: NOD_SOURCES.has(nod.source) ? nod.source : null,
    readyMs: compactMs(nod.readyMs),
    shownMs: compactMs(nod.shownMs),
    firstRealTextMs: compactMs(nod.firstRealTextMs),
  }
}

export function threadRelpath(surfaceId) {
  const safe = String(surfaceId || 'home').replace(/[^a-zA-Z0-9._:-]/g, '_')
  return `threads/${safe}.jsonl`
}

export function previewUserText(text) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  if (compact.length <= USER_PREVIEW_MAX) return compact
  return `${compact.slice(0, USER_PREVIEW_MAX)}…`
}

export function buildTurnRecord(input = {}) {
  // Read first, so a null input fails as it always has: on turnId.
  const ids = turnIdFields(input)
  return {
    v: 1,
    at: isoTime(turnNow(input)),
    ...ids,
    ...turnBasics(input),
    ...turnOutcome(input),
    ...turnWords(input),
    ...turnNotes(input),
    ...turnRun(input),
    // How often each loop correction fired (the Em race and a bake week read this). Absent on rows from before the loop counted, and on failed turns.
    ...correctionsField(input.corrections),
  }
}

function turnNow({ now = new Date() }) {
  return now
}

/** What the person wrote (a short preview), where the thread lives, and how hard Em thought. */
function turnWords({ userMessage = '', surfaceId = 'home', threadSurfaceId = null, jev = null, reasoningMode = null }) {
  return {
    userPreview: previewUserText(userMessage),
    thread: threadRelpath(threadSurfaceId || surfaceId),
    ...(jev ? { jev: compactJev(jev, reasoningMode) } : {}),
  }
}

/** How the turn ran: stopped, timing, which Em, approvals, skills, tools offered, the critic. */
function turnRun({ stopped = false, timing = null, profile = null, prompt = null, approvals = null, skills = null, toolsOffered = null, critic = null }) {
  return {
    ...(stopped ? { stopped: true } : {}),
    ...optionalField('timing', compactTiming(timing)),
    // Which Em ran the turn, which prompt file it read, and how often it asked first.
    ...whichEmFields(profile, prompt),
    ...(Number.isFinite(approvals) && approvals > 0 ? { approvals: Math.round(approvals) } : {}),
    // Which skills the turn loaded and who picked each (the race scores skill choice on this).
    ...listField('skills', compactSkillLoads(skills)),
    // Every tool Em could call: shows when Em promised a tool it did not have.
    ...listField('toolsOffered', compactToolNames(toolsOffered)),
    // The outcome critic's verdict (critic/outcomeCritic.js): fits or not, and which model said so. Its words stay in the trace.
    ...optionalField('critic', compactCritic(critic)),
  }
}

function isoTime(now) {
  return now instanceof Date ? now.toISOString() : String(now)
}

/** `{ [key]: value }` when value is set, else nothing. */
function optionalField(key, value) {
  return value ? { [key]: value } : {}
}

/** `{ [key]: list }` when the list has items, else nothing. */
function listField(key, list) {
  return list.length ? { [key]: list } : {}
}

/** Links a 👎 on Em's reply (which carries the same turnId) to this row, and this row to its trace. */
function turnIdFields({ turnId = null, traceId = null }) {
  return { ...optionalField('turnId', compactUuid(turnId)), ...optionalField('traceId', compactUuid(traceId)) }
}

/** Where and for whom the turn ran, and how long it took. */
function turnBasics({ surfaceId = 'home', userId = 'local', ms = null, firstProgressMs = null, firstContentMs = null, longestQuietMs = null, lastContentMs = null }) {
  return {
    surfaceId: String(surfaceId || 'home'),
    userId: String(userId || 'local'),
    ms: Number.isFinite(Number(ms)) ? Math.max(0, Math.round(Number(ms))) : null,
    firstProgressMs: compactMs(firstProgressMs),
    firstContentMs: compactMs(firstContentMs),
    ...msField('longestQuietMs', longestQuietMs),
    ...msField('lastContentMs', lastContentMs),
  }
}

function msField(key, value) {
  const ms = compactMs(value)
  return ms != null ? { [key]: ms } : {}
}

function finiteOr(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback
}

/** Whether the turn worked, which tools ran, and the sizes it saw. */
function turnOutcome({ ok = false, error = null, tools = [], rounds = null, shapeCount = 0, historyCount = 0, recoveredHistory = false, conversationPersisted = false }) {
  return {
    ok: Boolean(ok),
    error: ok || !error ? null : String(error).slice(0, 300),
    tools: [...new Set((Array.isArray(tools) ? tools : []).filter(Boolean).map(String))],
    rounds: finiteOr(rounds, null),
    shapeCount: finiteOr(shapeCount, 0),
    historyCount: finiteOr(historyCount, 0),
    recoveredHistory: Boolean(recoveredHistory),
    conversationPersisted: Boolean(conversationPersisted),
  }
}

/** The notes Em was given and the signals around the turn: counts only. */
function turnNotes({ memory = null, boardNote = null, editsLanded = null, boardWhileWorking = null, glance = null, comment = null, nod = null, elsewhere = null }) {
  return {
    ...(memory ? { memory: compactMemory(memory) } : {}),
    ...(boardNote ? { boardNote: compactBoardNote(boardNote) } : {}),
    ...(editsLanded ? { editsLanded: compactEditsLanded(editsLanded) } : {}),
    ...optionalField('boardWhileWorking', compactBoardWhileWorking(boardWhileWorking)),
    ...optionalField('glance', compactGlance(glance)),
    ...optionalField('comment', compactComment(comment)),
    ...optionalField('nod', compactNod(nod)),
    ...optionalField('elsewhere', compactElsewhere(elsewhere)),
  }
}

/** The profile (src/runtime/em-profiles.js) and the prompt stamp (emPromptStamp, "em-skills-v2.2-1a2b3c4d"; feedback rows carry the same). */
function whichEmFields(profile, prompt) {
  return {
    ...(typeof profile === 'string' && PROFILE_ID_RE.test(profile) ? { profile } : {}),
    ...(typeof prompt === 'string' && PROMPT_STAMP_RE.test(prompt) ? { prompt } : {}),
  }
}

const CRITIC_SKIPS = new Set(['not-needed', 'no-verdict'])

export function compactCritic(critic) {
  if (!critic || typeof critic !== 'object') return null
  if (typeof critic.fits === 'boolean') {
    return { fits: critic.fits, ...(typeof critic.model === 'string' && critic.model ? { model: critic.model.slice(0, 80) } : {}) }
  }
  return CRITIC_SKIPS.has(critic.skipped) ? { skipped: critic.skipped } : null
}

/**
 * Dream row (`kind: 'dream'`): one daily or weekly note. Counts, timing and
 * model spend only — never the note text.
 */
export function buildDreamRecord({ scope, key, status, reason, now = new Date(), ...counts } = {}) {
  const isWeek = scope === 'week'
  const keyRe = isWeek ? WEEK_KEY_RE : DAY_KEY_RE
  return {
    v: 1,
    kind: 'dream',
    at: isoTime(now),
    scope: isWeek ? 'week' : 'day',
    key: typeof key === 'string' && keyRe.test(key) ? key : null,
    status: DREAM_STATUSES.has(status) ? status : 'failed',
    ...(counts.final === true ? { final: true } : {}),
    reason: typeof reason === 'string' && DREAM_REASON_RE.test(reason) ? reason : null,
    ...dreamCounts(counts),
  }
}

/** How much the dream read and wrote, and what the model cost. */
function dreamCounts(counts) {
  return {
    chats: compactCount(counts.chats),
    boards: compactCount(counts.boards),
    days: compactCount(counts.days),
    sources: compactCount(counts.sources) ?? 0,
    inputChars: compactCount(counts.inputChars),
    chars: compactCount(counts.chars) ?? 0,
    ms: compactMs(counts.ms),
    promptTokens: compactCount(counts.promptTokens),
    completionTokens: compactCount(counts.completionTokens),
    costUsd: compactCost(counts.costUsd),
  }
}

function compactCost(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function isTurnRow(row) {
  return !row?.kind
}

/**
 * The journal row a turn wrote, by its turnId. Newest first; null when the
 * row is gone (pruned) or the file cannot be read.
 */
export async function findTurnRow(file, turnId) {
  const id = compactUuid(turnId)
  if (!id || !file || !existsSync(file)) return null
  try {
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!lines[i].includes(id)) continue
      try {
        const row = JSON.parse(lines[i])
        if (row?.turnId === id) return row
      } catch { /* a torn line */ }
    }
  } catch { /* unreadable: no context */ }
  return null
}

export function turnJournalPath(vaultRoot, ctx = {}) {
  return appDataPaths(vaultRoot, ctx.env, ctx.platform).turns
}

async function appendJsonlLine(filePath, record) {
  await mkdir(dirname(filePath), { recursive: true })
  const fh = await open(filePath, 'a')
  try {
    await fh.writeFile(`${JSON.stringify(record)}\n`, 'utf8')
    await fh.sync()
  } finally {
    await fh.close()
  }
}

async function pruneTurnJournal(filePath, maxLines = MAX_TURN_JOURNAL_LINES) {
  if (!existsSync(filePath)) return
  const text = await readFile(filePath, 'utf8')
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  if (lines.length <= maxLines) return
  const keep = lines.slice(-Math.floor(maxLines * 0.75)).flatMap((line) => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
  await writeJsonl(filePath, keep)
}

export async function appendTurnJournal(vaultRoot, input, ctx = {}) {
  const row = buildTurnRecord(input)
  const file = turnJournalPath(vaultRoot, ctx)
  await appendJsonlLine(file, row)
  await pruneTurnJournal(file, ctx.maxTurnJournalLines ?? MAX_TURN_JOURNAL_LINES)
  return row
}

export async function readTurnJournal(vaultRoot, ctx = {}) {
  const file = turnJournalPath(vaultRoot, ctx)
  if (!existsSync(file)) return []
  const text = await readFile(file, 'utf8')
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line, index) => {
      try {
        return [{ ...JSON.parse(line), _line: index }]
      } catch {
        return []
      }
    })
}

export async function recordEmTurn(vaultRoot, input, ctx = {}) {
  try {
    return await appendTurnJournal(vaultRoot, input, ctx)
  } catch {
    return null
  }
}

export async function recordDream(vaultRoot, input, ctx = {}) {
  try {
    const row = buildDreamRecord(input)
    const file = turnJournalPath(vaultRoot, ctx)
    await appendJsonlLine(file, row)
    await pruneTurnJournal(file, ctx.maxTurnJournalLines ?? MAX_TURN_JOURNAL_LINES)
    return row
  } catch {
    return null
  }
}
