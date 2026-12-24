import { isBoardRoute, surfaceHref } from '../../shared/surfaceRoute.js'
import { readyNotificationText } from '../services/museJobDelivery.js'
import { desktopTurnNotification } from '../services/emBoardActivity.js'

/**
 * Mac notifications for background work the person asked for.
 *
 * The Electron host listens to the runtime event stream (the same
 * `GET /api/muse/events` the window uses), so this works whether the app
 * embedded the server, spawned `a6 serve`, or attached to one already running.
 *
 * Rule: every research job, schedule, one-off check-in, and long Em turn that
 * finishes or waits to land on a board counts as asked-for work. Notify when
 * A6 is not in front; a click opens A6 on that board.
 * Progress, failures and anything Em did on its own never notify.
 */
export function desktopJobNotification(event, { focused = false } = {}) {
  if (focused) return null
  if (event?.type === 'job_ready') {
    const route = event.href || surfaceHref(event.surfaceId)
    if (!isBoardRoute(route)) return null
    return { ...readyNotificationText(event), route, jobId: event.jobId || null }
  }
  const turn = desktopTurnNotification(event, { focused })
  return turn ? { ...turn, jobId: null } : null
}

/** Split an SSE text buffer into complete `data:` events; returns the rest. */
export function parseSseBuffer(buffer) {
  const events = []
  let rest = buffer
  let end
  while ((end = rest.indexOf('\n\n')) >= 0) {
    const block = rest.slice(0, end)
    rest = rest.slice(end + 2)
    for (const line of block.split('\n')) {
      if (!line.startsWith('data: ')) continue
      try { events.push(JSON.parse(line.slice(6))) } catch { /* skip */ }
    }
  }
  return { events, rest }
}

/**
 * Follow the runtime event stream until stopped, reconnecting after drops
 * (the runtime restarting, the Mac waking from sleep).
 */
export function watchRuntimeEvents(baseUrl, onEvent, { fetchImpl = fetch, retryMs = 3_000 } = {}) {
  let stopped = false
  let controller = null
  const origin = new URL(baseUrl).origin

  async function run() {
    while (!stopped) {
      controller = new AbortController()
      try {
        const res = await fetchImpl(`${origin}/api/muse/events`, { signal: controller.signal })
        if (!res.ok || !res.body) throw new Error(`events ${res.status}`)
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const parsed = parseSseBuffer(buffer + decoder.decode(value, { stream: true }))
          buffer = parsed.rest
          for (const event of parsed.events) onEvent(event)
        }
      } catch {
        // Dropped or not up yet; try again shortly.
      }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }

  run()
  return () => {
    stopped = true
    controller?.abort()
  }
}
