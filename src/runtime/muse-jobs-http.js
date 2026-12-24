/**
 * Background job routes for the open window.
 *
 *   GET  /api/muse/events               runtime event stream (SSE)
 *   GET  /api/muse/jobs?surfaceId=      running + ready jobs for one board
 *   GET  /api/muse/jobs/ready           ready results per board (+ the one launch reminder)
 *   POST /api/muse/jobs/ack             the window placed these ops
 *   POST /api/muse/jobs/discard         drop a finished result before it is placed
 *   POST /api/muse/jobs/place           hand finished create ops to the open window
 *
 * The window is the only writer of an open board, so the runtime never
 * applies a result itself: it holds it until a window on that board asks.
 */
import { readJsonBody } from './request.js'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Routes that settle one job's waiting ops: placed by the window, or discarded. */
const SETTLE_ROUTES = {
  '/api/muse/jobs/ack': (runner, jobId, body) => runner.ack(jobId, Array.isArray(body.appliedOpIds) ? body.appliedOpIds : []),
  '/api/muse/jobs/discard': (runner, jobId) => runner.discard(jobId),
}

async function settleJob(req, res, runner, settle) {
  const body = await readJsonBody(req)
  const jobId = String(body.jobId || '').trim()
  if (!jobId) {
    sendJson(res, 400, { error: 'jobId required' })
    return
  }
  const result = await settle(runner, jobId, body)
  sendJson(res, result.error ? 404 : 200, result)
}

export async function handleEmJobsApi(req, res, _vaultRoot, ctx = {}) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/muse/events') {
    if (!ctx.events) {
      sendJson(res, 503, { error: 'Event stream unavailable' })
      return true
    }
    ctx.events.serve(req, res)
    return true
  }

  if (!path.startsWith('/api/muse/jobs')) return false
  const runner = ctx.jobRunner
  if (!runner) {
    sendJson(res, 503, { error: 'Job runner unavailable' })
    return true
  }

  if (req.method === 'GET' && path === '/api/muse/jobs') {
    const surfaceId = String(url.searchParams.get('surfaceId') || '').trim()
    if (!surfaceId) {
      sendJson(res, 400, { error: 'surfaceId required' })
      return true
    }
    sendJson(res, 200, { surfaceId, ...(await runner.boardJobs(surfaceId)) })
    return true
  }

  if (req.method === 'GET' && path === '/api/muse/jobs/ready') {
    const boards = await runner.readyBoards()
    const reminder = url.searchParams.get('launch') === '1' ? await runner.takeReminder() : null
    sendJson(res, 200, { boards, reminder })
    return true
  }

  if (req.method === 'POST' && path === '/api/muse/jobs/place') {
    const body = await readJsonBody(req)
    const surfaceId = String(body.surfaceId || '').trim()
    const operations = Array.isArray(body.operations) ? body.operations : null
    if (!surfaceId || !operations?.length || operations.length > 80) {
      sendJson(res, 400, { error: 'surfaceId and up to 80 operations are required' })
      return true
    }
    if (operations.some((op) => op?.actionType !== 'create' || !op.params)) {
      sendJson(res, 400, { error: 'Only create operations can be handed to the open window' })
      return true
    }
    const placed = await runner.placeReady({
      surfaceId,
      title: String(body.title || 'References').slice(0, 120),
      operations,
    })
    sendJson(res, 200, { ok: true, ...placed })
    return true
  }

  const settle = req.method === 'POST' && SETTLE_ROUTES[path]
  if (settle) {
    await settleJob(req, res, runner, settle)
    return true
  }

  sendJson(res, 404, { error: 'not found' })
  return true
}
