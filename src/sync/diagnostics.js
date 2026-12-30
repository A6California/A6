// Share diagnostics with A6 (Settings → Privacy and Feedback).
//
// Off until the person turns it on. When on, the runtime sends what A6
// already writes to app-data — the Em turn journal and the 👍 / 👎 log — to
// A6 Beta, so the same feedback loop the hosted beta has can learn from
// local use too. Only records written after the switch was turned on go up.
//
// What goes: timings, tool names, counts, errors, ratings and any note added
// to one, plus the app version and OS. What never goes: board content,
// chat text, Em's replies, file paths, keys, or anything from the vault.
//
// Error reports (app-data errors.jsonl, src/lib/error-journal.js) are already
// redacted when written. Their cursor moves only when Beta answers with an
// `errors` count, so a Beta that predates error reports never drops them.

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { arch, release } from 'node:os'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { packageInfo } from '../lib/package-info.js'
import { rotatedFiles } from '../lib/error-journal.js'
import { redactText } from '../lib/error-report.js'
import { appDataPaths, vaultAppData } from '../lib/paths.js'
import { betaOrigin } from './cloud-auth.js'
import { egressFetch } from '../runtime/outbound-egress.js'
import { compactTiming } from '../runtime/turn-timing.js'
import { compactCorrections } from '../runtime/turn-journal.js'

export const DIAGNOSTICS_FILE = 'diagnostics.json'
export const INGEST_PATH = '/api/diagnostics/ingest'
export const SEND_EVERY_MS = 15 * 60 * 1000
export const MAX_BATCH = 500
export const MAX_ERRORS = 100
const ERROR_MAX = 300

export function diagnosticsStatePath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), DIAGNOSTICS_FILE)
}

function emptyState() {
  return { enabled: false, installId: null, since: null, cursor: { turns: null, feedback: null, errors: null }, lastRun: null }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export async function readDiagnosticsState(vaultRoot, ctx = {}) {
  const file = diagnosticsStatePath(vaultRoot, ctx.env, ctx.platform)
  const state = emptyState()
  if (!existsSync(file)) return state
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!isObject(raw)) return state
    state.enabled = raw.enabled === true
    state.installId = typeof raw.installId === 'string' ? raw.installId : null
    state.since = typeof raw.since === 'string' ? raw.since : null
    if (isObject(raw.cursor)) state.cursor = { ...state.cursor, ...raw.cursor }
    if (isObject(raw.lastRun)) state.lastRun = raw.lastRun
    return state
  } catch {
    return state
  }
}

async function writeDiagnosticsState(vaultRoot, state, ctx = {}) {
  await atomicWriteJson(diagnosticsStatePath(vaultRoot, ctx.env, ctx.platform), state, { keepBak: false })
}

/**
 * Turn sharing on or off. Turning it on starts the clock: nothing written
 * before this moment is sent. Turning it off stops sends at once.
 */
export async function setDiagnosticsEnabled(vaultRoot, enabled, ctx = {}, now = new Date()) {
  const state = await readDiagnosticsState(vaultRoot, ctx)
  if (enabled && !state.enabled) {
    const at = now.toISOString()
    state.installId = state.installId || randomUUID()
    state.since = at
    state.cursor = { turns: at, feedback: at, errors: at }
  }
  state.enabled = Boolean(enabled)
  await writeDiagnosticsState(vaultRoot, state, ctx)
  return state
}

export function surfaceKind(surfaceId) {
  const id = String(surfaceId || '')
  if (id === 'home' || !id) return 'home'
  if (id.startsWith('project')) return 'project'
  if (/^(daily-)?\d{4}-\d{2}-\d{2}$/.test(id)) return 'daily'
  return 'other'
}

/**
 * Error text with every path, URL and file name taken out, and before that
 * everything the error journal takes out: keys and tokens, emails, quoted
 * text (a board title, a piece of a model reply) and JSON bodies. An error
 * thrown mid-turn can quote any of them.
 */
