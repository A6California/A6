/**
 * Durable Em milestone events (A6-304).
 *
 * Distinct from transient heartbeats (`thinking` + transient:true) and raw
 * `tool_invoked` telemetry. Emit only after a fully confirmed tool/stage
 * result — never from elapsed-time guesses, queued jobs, or partial applies.
 */

/** Tools whose confirmed results can back a user-visible milestone. */
export const MILESTONE_ELIGIBLE_TOOLS = new Set([
  'create_shape',
  'update_shape',
  'edit_shape_content',
  'transform_content',
  'execute_canvas_program',
  'delete_shapes',
  'connect_shapes',
  'mind_map',
  'create_canvas_image',
])

/** Soft cap so compound turns stay at opening + 1–2 milestones + closing. */
export const MAX_TURN_MILESTONES = 2

const ASYNC_INCOMPLETE_STATUSES = new Set([
  'queued',
  'pending',
  'running',
  'started',
  'in_progress',
  'processing',
  'preview',
])

/** A flag on the result says it failed, is unverified, partial or synthetic. */
function hasStoppingFlag(result) {
  return Boolean(
    result.error ||
    result.success === false ||
    result.verified === false ||
    // Explicit confirmation flags from canvas tools (create_shape, execute_canvas_program).
    result.confirmed === false ||
    result.partial === true ||
    result.incomplete === true ||
    result._synthetic === true,
  )
}

/** The status or phase names async work that has not finished. */
function isInFlight(result) {
  const status = typeof result.status === 'string' ? result.status.toLowerCase() : ''
  if (status && ASYNC_INCOMPLETE_STATUSES.has(status)) return true
  const phase = typeof result.phase === 'string' ? result.phase.toLowerCase() : ''
  return Boolean(phase && ASYNC_INCOMPLETE_STATUSES.has(phase))
}

/** Queued / background work is not a confirmed stage result. */
function isUnfinishedJob(result) {
  return Boolean(result.jobId && result.confirmed !== true && result.done !== true && result.status !== 'done')
}

/** Partial batch applies (some ops failed). */
function isPartialBatch(result) {
  if (typeof result.failed === 'number' && result.failed > 0) return true
  return (
    typeof result.requested === 'number' &&
    typeof result.applied === 'number' &&
    result.applied < result.requested
  )
}

/**
 * True when the result is still in-flight / partial and must not back a
 * success milestone chapter.
 *
 * @param {object} result
 * @returns {boolean}
 */
export function isUnconfirmedOrPartialResult(result) {
  if (!result || typeof result !== 'object') return true
  return hasStoppingFlag(result) || isInFlight(result) || isUnfinishedJob(result) || isPartialBatch(result)
}

const listLength = (value) => (Array.isArray(value) ? value.length : 0)

/** create_shape: a real id ("created" is a placeholder). */
function createdShapeEvidence(result) {
  return Boolean(result.id) && result.id !== 'created' && result.confirmed !== false
}

/** Edits, connections and mind maps: an id, ids, or an explicit yes. */
function changedShapeEvidence(result) {
  return Boolean(
    result.id ||
    listLength(result.ids) > 0 ||
    result.confirmed === true ||
    result.success === true,
  )
}

/**
 * Program tool is explicit about confirmation — never treat applied>0 alone
 * as enough when confirmed is missing/false.
 */
function programEvidence(result) {
  if (result.confirmed !== true) return false
  const confirmedCount = Number(result.confirmedCount ?? result.applied ?? 0)
  return confirmedCount > 0 || listLength(result.createdIds) > 0
}

/** The number of shapes a delete_shapes result removed. */
const deletedCount = (result) => Number(result.count) || listLength(result.ids)

function deleteEvidence(result) {
  return deletedCount(result) > 0 || result.confirmed === true
}

/** create_canvas_image: confirmed, or an id with no job still running. */
function imageEvidence(result) {
  if (result.confirmed === true) return true
  if (result.jobId) return false
  return Boolean(result.id) || listLength(result.ids) > 0
}

const EVIDENCE_RULES = new Map([
  ['create_shape', createdShapeEvidence],
  ['update_shape', changedShapeEvidence],
  ['edit_shape_content', changedShapeEvidence],
  ['transform_content', changedShapeEvidence],
  ['connect_shapes', changedShapeEvidence],
  ['mind_map', changedShapeEvidence],
  ['execute_canvas_program', programEvidence],
  ['delete_shapes', deleteEvidence],
  ['create_canvas_image', imageEvidence],
])

/**
 * Require concrete evidence that the stage actually landed.
 *
 * @param {string} toolName
 * @param {object} result
 * @returns {boolean}
 */
