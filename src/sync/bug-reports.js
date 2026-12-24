// Bug reports from Em to the A6 team (Em's report_bug tool).
//
// Every report is saved on this Mac first (app-data bug-reports.json). It is
// sent to a-6.org only when the person has pressed Connect in Settings, and
// only because they asked Em to report it. If sending fails, the report stays
// here and Em says so; nothing is ever claimed as sent that was not.
//
// A report saved while the Mac was not connected (or its sign-in needed
// renewing) waits here and is sent by itself once the person connects.
//
// What goes: the person's words and steps, Em tool names and short errors from
// that turn, the board kind (home, daily or project, never its name), the app
// version and OS, and up to 5 recent error reports and 5 turn timings (the
// same redacted rows diagnostics sharing uses). What never goes: boards, chat
// history, Em's replies, file paths, keys.
//
// Contract: HawkHill docs/ai/user-bug-reports.md (POST /api/bug-reports/ingest).
// Follow-ups on a filed report: POST /api/bug-reports/{reportKey}/comments (section near the end).

import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { rotatedFiles } from '../lib/error-journal.js'
import { withFileLock } from '../lib/file-lock.js'
import { getPackageRoot } from '../lib/package-info.js'
import { appDataPaths } from '../lib/paths.js'
import { betaOrigin, getAccessToken, isConnected, readCloudAuth } from './cloud-auth.js'
import { describeClient, readDiagnosticsState, readJsonlSafe, scrubError, surfaceKind, toSharedError, toSharedTurn } from './diagnostics.js'

export const BUG_REPORTS_FILE = 'bug-reports.json'
export const INGEST_PATH = '/api/bug-reports/ingest'
export const MAX_SAVED = 100
export const RETRY_EVERY_MS = 5 * 60 * 1000
export const MAX_ATTEMPTS = 8
const RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const SEND_TIMEOUT_MS = 15_000

/** Failures worth retrying later. The person was told A6 would try again. */
const TRANSIENT = new Set(['offline', 'busy', 'rate_limited'])
/** Failures only the person can clear, by connecting in Settings → Backup. Sent once they have. */
export const WAITING_FOR_CONNECT = new Set(['not_connected', 'reconnect'])
/** A report waiting for the person to connect is still sent if they connect within this long. */
const CONNECT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

const waitsForConnect = (r, now) => r.status === 'pending'
  && WAITING_FOR_CONNECT.has(r.reason)
  && now - new Date(r.createdAt) < CONNECT_WINDOW_MS

export function bugReportsPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(appDataPaths(vaultRoot, env, platform).root, BUG_REPORTS_FILE)
}

export async function readBugReports(vaultRoot, ctx = {}) {
  const file = bugReportsPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(raw?.reports) ? raw.reports : []
  } catch {
    return []
  }
}

async function writeBugReports(vaultRoot, reports, ctx = {}) {
  await atomicWriteJson(bugReportsPath(vaultRoot, ctx.env, ctx.platform), { reports: reports.slice(-MAX_SAVED) }, { keepBak: false })
}

const storeChains = new Map()

function enqueueStore(file, work) {
  const prev = storeChains.get(file) || Promise.resolve()
  const next = prev.then(work, work)
  const settled = next.then(() => {}, () => {})
  const tail = settled.then(() => {
    if (storeChains.get(file) === tail) storeChains.delete(file)
  })
  storeChains.set(file, tail)
  return next
}

async function updateBugReports(vaultRoot, ctx, mutate) {
  const file = bugReportsPath(vaultRoot, ctx.env, ctx.platform)
  return enqueueStore(file, async () => {
    await mkdir(dirname(file), { recursive: true })
    return withFileLock(`${file}.lock`, async () => {
      const reports = await readBugReports(vaultRoot, ctx)
      const { changed, value } = await mutate(reports)
      if (changed) await writeBugReports(vaultRoot, reports, ctx)
      return value
    }, { waitMs: 10_000, staleMs: 30_000, ...ctx.bugReportLock })
  })
}