export function scrubError(text) {
  if (text == null) return null
  return redactText(String(text), {}, ERROR_MAX * 4)
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, '<url>')
    .replace(/(?<=^|[\s'"(=:,])(?:[A-Za-z]:)?(?:[\\/][^\s'"\\/]+)+[\\/]?/g, '<path>')
    .replace(/[^\s'"<>]+\.[A-Za-z0-9]{1,8}\b/g, (match) => (/^v?\d+(\.\d+)+$/.test(match) ? match : '<file>'))
    .slice(0, ERROR_MAX)
}

const isShortName = (name) => typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name)

/** Turn journal fields that go up. Each is a timing, count, flag or enum; nested ones are compacted by turn-journal.js. */
const TURN_FIELDS = [
  'v', 'at', 'ms', 'firstProgressMs', 'firstContentMs', 'longestQuietMs', 'lastContentMs', 'ok', 'error', 'tools', 'rounds',
  'shapeCount', 'historyCount', 'recoveredHistory', 'conversationPersisted', 'stopped',
  'jev', 'memory', 'boardNote', 'editsLanded', 'boardWhileWorking', 'glance', 'comment', 'nod', 'elsewhere',
  'timing',
  // Which Em ran (src/runtime/em-profiles.js) and how often it asked first.
  'profile', 'approvals',
  // Random ids that join a 👎 to its turn and trace, the skills loaded, and the tool names Em was offered.
  'turnId', 'traceId', 'skills', 'toolsOffered',
  // How often the turn loop stepped in, by fixed name (server/agent-v2/loop.js, CORRECTION_NAMES): names and counts, no text.
  'corrections',
]
/** Dream rows: counts, timing and spend; `key` is a date or ISO week. */
const DREAM_FIELDS = [
  'v', 'kind', 'at', 'scope', 'key', 'status', 'final', 'reason', 'chats', 'boards', 'days',
  'sources', 'inputChars', 'chars', 'ms', 'promptTokens', 'completionTokens', 'costUsd',
]

/** A turn or dream row as it is sent: an allowlist of fields, no text, ids or paths. */
export function toSharedTurn(row) {
  if (!isObject(row)) return null
  if (row.kind && row.kind !== 'dream') return null
  const fields = row.kind === 'dream' ? DREAM_FIELDS : TURN_FIELDS
  const out = {}
  for (const key of fields) {
    if (row[key] !== undefined) out[key] = row[key]
  }
  if (!row.kind) out.surface = surfaceKind(row.surfaceId)
  if (typeof out.error === 'string') out.error = scrubError(out.error)
  // Tool names come from the model, so only name-shaped ones go up.
  if (out.tools !== undefined) out.tools = (Array.isArray(out.tools) ? out.tools : []).filter(isShortName).slice(0, 80)
  if (isObject(out.elsewhere)) out.elsewhere = { ...out.elsewhere, reason: String(out.elsewhere.reason || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) }
  // Model and tool names with milliseconds; compacted again so an odd row cannot carry anything else.
  if (out.timing !== undefined) {
    const timing = compactTiming(out.timing)
    if (timing) out.timing = timing
    else delete out.timing
  }
  shareCorrectionCounts(out)
  return out
}

/** Fixed names with whole counts only; compacted again so an odd row cannot carry anything else. */
function shareCorrectionCounts(out) {
  if (out.corrections === undefined) return
  const fires = compactCorrections(out.corrections)
  if (fires) out.corrections = fires
  else delete out.corrections
}

function hashId(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16)
}

/** What the person said: the verdict or reaction, whether it is on, and their note. */
function feedbackVerdict(row) {
  return {
    ...(row.verdict ? { verdict: String(row.verdict) } : {}),
    ...(row.reaction ? { reaction: String(row.reaction) } : {}),
    ...(typeof row.on === 'boolean' ? { on: row.on } : {}),
    ...(row.note ? { note: String(row.note).slice(0, 500) } : {}),
  }
}

/** Where it came from: the panel, the agent and prompt version, and the model when known. */
function feedbackSource(row) {
  return {
    source: String(row.source || 'panel'),
    agentType: String(row.agentType || 'home'),
    promptVersion: String(row.promptVersion || ''),
    ...(row.model ? { model: String(row.model) } : {}),
  }
}

/** The turn it joins: a hash of the message id, the turn id, and the context card. */
function feedbackLinks(row) {
  const context = sharedContext(row.context)
  return {
    message: hashId(row.messageId || row.id || ''),
    ...(typeof row.turnId === 'string' ? { turnId: row.turnId } : {}),
    ...(context ? { context } : {}),
  }
}

/** A rating or reaction as it is sent: the verdict and the person's note, never Em's reply. */
export function toSharedFeedback(row) {
  if (!isObject(row)) return null
  return {
    at: String(row.timestamp || ''),
    kind: row.kind || 'rating',
    ...feedbackVerdict(row),
    ...feedbackSource(row),
    ...feedbackLinks(row),
  }
}

const CONTEXT_FIELDS = ['turnId', 'traceId', 'turnAt', 'profile', 'model', 'reasoningMode', 'toolsCalled', 'toolsOffered', 'skills', 'ok', 'error', 'rounds', 'ms', 'intent', 'appVersion']

/** A 👎's context card as it is sent: allowlisted names, ids and counts; the error scrubbed. */
function sharedContext(context) {
  if (!isObject(context)) return null
  const out = {}
  for (const key of CONTEXT_FIELDS) {
    if (context[key] !== undefined) out[key] = context[key]
  }
  if (typeof out.error === 'string') out.error = scrubError(out.error)
  // Compacted again, as turn rows are: an odd row cannot carry anything but short names and numbers.
  compactContextNames(out)
  compactContextStrings(out)
  compactContextNumbers(out)
  if (out.ok !== undefined) out.ok = out.ok === true
  return Object.keys(out).length ? out : null
}

/** Tool and skill lists: name-shaped strings only, at most 80. */
function compactContextNames(out) {
  for (const key of ['toolsCalled', 'toolsOffered', 'skills']) {
    if (out[key] !== undefined) out[key] = (Array.isArray(out[key]) ? out[key] : []).filter((name) => typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name)).slice(0, 80)
  }
}

/** Ids and names: strings cut to 80 characters; anything else is dropped. */
function compactContextStrings(out) {
  for (const key of ['turnId', 'traceId', 'turnAt', 'profile', 'model', 'reasoningMode', 'intent', 'appVersion']) {
    if (out[key] === undefined) continue
    if (typeof out[key] === 'string') out[key] = out[key].slice(0, 80)
    else delete out[key]
  }
}

/** Rounds and milliseconds: finite numbers only. */
function compactContextNumbers(out) {
  for (const key of ['rounds', 'ms']) {
    if (out[key] !== undefined && !Number.isFinite(out[key])) delete out[key]
  }
}

const FRAME_FIELDS = ['function', 'filename', 'lineno', 'colno', 'inApp', 'chunkId']

/** An error report as it is sent: the journal row's allowlisted fields (already redacted). */
export function toSharedError(row) {
  if (!isObject(row) || typeof row.at !== 'string' || typeof row.message !== 'string') return null
  const pick = (source, fields) => Object.fromEntries(fields.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]))
  return {
    at: row.at,
    source: String(row.source || 'runtime'),
    name: String(row.name || 'Error'),
    message: scrubError(row.message),
    handled: row.handled === true,
    fingerprint: String(row.fingerprint || ''),
    frames: (Array.isArray(row.frames) ? row.frames : []).slice(0, 40).map((frame) => pick(frame, FRAME_FIELDS)),
    ...(Array.isArray(row.components) ? { components: row.components.slice(0, 12).map(String) } : {}),
    breadcrumbs: (Array.isArray(row.breadcrumbs) ? row.breadcrumbs : []).slice(-30).map((crumb) => pick(crumb, ['at', 'kind', 'label'])),
    app: pick(row.app, ['version', 'runtime', 'electron', 'shell']),
    ...(Number.isFinite(row.suppressedBefore) ? { suppressedBefore: row.suppressedBefore } : {}),
  }
}