function hasConfirmedStageEvidence(toolName, result) {
  const rule = EVIDENCE_RULES.get(toolName)
  return rule ? rule(result) : false
}

/**
 * @param {string} toolName
 * @param {unknown} result
 * @returns {boolean}
 */
export function isConfirmedMilestoneResult(toolName, result) {
  if (!toolName || !MILESTONE_ELIGIBLE_TOOLS.has(toolName)) return false
  if (!result || typeof result !== 'object') return false
  if (isUnconfirmedOrPartialResult(result)) return false
  return hasConfirmedStageEvidence(toolName, result)
}

function createdShapeText(result) {
  if (result.type) return `Added a ${String(result.type).replace(/_/g, ' ')} to the canvas.`
  return 'Added a shape to the canvas.'
}

function programText(result) {
  const count = Number(result.confirmedCount ?? result.applied ?? result.count) ||
    listLength(result.createdIds) ||
    listLength(result.ids)
  if (count > 0) return `Applied a canvas update (${count} changes).`
  return 'Applied a canvas update.'
}

function deleteText(result) {
  const count = deletedCount(result)
  if (count > 0) return `Removed ${count} shape${count === 1 ? '' : 's'}.`
  return 'Removed shapes from the canvas.'
}

const MILESTONE_TEXT = new Map([
  ['create_shape', createdShapeText],
  ['update_shape', () => 'Updated shapes on the canvas.'],
  ['edit_shape_content', () => 'Updated canvas text.'],
  ['transform_content', () => 'Updated canvas text.'],
  ['execute_canvas_program', programText],
  ['delete_shapes', deleteText],
  ['connect_shapes', () => 'Connected shapes on the canvas.'],
  ['mind_map', () => 'Updated the mind-map.'],
  ['create_canvas_image', () => 'Placed a generated image on the canvas.'],
])

/**
 * Build concise, result-backed milestone copy for a confirmed tool result.
 * Returns null when the result is not milestone-worthy.
 *
 * @param {string} toolName
 * @param {object} result
 * @returns {string|null}
 */
export function milestoneTextForToolResult(toolName, result) {
  if (!isConfirmedMilestoneResult(toolName, result)) return null
  const write = MILESTONE_TEXT.get(toolName)
  return write ? write(result) : null
}

/**
 * Create the next milestone event payload, or null if the turn is at cap /
 * the tool result is not fully confirmed.
 *
 * Dedupes identical chapter text (same stage wording), not tool name — the
 * same tool may back two different stages in one compound turn.
 *
 * @param {object} opts
 * @param {string} opts.toolName
 * @param {object} opts.result
 * @param {Array<{id?: string, sequence?: number, text?: string, toolName?: string}>} [opts.existing]
 * @returns {{ type: 'milestone', id: string, sequence: number, text: string, toolName: string, source: 'tool', confirmed: true }|null}
 */
export function nextMilestoneEvent({ toolName, result, existing = [] }) {
  if ((existing || []).length >= MAX_TURN_MILESTONES) return null
  const text = milestoneTextForToolResult(toolName, result)
  if (!text) return null
  // Same chapter wording already emitted — skip echo, not same-tool stages.
  if ((existing || []).some((m) => (m?.text || '') === text)) return null
  const sequence = (existing || []).length + 1
  return {
    type: 'milestone',
    id: `ms-${sequence}`,
    sequence,
    text,
    toolName,
    source: 'tool',
    confirmed: true,
  }
}

/**
 * Build a truthful mid-run status reply from confirmed milestones (client or tests).
 *
 * @param {object} opts
 * @param {Array<{text?: string}>} [opts.milestones]
 * @param {string[]} [opts.toolsUsed]
 * @param {string|null} [opts.liveActivity]
 * @param {boolean} [opts.stillRunning]
 * @returns {string}
 */
export function buildSteerStatusReply({
  milestones = [],
  toolsUsed = [],
  liveActivity = null,
  stillRunning = true,
} = {}) {
  const lines = []
  if (milestones.length > 0) {
    lines.push('Here is where we are:')
    for (const m of milestones) {
      if (m?.text) lines.push(`• ${m.text}`)
    }
  } else if (toolsUsed.length > 0) {
    const labels = toolsUsed
      .filter((name, i, arr) => arr.indexOf(name) === i)
      .slice(0, 4)
      .map((name) => String(name).replace(/_/g, ' '))
    lines.push(`In progress — completed steps: ${labels.join(', ')}.`)
  } else if (liveActivity) {
    lines.push(`Still working — ${String(liveActivity).replace(/[.]+$/, '')}.`)
  } else {
    lines.push('Still working on your request — no confirmed stages yet.')
  }
  if (stillRunning) {
    lines.push('I am continuing the rest of the work.')
  }
  return lines.join('\n')
}
