/**
 * The runtime event stream (`GET /api/muse/events`), shared by every part of
 * the window that cares: the Em panel, the sidebar badges, the app shell.
 * One EventSource per window; it reconnects on its own.
 */

const listeners = new Set()
let source = null

function dispatch(message) {
  let event
  try { event = JSON.parse(message.data) } catch { return }
  for (const listener of [...listeners]) {
    try { listener(event) } catch { /* one listener never breaks the others */ }
  }
}

function open() {
  if (source || typeof window === 'undefined' || typeof window.EventSource !== 'function') return
  source = new window.EventSource('/api/muse/events')
  source.onmessage = dispatch
}

function closeIfIdle() {
  if (listeners.size || !source) return
  source.close()
  source = null
}

export function subscribeEmEvents(listener) {
  listeners.add(listener)
  open()
  return () => {
    listeners.delete(listener)
    closeIfIdle()
  }
}

/** Tests and the Playwright harness can push an event as if the runtime sent it. */
export function emitEmEventForTest(event) {
  dispatch({ data: JSON.stringify(event) })
}

async function getJson(path) {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export function fetchBoardJobs(surfaceId) {
  return getJson(`/api/muse/jobs?${new URLSearchParams({ surfaceId })}`)
}

/** Ready results per board. `launch` asks for the one launch reminder too. */
export function fetchReadyBoards({ launch = false } = {}) {
  return getJson(`/api/muse/jobs/ready${launch ? '?launch=1' : ''}`)
}

export async function ackJobOps(jobId, appliedOpIds) {
  const res = await fetch('/api/muse/jobs/ack', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId, appliedOpIds }),
  })
  return res.json().catch(() => ({}))
}

/** Drop a finished result before it is placed (the person said no). */
export async function discardJob(jobId) {
  const res = await fetch('/api/muse/jobs/discard', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId }),
  })
  return res.json().catch(() => ({}))
}