export async function readJsonlSafe(file) {
  if (!existsSync(file)) return []
  const text = await readFile(file, 'utf8').catch(() => '')
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { /* torn line */ }
  }
  return rows
}

/** What would go up next: rows newer than each cursor, oldest first, capped. */
export async function collectBatch(vaultRoot, state, ctx = {}) {
  const paths = appDataPaths(vaultRoot, ctx.env, ctx.platform)
  const newer = (cursor, at) => typeof at === 'string' && (!cursor || at > cursor)
  const turns = (await readJsonlSafe(paths.turns))
    .filter((row) => newer(state.cursor.turns, row?.at))
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .slice(0, MAX_BATCH)
  const feedback = (await readJsonlSafe(paths.feedback))
    .filter((row) => newer(state.cursor.feedback, row?.timestamp))
    .sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))
    .slice(0, MAX_BATCH)
  // A state file from before error reports has no errors cursor: start at `since`.
  const errorsCursor = state.cursor.errors || state.since
  const errors = []
  for (const file of rotatedFiles(paths.errors)) errors.push(...await readJsonlSafe(file))
  const newErrors = errors
    .filter((row) => newer(errorsCursor, row?.at))
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .slice(0, MAX_ERRORS)
  return { turns, feedback, errors: newErrors }
}