function patchReportOutcome(reports, updated) {
  const idx = reports.findIndex((r) => r.id === updated.id)
  if (idx === -1) {
    reports.push(updated)
    return { changed: true, value: updated }
  }
  const existing = reports[idx]
  if (delivered(existing) && !delivered(updated)) {
    return { changed: false, value: existing }
  }
  const { followUps: _ignored, ...rest } = updated
  const merged = { ...existing, ...rest }
  reports[idx] = merged
  return { changed: true, value: merged }
}

function patchFollowUpOutcome(reports, reportId, updatedFu) {
  const entry = reports.find((r) => r.id === reportId)
  if (!entry) return { changed: false, value: { entry: null, followUp: updatedFu } }
  const list = [...(entry.followUps || [])]
  const idx = list.findIndex((f) => f.key === updatedFu.key)
  if (idx !== -1 && delivered(list[idx]) && !delivered(updatedFu)) {
    return { changed: false, value: { entry: structuredClone(entry), followUp: list[idx] } }
  }
  if (idx === -1) list.push(updatedFu)
  else list[idx] = updatedFu
  entry.followUps = list.slice(-MAX_FOLLOW_UPS)
  const saved = entry.followUps.find((f) => f.key === updatedFu.key) || updatedFu
  return { changed: true, value: { entry: structuredClone(entry), followUp: saved } }
}

