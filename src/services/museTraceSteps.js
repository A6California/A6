/**
 * Shapes Em's trace trail for the sidebar, the way hosted A6 beta does:
 * one or two live lines while Em works, then one quiet expandable line.
 * Pure helpers so the panel and tests share one rule.
 */

/** Display form of a trace line: single spaces, no trailing full stop. */
export function cleanTraceLine(line) {
  return String(line || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
}

/** Beta drops these placeholders from the step list. */
const PLACEHOLDERS = new Set(['thinking', 'thinking…', 'thinking...', 'done'])

function cleanSteps(traces) {
  return (Array.isArray(traces) ? traces : [])
    .map(cleanTraceLine)
    .filter((text) => text && !PLACEHOLDERS.has(text.toLowerCase()))
}

/**
 * Folds repeats into counted rows. A line repeated back to back becomes one
 * row; a repeating pair (the "Adding shapes / Placing note" rhythm) becomes
 * its two rows, each with the repeat count.
 *
 * @param {string[]} traces
 * @returns {{ text: string, count: number }[]}
 */
export function collapseTraceSteps(traces) {
  const steps = cleanSteps(traces)
  const out = []
  let i = 0
  while (i < steps.length) {
    let run = 1
    while (steps[i + run] === steps[i]) run += 1
    if (run > 1) {
      out.push({ text: steps[i], count: run })
      i += run
      continue
    }
    const a = steps[i]
    const b = steps[i + 1]
    let pairs = 0
    if (b !== undefined && b !== a) {
      pairs = 1
      while (steps[i + pairs * 2] === a && steps[i + pairs * 2 + 1] === b) pairs += 1
    }
    if (pairs > 1) {
      out.push({ text: a, count: pairs }, { text: b, count: pairs })
      i += pairs * 2
      continue
    }
    out.push({ text: a, count: 1 })
    i += 1
  }
  return out
}

/**
 * At most two lines while Em works: the step before (dimmed) and the
 * current activity (with the pulse). Transient heartbeats count as current.
 *
 * @param {string[]} traces
 * @param {string} [activity]
 * @returns {{ text: string, current: boolean }[]}
 */
export function liveTraceLines(traces, activity) {
  const steps = cleanSteps(traces)
  const now = cleanTraceLine(activity)
  const lines = [...steps]
  if (now && lines[lines.length - 1] !== now) lines.push(now)
  const tail = lines.slice(-2)
  return tail.map((text, idx) => ({ text, current: idx === tail.length - 1 }))
}

/**
 * The single collapsed line after the turn: the last step, plus a step
 * count when there is more than one row to open.
 *
 * @param {string[]} traces
 * @returns {{ label: string, count: number, rows: { text: string, count: number }[] } | null}
 */
export function traceSummary(traces) {
  const rows = collapseTraceSteps(traces)
  if (!rows.length) return null
  return { label: rows[rows.length - 1].text, count: rows.length, rows }
}

/**
 * Turn duration for the trace line: "8s", "42s", "1m 05s". Under a second
 * (or no time at all) gives '' so nothing shows.
 *
 * @param {number} ms
 * @returns {string}
 */
export function formatTurnDuration(ms) {
  const total = Math.floor(Number(ms) / 1000)
  if (!Number.isFinite(total) || total < 1) return ''
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  return `${minutes}m ${String(total % 60).padStart(2, '0')}s`
}

/**
 * Model and reasoning effort label for Em's trace trail.
 *
 * `full` goes inside the expanded trace list on every turn; `compact` goes on
 * the collapsed trace line only when high effort (`#high` or deep research) ran,
 * so everyday Auto turns stay quiet.
 *
 * @param {{ model?: string, effort?: string, effortOverride?: string }} info
 * @returns {{ full: string, compact: string, highlight: boolean } | null}
 */
export function formatTurnModelMeta({ model, effort, effortOverride } = {}) {
  const name = String(model || '').trim()
  if (!name) return null
  const shortName = name.includes('/') ? name.split('/').pop() : name
  const effortWord = effort === 'high' || effort === 'medium' || effort === 'low' ? effort : ''
  const tagNote = effortOverride === 'high' ? ' (#high)' : effortOverride === 'low' ? ' (#fast)' : ''
  const full = `${name}${effortWord ? ` · ${effortWord} effort` : ''}${tagNote}`
  const compact = `${shortName}${effortWord ? ` · ${effortWord}` : ''}`
  const highlight = effortOverride === 'high' || effort === 'high'
  return { full, compact, highlight }
}

/**
 * The quiet line under a finished turn when some of Em's board edits did not
 * land, from the loop's `board_check` event. Null when everything landed, so
 * the user never relies on Em's words alone.
 *
 * @param {{ attempted?: number, landed?: number, missing?: { text: string, reason: string }[] } | null} check
 * @returns {{ label: string, rows: string[] } | null}
 */
export function missedEditsLine(check) {
  const attempted = Math.max(0, Number(check?.attempted) || 0)
  const landed = Math.max(0, Number(check?.landed) || 0)
  const off = Math.max(0, attempted - landed)
  if (!off) return null
  const rows = (Array.isArray(check?.missing) ? check.missing : [])
    .map((item) => cleanTraceLine(`${item?.text || ''}${item?.reason ? ` (${item.reason})` : ''}`))
    .filter(Boolean)
  const why = visibleMissReason(rows[0])
  const label = `${off} edit${off === 1 ? '' : 's'} didn't land${why ? `: ${why}` : ''}`
  return { label, rows }
}

function visibleMissReason(row) {
  const match = /\(([^)]*)\)\s*$/.exec(String(row || ''))
  const reason = String(match?.[1] || '').replace(/^error:\s*/i, '').trim()
  if (!reason || reason === 'not confirmed') return reason === 'not confirmed' ? 'the board did not say why' : ''
  return reason.length > 90 ? `${reason.slice(0, 89).trimEnd()}…` : reason
}

/** The runtime's word on a stopped reply, saved at the end of its text (src/runtime/muse.js). */
const STOPPED_TAIL = /\s*\(Stopped\.\)\s*$/

/** The line under a reply the page cut off: reloaded or closed before Em finished. */
export const INTERRUPTED_LINE = 'Interrupted: the page reloaded or closed before Em finished.'

/**
 * A reply's words as the chat shows them. A stop is said once: the trail
 * already says "Stopped" (you pressed Stop), or the interrupted line does
 * (the page reloaded), so the runtime's "(Stopped.)" tail is left out there.
 */
export function replyText(message) {
  const text = String(message?.content || '')
  if (message?.role !== 'assistant' || !STOPPED_TAIL.test(text)) return text
  const stoppedTrail = traceSummary(message.traces || message.actions || [])?.label === 'Stopped'
  return stoppedTrail || message.interrupted ? text.replace(STOPPED_TAIL, '') : text
}
