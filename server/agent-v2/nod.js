/**
 * An occasional acknowledgement for a known long wait. Ordinary conversation
 * never arms it, regardless of how long the model takes. An optional composer
 * prepares one contextual line during the existing wait; it never delays it.
 * The line stays outside the agent's reply and tool/promise detection.
 */
import { validateNodLine } from './nodLine.js'

export const NOD_AFTER_MS = 10_000
export const NOD_QUIET_MS = 1500
export const NOD_FIXED_LINE = "I'm still working through this."

// These tools do their expensive work in this turn. Background job starters
// return immediately and must not arm a waiting message.
const LONG_WAIT_TOOLS = new Set(['search_and_create_document', 'create_canvas_image'])

export function nodEnabled(env = process.env) {
  return env.A6_NOD !== '0'
}

export function nodAfterMs(env = process.env) {
  return envMs(env.A6_NOD_AFTER_MS, NOD_AFTER_MS, 0, 60_000)
}

export function nodQuietMs(env = process.env) {
  return envMs(env.A6_NOD_QUIET_MS, NOD_QUIET_MS, 0, 6000)
}

function envMs(raw, fallback, min, max) {
  const n = Number(raw)
  if (raw == null || raw === '' || !Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function createNod({
  out,
  enabled = true,
  signal = null,
  startedAt = Date.now(),
  afterMs = NOD_AFTER_MS,
  quietMs = NOD_QUIET_MS,
  composeLine = null,
}) {
  const since = () => Date.now() - startedAt
  let state = enabled ? 'pending' : 'off'
  let readyMs = null
  let shownMs = null
  let firstRealTextMs = null
  let separated = false
  let timer = null
  let candidate = null
  let line = NOD_FIXED_LINE
  const composer = new AbortController()

  function clear() {
    if (timer != null) clearTimeout(timer)
    timer = null
    composer.abort()
    signal?.removeEventListener('abort', stop)
  }

  function stop() {
    if (state === 'pending') state = 'discarded'
    clear()
  }

  if (signal?.aborted) stop()
  else if (state === 'pending') signal?.addEventListener('abort', stop, { once: true })

  function expectLongWait(activity) {
    if (state !== 'pending' || readyMs != null) return
    readyMs = since()
    timer = setTimeout(() => {
      if (state !== 'pending') return
      state = 'shown'
      shownMs = since()
      line = candidate || NOD_FIXED_LINE
      clear()
      out.write({ type: 'content', content: line })
    }, Math.max(0, afterMs))
    if (composeLine) {
      Promise.resolve().then(() => {
        if (!composer.signal.aborted) return composeLine({ activity, signal: composer.signal })
      }).then(value => {
        if (state === 'pending') candidate = validateNodLine(value)
      }).catch(() => {})
    }
  }

  function realText() {
    if (firstRealTextMs == null) {
      firstRealTextMs = since()
      if (state === 'shown' && firstRealTextMs - shownMs < quietMs) state = 'retracted'
    }
    if (state === 'pending') stop()
  }

  function visible(answer = '') {
    const body = String(answer || '').trim()
    if (state !== 'shown') return String(answer || '')
    return body ? `${line}\n\n${body}` : line
  }

  const writer = {
    write(event) {
      if (event?.type === 'content' && typeof event.content === 'string' && event.content.trim()) {
        const wasShown = state === 'shown'
        realText()
        if (wasShown && state === 'retracted') {
          out.write({ type: 'content_set', content: event.content.replace(/^\s+/, '') })
          return
        }
        if (state === 'shown' && !separated) {
          separated = true
          out.write({ ...event, content: `${/^\s/.test(event.content) ? '' : '\n\n'}${event.content}` })
          return
        }
      } else if (event?.type === 'content_set') {
        const body = typeof event.content === 'string' ? event.content : ''
        if (body.trim()) realText()
        if (state === 'shown') {
          separated = body.trim() ? true : separated
          out.write({ ...event, content: visible(body) })
          return
        }
      } else if (event?.type === 'error' || event?.type === 'done') {
        stop()
      }
      out.write(event)
    },
    end() { stop(); out.end?.() },
  }

  return {
    writer,
    // Reflective/deliberate conversation alone is not evidence of a long wait.
    noteEffort(mode) { if (mode === 'deep_research') expectLongWait('Working through a request that needs extended research.') },
    noteTool(name) {
      if (LONG_WAIT_TOOLS.has(name)) expectLongWait(name === 'create_canvas_image'
        ? 'An image generation operation has started.' : 'A web research and document operation has started.')
    },
    note() {
      return state === 'shown' ? `You already told the person: "${line}". Continue with the answer directly.` : null
    },
    visible,
    stop,
    shown: () => state === 'shown',
    summary() {
      return {
        status: state === 'pending' ? 'discarded' : state,
        source: readyMs == null ? null : line === NOD_FIXED_LINE ? 'fixed' : 'model',
        readyMs,
        shownMs,
        firstRealTextMs: state === 'off' ? null : firstRealTextMs,
      }
    },
  }
}