function clean(text, max) {
  return String(text ?? '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [token]')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{16,}/g, '[api-key]')
    .replace(/\b([A-Za-z_-]*(?:key|token|secret|password))(\s*[:=]\s*)["']?[^\s"'&,;]{4,}/gi, '$1$2[redacted]')
    .trim()
    .slice(0, max)
}

/** An id or name as it is, or nothing: never free text. */
function token(value, max = 80) {
  const text = String(value ?? '').trim()
  return /^[A-Za-z0-9][A-Za-z0-9:_./@+-]*$/.test(text) && text.length <= max ? text : undefined
}

let commitCache
function appCommit() {
  if (commitCache !== undefined) return commitCache
  try {
    commitCache = execFileSync('git', ['-C', getPackageRoot(), 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {
    commitCache = null
  }
  return commitCache
}

function contentHash(report) {
  const squash = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return createHash('sha256').update(`${squash(report.title)}|${squash(report.description).slice(0, 600)}`).digest('hex').slice(0, 24)
}

/** Recent error reports and turn timings, as diagnostics sharing would send them (already redacted). */
export async function recentDiagnostics(vaultRoot, ctx = {}, { turns = 5, errors = 5 } = {}) {
  const paths = appDataPaths(vaultRoot, ctx.env, ctx.platform)
  const errorRows = []
  for (const file of rotatedFiles(paths.errors)) errorRows.push(...await readJsonlSafe(file))
  const turnRows = await readJsonlSafe(paths.turns)
  return {
    errors: errorRows.map(toSharedError).filter(Boolean).slice(-errors).map((e) => ({
      at: e.at, source: e.source, name: e.name, message: e.message, fingerprint: e.fingerprint,
    })),
    turns: turnRows.map(toSharedTurn).filter(Boolean).slice(-turns).map((t) => ({
      at: t.at, ok: t.ok, ms: t.ms, error: t.error || null, tools: Array.isArray(t.tools) ? t.tools.filter((n) => typeof n === 'string').slice(0, 30) : [],
    })),
  }
}

/** The report exactly as it would be sent. Also what `sent` tells the person. */
export async function buildReport(vaultRoot, args, ctx = {}) {
  const diag = await recentDiagnostics(vaultRoot, ctx)
  const client = describeClient(ctx.platform)
  const installId = (await readInstallId(vaultRoot, ctx)) || undefined
  return {
    title: clean(args.title, 200),
    description: clean(args.description, 6000),
    stepsToReproduce: clean(args.stepsToReproduce, 3000),
    expected: clean(args.expected, 1500),
    actual: clean(args.actual, 1500),
    severity: args.severity,
    // 'feedback' for a 👎 (filed with the `feedback` label too); a bug Em was asked to report has none.
    ...(args.kind === 'feedback' ? { kind: 'feedback' } : {}),
    context: {
      surfaceId: surfaceKind(args.surfaceId),
      agentType: args.agentType || undefined,
      // The turn this is about: its id in the turn journal, and its trace when Beta tester mode sent one.
      turnId: token(args.turnId),
      langsmithRunId: token(args.traceId),
      emProfile: token(args.profile),
      // Which door the report came through: 'bug-report' (the top-bar button), 'em', or 'thumbs-down'.
      via: token(args.via, 40),
      model: token(args.model, 120),
      recentTools: (args.recentTools || []).slice(-20),
      recentErrors: (args.recentErrors || []).slice(-10).map((e) => scrubError(e)),
    },
    client: {
      app: 'a6-local',
      version: client.version,
      commit: appCommit() || undefined,
      os: client.os,
      arch: client.arch,
      runtime: process.versions.electron ? 'electron' : 'node',
      ...(installId ? { installId } : {}),
    },
    diagnostics: diag,
  }
}

async function readInstallId(vaultRoot, ctx) {
  try {
    const state = await readDiagnosticsState(vaultRoot, ctx)
    return state.enabled ? state.installId : null
  } catch {
    return null
  }
}

/** A token for a-6.org, or why there is none: { token } or { reason, lastError? }. Never throws. */
async function signIn(vaultRoot, { fetchImpl }, ctx) {
  const auth = await readCloudAuth(vaultRoot, ctx)
  if (!isConnected(auth)) return { reason: 'not_connected' }
  try {
    return { token: await getAccessToken(vaultRoot, { fetchImpl }, ctx) }
  } catch (error) {
    return { reason: /said no|expired|invalid/i.test(error.message) ? 'reconnect' : 'offline', lastError: scrubError(error.message) }
  }
}

/** One attempt to send a saved entry. Updates the entry; never throws. */
async function attempt(vaultRoot, entry, { fetchImpl = globalThis.fetch, now = new Date() } = {}, ctx = {}) {
  entry.attempts = (entry.attempts || 0) + 1
  entry.lastAttemptAt = now.toISOString()
  const { token, ...notSignedIn } = await signIn(vaultRoot, { fetchImpl }, ctx)
  if (!token) return Object.assign(entry, { status: 'pending' }, notSignedIn)

  let res
  try {
    res = await fetchImpl(`${betaOrigin(ctx.env)}${INGEST_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ source: 'a6-local', report: { ...entry.report, reportKey: entry.id } }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
  } catch (error) {
    entry.status = 'pending'
    entry.reason = 'offline'
    entry.lastError = scrubError(error.message)
    return entry
  }

  const body = await res.json?.().catch(() => null)
  entry.httpStatus = res.status
  if (res.status === 200 || res.status === 201) {
    entry.status = 'sent'
    entry.reason = null
    entry.sentAt = now.toISOString()
    entry.issue = body?.issue ? { identifier: body.issue.identifier, url: body.issue.url } : null
    entry.duplicate = body?.status === 'duplicate'
  } else if (res.status === 202) {
    entry.status = 'received'
    entry.reason = body?.reason || 'queued'
    entry.sentAt = now.toISOString()
  } else if (res.status === 401 || res.status === 403) {
    entry.status = 'pending'
    entry.reason = 'reconnect'
  } else if (res.status === 429) {
    entry.status = 'pending'
    entry.reason = 'rate_limited'
    entry.retryAfterSeconds = Number(body?.retryAfterSeconds) || null
  } else if (res.status === 400 || res.status === 413) {
    entry.status = 'rejected'
    entry.reason = 'rejected'
    entry.lastError = scrubError(body?.error || `HTTP ${res.status}`)
  } else {
    entry.status = 'pending'
    entry.reason = 'busy'
    entry.lastError = `HTTP ${res.status}`
  }
  return entry
}

function prepareBugReport(reports, report, now) {
  const hash = contentHash(report)
  // Same words again while the first is unsent: send that one, not a second copy.
  const existing = reports.find((r) => r.hash === hash && (r.status === 'pending' || r.status === 'sent' || r.status === 'received'))
  if (existing && existing.status !== 'pending') {
    return { changed: false, value: { skip: true, entry: { ...existing, repeat: true } } }
  }
  if (existing) return { changed: false, value: { skip: false, entry: structuredClone(existing) } }
  const entry = { id: `local-${randomUUID()}`, hash, createdAt: now.toISOString(), status: 'pending', reason: null, attempts: 0, report }
  reports.push(entry)
  return { changed: true, value: { skip: false, entry: structuredClone(entry) } }
}

/**
 * Save the report here, then try to send it.
 * @returns {Promise<object>} the saved entry: status sent | received | pending | rejected, reason, issue
 */
export async function fileBugReport(vaultRoot, report, opts = {}, ctx = {}) {
  const now = opts.now || new Date()
  const prep = await updateBugReports(vaultRoot, ctx, (reports) => prepareBugReport(reports, report, now))
  if (prep.skip) return prep.entry
  await attempt(vaultRoot, prep.entry, { ...opts, now }, ctx)
  return updateBugReports(vaultRoot, ctx, (reports) => patchReportOutcome(reports, prep.entry))
}

/** How many saved reports wait for the person to connect this Mac (Settings → Backup shows it). */
export async function countWaitingBugReports(vaultRoot, { now = new Date() } = {}, ctx = {}) {
  return (await readBugReports(vaultRoot, ctx)).filter((r) => waitsForConnect(r, now)).length
}

async function retryDueReports(vaultRoot, reports, when, opts, ctx) {
  const due = reports.filter((r) => isDue(r, when))
  let sent = 0
  for (const entry of due) {
    const copy = structuredClone(entry)
    // Waiting for Connect is not a failed send: start its count again.
    if (WAITING_FOR_CONNECT.has(copy.reason)) copy.attempts = 0
    await attempt(vaultRoot, copy, { ...opts, now: when.now }, ctx)
    await updateBugReports(vaultRoot, ctx, (latest) => patchReportOutcome(latest, copy))
    if (delivered(copy)) sent += 1
  }
  return { tried: due.length, sent }
}

async function retryDueFollowUps(vaultRoot, when, opts, ctx) {
  const reports = await readBugReports(vaultRoot, ctx)
  const followUps = reports.flatMap((entry) => (entry.followUps || []).map((fu) => ({ entry, fu })))
  const nextWhen = when.since === null && followUps.some(({ fu }) => waitsForConnect(fu, when.now))
    ? { ...when, since: await connectedSince(vaultRoot, ctx) }
    : when
  const due = followUps.filter(({ entry, fu }) => followUpIsDue(entry, fu, nextWhen))
  let sent = 0
  for (const { entry, fu } of due) {
    const fuCopy = structuredClone(fu)
    if (WAITING_FOR_CONNECT.has(fuCopy.reason)) fuCopy.attempts = 0
    await sendFollowUp(vaultRoot, entry, fuCopy, { ...opts, now: nextWhen.now }, ctx)
    await updateBugReports(vaultRoot, ctx, (latest) => patchFollowUpOutcome(latest, entry.id, fuCopy))
    if (delivered(fuCopy)) sent += 1
  }
  return { tried: due.length, sent }
}

/**
 * Retry saved reports: those whose last failure was passing (offline, busy, rate limited),
 * and, once this Mac is connected, those that were waiting for it. Safe to call often.
 * `connected: true` (right after Connect) sends every waiting report now, without the usual spacing.
 */
export async function retryPendingBugReports(vaultRoot, opts = {}, ctx = {}) {
  const now = opts.now || new Date()
  const reports = await readBugReports(vaultRoot, ctx)
  // A waiting send goes once the person has connected since it last tried, not before:
  // a sign-in a-6.org refused stays refused until they connect again.
  const waits = reports.some((item) => waitsForConnect(item, now))
  const when = { now, since: waits ? await connectedSince(vaultRoot, ctx) : null, connected: opts.connected }
  const reportStats = await retryDueReports(vaultRoot, reports, when, opts, ctx)
  // After the reports, so a follow-up that waited for its report goes in the same pass.
  const followUpStats = await retryDueFollowUps(vaultRoot, when, opts, ctx)
  return { tried: reportStats.tried + followUpStats.tried, sent: reportStats.sent + followUpStats.sent }
}

const delivered = (item) => item.status === 'sent' || item.status === 'received'

/** When this Mac last connected, if it is connected now; else null. */
async function connectedSince(vaultRoot, ctx) {
  const auth = await readCloudAuth(vaultRoot, ctx)
  const since = Date.parse(auth?.connectedAt || '')
  return isConnected(auth) && Number.isFinite(since) ? since : null
}

/** A saved send (report or follow-up) waiting for Connect goes once the Mac has connected since it last tried. */
function waitingIsDue(item, { now, since }) {
  return since !== null && waitsForConnect(item, now) && (!item.lastAttemptAt || Date.parse(item.lastAttemptAt) < since)
}

/** A saved send whose last failure was passing goes again, spaced out, for about a week. */
function transientIsDue(item, { now, connected }) {
  if (item.status !== 'pending' || !TRANSIENT.has(item.reason)) return false
  if ((item.attempts || 0) >= MAX_ATTEMPTS || now - new Date(item.createdAt) >= RETRY_WINDOW_MS) return false
  return Boolean(connected) || !item.lastAttemptAt || now - new Date(item.lastAttemptAt) >= RETRY_EVERY_MS
}

/** A newly saved pending entry left behind by a quit before its first send finished. */
function abandonedIsDue(item, { now }) {
  if (item.status !== 'pending' || item.reason != null || (item.attempts || 0) > 0) return false
  const age = now - new Date(item.createdAt)
  return age >= SEND_TIMEOUT_MS && age < RETRY_WINDOW_MS
}

const isDue = (item, when) => waitingIsDue(item, when) || transientIsDue(item, when) || abandonedIsDue(item, when)

function followUpIsDue(entry, fu, when) {
  if (!delivered(entry)) return false
  if (fu.status === 'pending' && fu.reason === 'report_not_sent') return when.now - new Date(fu.createdAt) < CONNECT_WINDOW_MS
  return isDue(fu, when)
}

// ── Follow-ups: the person's new words on a report this Mac already filed ──
//
// Saved on the report's entry first (entry.followUps), then sent to
// POST /api/bug-reports/{reportKey}/comments, where a-6.org checks the report
// key was filed by the same sign-in and adds the words to its issue as a
// comment. A follow-up waits for its report when the report has not gone yet,
// and for Connect like a report does. A 404 (no such route yet, or a report
// a-6.org does not hold for this sign-in) is said plainly and never retried.

export const followUpPath = (reportKey) => `/api/bug-reports/${encodeURIComponent(reportKey)}/comments`
const MAX_FOLLOW_UPS = 20

/** The saved report a reference names: its issue id (A6-900), its link, or its report key. Newest first. */
export function findBugReport(reports, ref) {
  const text = String(ref ?? '').trim().toLowerCase()
  if (!text) return null
  const issueId = text.match(/\b[a-z][a-z0-9]*-\d+\b/)?.[0]
  return [...reports].reverse().find((r) =>
    r.id?.toLowerCase() === text || (issueId && r.issue?.identifier?.toLowerCase() === issueId)) || null
}

/** Recent reports from this Mac to ask the person about, newest first. */
export function recentBugReports(reports, { now = new Date(), limit = 5 } = {}) {
  return [...reports].reverse()
    .filter((r) => now - new Date(r.createdAt) < CONNECT_WINDOW_MS)
    .slice(0, limit)
    .map((r) => ({ issueId: r.issue?.identifier || null, reportKey: r.id, title: r.report?.title || '', filedAt: r.createdAt }))
}

/** A 200/201 (added, or already there) or 202 (taken, not yet on the issue). */
function deliveredOutcome(status, body, now) {
  if (status === 202) return { status: 'received', reason: body?.reason || 'queued', sentAt: now.toISOString() }
  const comment = body?.comment?.url ? { id: body.comment.id || null, url: body.comment.url } : null
  return { status: 'sent', reason: null, sentAt: now.toISOString(), comment, duplicate: body?.status === 'duplicate' }
}

const reconnect = () => ({ status: 'pending', reason: 'reconnect' })
const rejected = (body, status) => ({ status: 'rejected', reason: 'rejected', lastError: scrubError(body?.error || `HTTP ${status}`) })
const FOLLOW_UP_FAILURES = {
  400: rejected,
  401: reconnect,
  403: reconnect,
  // No route yet, or a report a-6.org does not hold for this sign-in. Neither clears by itself.
  404: (body) => ({ status: 'unavailable', reason: body?.code === 'REPORT_NOT_FOUND' ? 'report_unknown' : 'not_supported' }),
  413: rejected,
  429: (body) => ({ status: 'pending', reason: 'rate_limited', retryAfterSeconds: Number(body?.retryAfterSeconds) || null }),
}

/** How the server's answer leaves a follow-up. */
function followUpOutcome(status, body, now) {
  if (status >= 200 && status <= 202) return deliveredOutcome(status, body, now)
  const failed = FOLLOW_UP_FAILURES[status]
  return failed ? failed(body, status) : { status: 'pending', reason: 'busy', lastError: `HTTP ${status}` }
}

/** One attempt to send a follow-up on a saved report. Updates `fu`; never throws. */
async function sendFollowUp(vaultRoot, entry, fu, { fetchImpl = globalThis.fetch, now = new Date() } = {}, ctx = {}) {
  if (entry.status === 'rejected') return Object.assign(fu, { status: 'rejected', reason: 'report_rejected' })
  if (!delivered(entry)) return Object.assign(fu, { status: 'pending', reason: 'report_not_sent' })
  fu.attempts = (fu.attempts || 0) + 1
  fu.lastAttemptAt = now.toISOString()
  const { token, ...notSignedIn } = await signIn(vaultRoot, { fetchImpl }, ctx)
  if (!token) return Object.assign(fu, { status: 'pending' }, notSignedIn)
  const client = describeClient(ctx.platform)
  let res
  try {
    res = await fetchImpl(`${betaOrigin(ctx.env)}${followUpPath(entry.id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ source: 'a6-local', followUpKey: fu.key, comment: fu.text, client: { app: 'a6-local', version: client.version, os: client.os } }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
  } catch (error) {
    return Object.assign(fu, { status: 'pending', reason: 'offline', lastError: scrubError(error.message) })
  }
  const body = await res.json?.().catch(() => null)
  fu.httpStatus = res.status
  return Object.assign(fu, followUpOutcome(res.status, body, now))
}

const squashWords = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The report a follow-up is for: the one `ref` names, or with none, the only recent one. */
function pickReport(reports, ref, recent) {
  if (ref) return findBugReport(reports, ref)
  return recent.length === 1 ? findBugReport(reports, recent[0].reportKey) : null
}

/** The same words already on this report (not ones that failed for good), to send once only. */
const sameFollowUp = (entry, words) => (entry.followUps || []).find((f) =>
  squashWords(f.text) === squashWords(words) && f.status !== 'rejected' && f.status !== 'unavailable')

function prepareFollowUp(reports, { ref, text }, now) {
  const recent = recentBugReports(reports, { now })
  const entry = pickReport(reports, ref, recent)
  if (!entry) return { changed: false, value: { skip: true, choices: recent } }
  const words = clean(text, 6000)
  const same = sameFollowUp(entry, words)
  if (same && same.status !== 'pending') {
    return { changed: false, value: { skip: true, entry: structuredClone(entry), followUp: { ...same, repeat: true } } }
  }
  const fu = same || { key: `fu-${randomUUID()}`, createdAt: now.toISOString(), status: 'pending', reason: null, attempts: 0, text: words }
  if (!same) entry.followUps = [...(entry.followUps || []), fu].slice(-MAX_FOLLOW_UPS)
  return { changed: !same, value: { skip: false, entry: structuredClone(entry), followUp: structuredClone(fu) } }
}

/**
 * Save the person's new words on a report this Mac filed, then try to send them.
 * `ref` names the report (issue id, link or report key); with none, the only recent report.
 * @returns {Promise<{ entry?: object, followUp?: object, choices?: object[] }>}
 *   `followUp` with status sent | received | pending | unavailable | rejected, and `repeat`
 *   for words already sent; or `choices` when it cannot tell which report (nothing saved or sent).
 */
export async function fileBugFollowUp(vaultRoot, input, opts = {}, ctx = {}) {
  const now = opts.now || new Date()
  const prep = await updateBugReports(vaultRoot, ctx, (reports) => prepareFollowUp(reports, input, now))
  if (prep.skip) {
    return prep.choices ? { choices: prep.choices } : { entry: prep.entry, followUp: prep.followUp }
  }
  await sendFollowUp(vaultRoot, prep.entry, prep.followUp, { ...opts, now }, ctx)
  return updateBugReports(vaultRoot, ctx, (reports) => patchFollowUpOutcome(reports, prep.entry.id, prep.followUp))
}
