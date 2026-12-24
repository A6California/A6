import { buildReport, fileBugReport } from '../sync/bug-reports.js'
import { isTurnRow, readTurnJournal } from './turn-journal.js'

/**
 * The "Report a bug" button in the top bar (src/components/BugReportPanel.jsx).
 *
 *   POST /api/bug-reports { text, severity?, surfaceId? } → { status, reason, issue, repeat, duplicate }
 *
 * The same door as Em's report_bug, without Em: the report is saved on this Mac
 * first (src/sync/bug-reports.js), then sent to a-6.org if this Mac is
 * connected. `status` says what happened: sent | received | pending | rejected.
 *
 * What goes: the person's words, how bad they said it is, the kind of board,
 * and the last Em turn on this board (ids and tool names) when it ran in the
 * last half hour. Never board content or chat text.
 *
 * POSTs must be JSON, so a web page cannot fire them at 127.0.0.1 without a
 * CORS preflight this runtime never answers.
 */

const BODY_MAX = 64 * 1024
const TEXT_MAX = 6000
const TITLE_MAX = 80
const RECENT_TURN_MS = 30 * 60 * 1000
const SEVERITIES = new Set(['blocker', 'major', 'minor'])

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || '').trim())) return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_MAX) return null
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null
  } catch {
    return null
  }
}

/** The report's title: its first line, cut short. The whole text is the description. */
export function titleFromText(text) {
  const squash = (t) => String(t || '').replace(/\s+/g, ' ').trim()
  const firstLine = squash(String(text || '').split(/\r?\n/).find((line) => line.trim()))
  const title = firstLine.length >= 3 ? firstLine : squash(text)
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title
}

/** The newest Em turn on this board from the last half hour, or null. */
export async function recentTurnOn(vaultRoot, surfaceId, ctx = {}, now = Date.now()) {
  if (!surfaceId) return null
  const rows = await readTurnJournal(vaultRoot, ctx).catch(() => [])
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]
    if (!isTurnRow(row) || row.surfaceId !== surfaceId) continue
    return now - Date.parse(row.at) <= RECENT_TURN_MS ? row : null
  }
  return null
}

export async function reportArgsFromBody(vaultRoot, body, ctx = {}, now = Date.now()) {
  const text = String(body.text || '').trim().slice(0, TEXT_MAX)
  const surfaceId = typeof body.surfaceId === 'string' ? body.surfaceId : null
  const turn = await recentTurnOn(vaultRoot, surfaceId, ctx, now)
  return {
    title: titleFromText(text),
    description: text,
    severity: SEVERITIES.has(body.severity) ? body.severity : 'unsure',
    surfaceId: surfaceId || 'home',
    via: 'bug-report',
    ...(turn ? {
      turnId: turn.turnId,
      traceId: turn.traceId,
      profile: turn.profile,
      recentTools: Array.isArray(turn.tools) ? turn.tools : [],
      recentErrors: turn.error ? [turn.error] : [],
    } : {}),
  }
}

export async function handleBugReportApi(req, res, vaultRoot, ctx = {}) {
  const path = new URL(req.url, 'http://127.0.0.1').pathname
  if (path !== '/api/bug-reports') return false
  if (req.method !== 'POST') {
    send(res, 405, { error: 'Use POST' })
    return true
  }
  const body = await readJson(req)
  if (body === null) {
    send(res, 415, { error: 'Send a JSON report under 64 KB' })
    return true
  }
  if (String(body.text || '').trim().length < 3) {
    send(res, 400, { error: 'Say what went wrong' })
    return true
  }
  const fileCtx = { env: ctx.env, platform: ctx.platform }
  const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
  try {
    const report = await buildReport(vaultRoot, await reportArgsFromBody(vaultRoot, body, fileCtx, now.getTime()), fileCtx)
    const entry = await fileBugReport(vaultRoot, report, { fetchImpl: ctx.bugReportFetch, now }, fileCtx)
    send(res, 200, {
      status: entry.status,
      reason: entry.reason || null,
      issue: entry.issue || null,
      repeat: Boolean(entry.repeat),
      duplicate: Boolean(entry.duplicate),
    })
  } catch (error) {
    console.error('[bug-reports] could not save:', error?.message)
    send(res, 500, { error: 'Could not save the report' })
  }
  return true
}
