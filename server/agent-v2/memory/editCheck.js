/**
 * "Did this turn's edits land?" — the in-turn half of editsLanded.js.
 *
 * Two facts, no instructions:
 * 1. Each board edit's tool result says plainly whether it landed:
 *    `{ ok: false, landed: false, reason: 'timed out waiting for the board' }`.
 *    A result is never marked landed unless the board confirmed it.
 * 2. After a tool round in which an edit did not land, one short line goes
 *    into the context before Em's next (usually final) reply:
 *    `[Board check] 1 of 2 edits landed. "Timeline" not added (timed out).`
 *
 * Shared with hosted: pure, no I/O, no model call. The loop wires it in.
 */

import {
  describeEditCall,
  isSupersededBatchError,
  OUTCOME,
  quoted,
  sameTarget,
  settleEdit,
  unapplied,
} from './editsLanded.js'

export const BOARD_CHECK_HEADER = '[Board check]'
export const BOARD_TIMEOUT_REASON = 'timed out waiting for the board'
const NAMES_PER_LINE = 3
const REASON_CHARS = 120
// Fields that read as success on a result the board did not confirm, or that
// `reason` already says.
const DROPPED_ON_FAILURE = ['success', 'note', 'deleted', 'updated', 'error', '_synthetic', 'ok', 'landed', 'reason']

function clip(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

function landedState(entry) {
  if (!entry) return null
  if (entry.confirmed === false) return false
  return entry.confirmed === true ? true : null
}

/** Plain reason for the tool result (full sentence fragment). */
function resultReason(entry, result) {
  const base = {
    timeout: BOARD_TIMEOUT_REASON,
    declined: 'the person chose not to apply it',
    unanswered: 'the approval went unanswered',
    stopped: 'stopped by the person before it ran',
    // The whole list left out: the tool's own sentence, which says it is not a failure to fix.
    locked: result?.error || entry.detail,
    unconfirmed: entry.detail || 'the board did not confirm it',
  }[entry.reason] || (entry.reason === 'error' && entry.detail ? entry.detail : null) || clip(result?.error, REASON_CHARS) || entry.detail || 'the board did not apply it'
  if (entry.kind === 'batch' && entry.applied > 0 && entry.applied < entry.n) {
    return `${entry.applied} of ${entry.n} changes applied; ${base}`
  }
  return base
}

/** Short reason for the board check line, in editsLanded's words. */
function lineReason(entry) {
  if (entry.reason === 'timeout') return 'timed out'
  if (entry.reason === 'error') return entry.detail ? `error: ${entry.detail}` : 'error'
  if (entry.reason === 'declined') return 'the person chose not to apply it'
  if (entry.reason === 'unanswered') return 'approval unanswered'
  if (entry.reason === 'stopped') return 'stopped'
  if (entry.reason === 'locked') return `locked, so left alone: ${entry.locked.join(', ')}`
  return 'not confirmed'
}

/**
 * The tool result the model sees for one board edit. Unchanged for calls that
 * are not board edits or that report no confirmation either way.
 */
export function factualEditResult(entry, result) {
  const landed = landedState(entry)
  if (landed === null || !result || typeof result !== 'object') return result
  if (landed) return { ok: true, landed: true, ...result }
  const rest = { ...result }
  for (const key of DROPPED_ON_FAILURE) delete rest[key]
  // A made-up id for something the board never created is not a handle.
  if (entry.kind === 'create' || entry.kind === 'connect') delete rest.id
  return { ok: false, landed: false, reason: resultReason(entry, result), ...rest, confirmed: false }
}

function isSupersededMiss(entry, laterEntries) {
  if (entry.confirmed !== false) return false
  return laterEntries.some((later) => sameTarget(entry, later))
    || isSupersededBatchError(entry, laterEntries)
}

/**
 * Track one turn's board edits. `settle(toolCall, result)` returns the result
 * to give the model; `line()` returns the board check line, or null when there
 * is nothing new to say.
 */
export function createTurnEditCheck({ index = null } = {}) {
  const entries = []
  let lastLine = null
  let reportedMiss = false

  function effective() {
    // A miss that was tried again counts once, as its latest attempt.
    return entries.filter((entry, i) => !isSupersededMiss(entry, entries.slice(i + 1)))
  }

  function summary() {
    const list = effective()
    const missing = list.filter((entry) => entry.confirmed === false)
    const total = list.reduce((sum, entry) => sum + (entry.n || 1), 0)
    const off = missing.reduce((sum, entry) => sum + unapplied(entry), 0)
    return {
      attempted: total,
      landed: Math.max(0, total - off),
      missing: missing.map((entry) => ({ text: `${quoted(entry)} ${OUTCOME[entry.kind]}`, reason: lineReason(entry) })),
    }
  }

  return {
    settle(toolCall, result) {
      let entry = null
      try {
        entry = describeEditCall(toolCall, index)
      } catch {
        entry = null
      }
      if (!entry) return result
      const settled = settleEdit(entry, result)
      entries.push(settled)
      return factualEditResult(settled, result)
    },
    summary,
    /** New line when the set of edits that did not land changed; else null. */
    line() {
      const facts = summary()
      if (!facts.missing.length && !reportedMiss) return null
      const shown = facts.missing.slice(0, NAMES_PER_LINE).map((item) => `${item.text} (${item.reason})`)
      const more = facts.missing.length - shown.length
      const detail = shown.length ? ` ${shown.join('; ')}${more ? `; +${more} more` : ''}.` : ''
      const text = `${BOARD_CHECK_HEADER} ${facts.landed} of ${facts.attempted} edit${facts.attempted === 1 ? '' : 's'} landed.${detail}`
      if (text === lastLine) return null
      lastLine = text
      if (facts.missing.length) reportedMiss = true
      return text
    },
  }
}
