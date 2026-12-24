import { betaOrigin, disconnect, finishConnect, isConnected, readCloudAuth, startConnect } from '../sync/cloud-auth.js'
import { runCloudSync } from '../sync/cloud-push.js'
import { readSyncState, writeSyncState } from '../sync/cloud-sync.js'
import { countWaitingBugReports, retryPendingBugReports } from '../sync/bug-reports.js'

/**
 * Cloud backup to A6 Beta (Settings → Backup).
 *
 *   GET  /api/cloud/status                → { connected, origin, nightly, lastRun, running, progress, waitingReports }
 *   POST /api/cloud/connect               → { authorizeUrl }   open it in the browser
 *   GET  /api/cloud/callback?code&state   ← Beta sends the browser back here
 *   POST /api/cloud/settings { nightly }  → status
 *   POST /api/cloud/sync-now              → { ok, lastRun }
 *   POST /api/cloud/disconnect            → status
 *
 * POSTs must be JSON, so a web page cannot fire them at 127.0.0.1 without a
 * CORS preflight this runtime never answers.
 */

const running = new Map()
const progress = new Map()

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function sendPage(res, status, title, text) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  res.end(`<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<body style="font:16px/1.5 -apple-system,Inter,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1f1d1a">
<h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(text)}</p></body>`)
}

async function readJson(req) {
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || '').trim())) return null
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return null
  }
}

function loopbackHost(req) {
  const host = String(req.headers.host || '')
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ? host : null
}

/** One backup at a time per vault; the nightly run and "Back up now" share it. */
export function syncOnce(vaultRoot, opts, ctx) {
  if (running.has(vaultRoot)) return running.get(vaultRoot)
  progress.set(vaultRoot, { done: 0, total: 0, current: null })
  const onProgress = (p) => progress.set(vaultRoot, p)
  const job = runCloudSync(vaultRoot, { ...opts, onProgress }, ctx).finally(() => {
    running.delete(vaultRoot)
    progress.delete(vaultRoot)
  })
  running.set(vaultRoot, job)
  return job
}

async function status(vaultRoot, ctx) {
  const auth = await readCloudAuth(vaultRoot, ctx)
  const state = await readSyncState(vaultRoot, ctx.env, ctx.platform)
  return {
    connected: isConnected(auth),
    origin: betaOrigin(ctx.env),
    connectedAt: auth.connectedAt || null,
    nightly: state.settings.nightly !== false,
    lastRun: state.lastRun,
    running: running.has(vaultRoot),
    progress: progress.get(vaultRoot) || null,
    // Bug reports and 👎 saved on this Mac until it connects (src/sync/bug-reports.js).
    waitingReports: await countWaitingBugReports(vaultRoot, {}, ctx).catch(() => 0),
  }
}

/** Reports that waited for this connection go now. */
function sendWaitingReports(vaultRoot, fetchImpl, ctx) {
  const sending = retryPendingBugReports(vaultRoot, { fetchImpl: ctx.bugReportFetch || fetchImpl, connected: true }, ctx).catch(() => null)
  ctx.onWaitingReportsSent?.(sending)
}

export async function handleCloudApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  const fetchImpl = ctx.cloudFetch || globalThis.fetch

  if (req.method === 'GET' && path === '/api/cloud/status') {
    send(res, 200, await status(vaultRoot, ctx))
    return true
  }

  if (req.method === 'GET' && path === '/api/cloud/callback') {
    const error = url.searchParams.get('error')
    if (error) {
      sendPage(res, 200, 'Not connected', 'You chose not to connect. You can close this tab.')
      return true
    }
    try {
      await finishConnect(vaultRoot, { code: url.searchParams.get('code'), state: url.searchParams.get('state'), fetchImpl }, ctx)
      // First backup right away, so the person sees it work.
      syncOnce(vaultRoot, { fetchImpl, reason: 'connected' }, ctx).catch(() => {})
      sendWaitingReports(vaultRoot, fetchImpl, ctx)
      sendPage(res, 200, 'Connected to A6 Beta', 'Your boards are backing up now. You can close this tab and go back to A6.')
    } catch (err) {
      sendPage(res, 400, 'Could not connect', err.message)
    }
    return true
  }

  if (req.method !== 'POST' || !path.startsWith('/api/cloud/')) return false
  const body = await readJson(req)
  if (body === null) {
    send(res, 415, { error: 'Send JSON' })
    return true
  }

  if (path === '/api/cloud/connect') {
    const host = loopbackHost(req)
    if (!host) {
      send(res, 400, { error: 'Open A6 at 127.0.0.1 to connect' })
      return true
    }
    try {
      const redirectUri = `http://${host.replace(/^localhost/, '127.0.0.1')}/api/cloud/callback`
      send(res, 200, await startConnect(vaultRoot, { redirectUri, fetchImpl }, ctx))
    } catch (err) {
      send(res, 502, { error: err.message })
    }
    return true
  }

  if (path === '/api/cloud/settings') {
    const state = await readSyncState(vaultRoot, ctx.env, ctx.platform)
    if (typeof body.nightly === 'boolean') state.settings.nightly = body.nightly
    await writeSyncState(vaultRoot, state, ctx.env, ctx.platform)
    send(res, 200, await status(vaultRoot, ctx))
    return true
  }

  if (path === '/api/cloud/sync-now') {
    send(res, 200, await syncOnce(vaultRoot, { fetchImpl, reason: 'manual' }, ctx))
    return true
  }

  if (path === '/api/cloud/disconnect') {
    await disconnect(vaultRoot, ctx)
    send(res, 200, await status(vaultRoot, ctx))
    return true
  }

  return false
}
