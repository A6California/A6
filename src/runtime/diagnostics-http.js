import { recordError } from '../lib/error-journal.js'
import { betaOrigin } from '../sync/cloud-auth.js'
import { readDiagnosticsState, sendDiagnostics, setDiagnosticsEnabled } from '../sync/diagnostics.js'

const ERROR_BODY_MAX = 64 * 1024

/**
 * Share diagnostics with A6 (Settings → Privacy and Feedback).
 *
 *   GET  /api/diagnostics/status                → { enabled, origin, since, lastRun }
 *   POST /api/diagnostics/settings { enabled }  → status
 *   POST /api/diagnostics/send-now              → { sent, lastRun }
 *   POST /api/diagnostics/error { message, stack, … } → 204 (window error, written to app-data whether or not sharing is on)
 *
 * POSTs must be JSON, so a web page cannot flip the switch at 127.0.0.1
 * without a CORS preflight this runtime never answers.
 */

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readJson(req, maxBytes = Infinity) {
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || '').trim())) return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) return null
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return null
  }
}

async function status(vaultRoot, ctx) {
  const state = await readDiagnosticsState(vaultRoot, ctx)
  return {
    enabled: state.enabled,
    origin: betaOrigin(ctx.env),
    since: state.enabled ? state.since : null,
    lastRun: state.enabled ? state.lastRun : null,
  }
}

export async function handleDiagnosticsApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  const fetchImpl = ctx.diagnosticsFetch || globalThis.fetch

  if (req.method === 'GET' && path === '/api/diagnostics/status') {
    send(res, 200, await status(vaultRoot, ctx))
    return true
  }

  if (req.method !== 'POST' || !path.startsWith('/api/diagnostics/')) return false

  if (path === '/api/diagnostics/error') {
    const report = await readJson(req, ERROR_BODY_MAX)
    if (report === null || typeof report !== 'object' || Array.isArray(report)) {
      send(res, 415, { error: 'Send a JSON error report under 64 KB' })
      return true
    }
    recordError(vaultRoot, {
      source: 'renderer',
      name: report.name,
      message: report.message,
      stack: report.stack,
      componentStack: report.componentStack,
      breadcrumbs: Array.isArray(report.breadcrumbs) ? report.breadcrumbs : [],
      chunkIds: report.chunkIds && typeof report.chunkIds === 'object' ? report.chunkIds : {},
      handled: report.handled === true,
      app: { runtime: 'browser', shell: report.shell === 'desktop' ? 'desktop' : 'browser' },
    }, ctx)
    res.writeHead(204)
    res.end()
    return true
  }

  const body = await readJson(req)
  if (body === null) {
    send(res, 415, { error: 'Send JSON' })
    return true
  }

  if (path === '/api/diagnostics/settings') {
    if (typeof body.enabled !== 'boolean') {
      send(res, 400, { error: 'enabled must be true or false' })
      return true
    }
    await setDiagnosticsEnabled(vaultRoot, body.enabled, ctx)
    send(res, 200, await status(vaultRoot, ctx))
    return true
  }

  if (path === '/api/diagnostics/send-now') {
    send(res, 200, await sendDiagnostics(vaultRoot, { fetchImpl, force: true }, ctx))
    return true
  }

  return false
}