export function describeClient(platform = process.platform) {
  return {
    app: 'a6-local',
    version: packageInfo().version,
    os: platform,
    osRelease: release(),
    arch: arch(),
  }
}

/** Too soon since the last run, unless forced. */
function notDue(state, now, force) {
  return !force && state.lastRun?.at && now - new Date(state.lastRun.at) < SEND_EVERY_MS
}

/** The request body: the install, the client, and each row as it is shared. */
function ingestBody(state, { turns, feedback, errors }, platform) {
  return JSON.stringify({
    installId: state.installId,
    client: describeClient(platform),
    turns: turns.map(toSharedTurn).filter(Boolean),
    feedback: feedback.map(toSharedFeedback).filter(Boolean),
    errors: errors.map(toSharedError).filter(Boolean),
  })
}

/**
 * Move each cursor past what Beta took and count it in lastRun. Error reports
 * count only when Beta answers with an `errors` count: an older Beta drops them.
 */
function acceptBatch(state, lastRun, { turns, feedback, errors }, answer) {
  if (turns.length) state.cursor.turns = turns[turns.length - 1].at
  if (feedback.length) state.cursor.feedback = feedback[feedback.length - 1].timestamp
  if (errors.length && Number.isFinite(answer?.errors)) {
    state.cursor.errors = errors[errors.length - 1].at
    lastRun.errors = errors.length
  }
  lastRun.turns = turns.length
  lastRun.feedback = feedback.length
}

/** POST the batch to Beta; on success move the cursors, on failure note the scrubbed error. */
async function postBatch(state, batch, lastRun, fetchImpl, ctx) {
  try {
    const res = await egressFetch('diagnostics', `${betaOrigin(ctx.env)}${INGEST_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: ingestBody(state, batch, ctx.platform),
    }, { enabled: state.enabled, fetchImpl, onEgress: ctx.onEgress })
    if (!res.ok) throw new Error(`A6 Beta answered HTTP ${res.status}`)
    const answer = await res.json?.().catch(() => null)
    acceptBatch(state, lastRun, batch, answer)
  } catch (error) {
    lastRun.ok = false
    lastRun.error = scrubError(error.message)
  }
}

/**
 * Send what is new. Does nothing when sharing is off. The cursor moves only
 * after Beta accepts the batch, so a failed send is retried next time.
 */
export async function sendDiagnostics(vaultRoot, { fetchImpl = globalThis.fetch, now = new Date(), force = false } = {}, ctx = {}) {
  const state = await readDiagnosticsState(vaultRoot, ctx)
  if (!state.enabled) return { sent: false, reason: 'off' }
  if (notDue(state, now, force)) return { sent: false, reason: 'not-due' }
  const batch = await collectBatch(vaultRoot, state, ctx)
  const lastRun = { at: now.toISOString(), turns: 0, feedback: 0, errors: 0, ok: true, error: null }
  if (batch.turns.length || batch.feedback.length || batch.errors.length) {
    await postBatch(state, batch, lastRun, fetchImpl, ctx)
  }
  // Re-read: a switch turned off mid-send stays off, and one turned off and
  // on again keeps its new start, so the skipped gap is never sent.
  const latest = await readDiagnosticsState(vaultRoot, ctx)
  if (!latest.enabled || latest.since !== state.since) return { sent: false, reason: 'off' }
  await writeDiagnosticsState(vaultRoot, { ...latest, cursor: state.cursor, lastRun }, ctx)
  return { sent: lastRun.ok && (lastRun.turns + lastRun.feedback + lastRun.errors) > 0, lastRun }
}
