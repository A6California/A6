/**
 * Argument validation for Em v2 core tools that trigger paid API calls
 * or durable background work. Rejects malformed args before handlers run.
 */

import { parseArea } from '../../../shared/glanceArea.js'
import { EM_REACTION_IDS, canEmGiveReaction } from '../../../shared/museReactions.js'

const OUTPUT_STYLES = new Set(['executive_summary', 'deep_dive', 'annotated_bibliography'])

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    return `${field} must be a non-empty string`
  }
  return null
}

/** web_search: the query must be a non-empty string. */
function validateQueryArg(args, errors) {
  const queryErr = requireNonEmptyString(args.query, 'query')
  if (queryErr) errors.push(queryErr)
}

/** reference_hunt: a brief plus one to four search phrases that are not URLs. */
function validateReferenceHuntArgs(args, errors) {
  const briefErr = requireNonEmptyString(args.brief, 'brief')
  if (briefErr) errors.push(briefErr)
  if (!Array.isArray(args.queries) || args.queries.length === 0 || args.queries.length > 4) {
    errors.push('queries must contain between 1 and 4 search phrases')
  } else if (args.queries.some((query) => typeof query !== 'string' || !query.trim())) {
    errors.push('queries must contain non-empty strings')
  } else if (args.queries.some((query) => /https?:\/\//i.test(query))) {
    errors.push('queries must be search words, not URLs')
  }
  if (args.count != null && (!Number.isInteger(args.count) || args.count < 1 || args.count > 9)) {
    errors.push('count must be an integer between 1 and 9')
  }
  if (args.place != null && typeof args.place !== 'boolean') {
    errors.push('place must be a boolean')
  }
}

/** capture_page: optional maxImages (1-8), focus (string), and place (boolean). */
function validateCapturePageArgs(args, errors) {
  if (args.maxImages != null && (!Number.isInteger(args.maxImages) || args.maxImages < 1 || args.maxImages > 8)) {
    errors.push('maxImages must be an integer between 1 and 8')
  }
  if (args.focus != null && typeof args.focus !== 'string') {
    errors.push('focus must be a string')
  }
  if (args.place != null && typeof args.place !== 'boolean') {
    errors.push('place must be a boolean')
  }
}

/** glance with the retired target "image": exactly one image id. */
function validateGlanceImageArgs(args, errors) {
  const ids = Array.isArray(args.shapeIds) ? args.shapeIds : []
  const one = ids.length === 1 && typeof ids[0] === 'string' && ids[0].trim()
  if (!one) errors.push('shapeIds must contain exactly one image id for target image')
}

/** glance: a known target, 1 to 40 ids when the target is shapeIds, and a box when it is area. */
function validateGlanceArgs(args, errors) {
  const targets = ['changes', 'selection', 'view', 'shapeIds', 'area']
  // Target "image" left the schema. Older lean messages still name it.
  // Let one id through so the handler can show that image. Do not list it
  // here: a bad target should name the targets the schema still offers.
  if (args.target === 'image') {
    validateGlanceImageArgs(args, errors)
    return
  }
  if (!targets.includes(args.target)) {
    errors.push(`target must be one of ${targets.join(', ')}`)
  } else if (args.target === 'shapeIds' && (!Array.isArray(args.shapeIds) || !args.shapeIds.length || args.shapeIds.length > 40)) {
    errors.push('shapeIds must contain between 1 and 40 ids for target shapeIds')
  } else if (args.target === 'area' && !parseArea(args.area)) {
    errors.push('area must be { x, y, w, h } in board coordinates, with w and h above 0, for target area')
  }
}

/** read_style: one to eight non-empty image ids. */
function validateReadStyleArgs(args, errors) {
  if (!Array.isArray(args.shapeIds) || args.shapeIds.length === 0 || args.shapeIds.length > 8) {
    errors.push('shapeIds must contain between 1 and 8 image ids')
  } else if (args.shapeIds.some(id => typeof id !== 'string' || !id.trim())) {
    errors.push('shapeIds must contain non-empty strings')
  }
}

/** Report jobs: focusAreas, when given, is at most three non-empty strings. */
function validateFocusAreasArg(args, errors) {
  if (args.focusAreas != null) {
    if (!Array.isArray(args.focusAreas)) {
      errors.push('focusAreas must be an array')
    } else if (args.focusAreas.length > 3) {
      errors.push('focusAreas may contain at most 3 items')
    } else {
      for (const [i, area] of args.focusAreas.entries()) {
        if (typeof area !== 'string' || !area.trim()) {
          errors.push(`focusAreas[${i}] must be a non-empty string`)
        }
      }
    }
  }
}

/** Report jobs: queries, when given, is 1 to 6 non-empty search phrases (no URLs). */
function validateQueriesArg(args, errors) {
  if (args.queries == null) return
  if (!Array.isArray(args.queries) || args.queries.length === 0 || args.queries.length > 6) {
    errors.push('queries must contain between 1 and 6 search queries')
  } else if (args.queries.some((query) => typeof query !== 'string' || !query.trim())) {
    errors.push('queries must contain non-empty strings')
  } else if (args.queries.some((query) => /https?:\/\//i.test(query))) {
    errors.push('queries must be search terms, not URLs')
  }
}

/** Report jobs: topic, and the optional outputStyle, sourceCount, focusAreas and queries. */
function validateReportJobArgs(args, errors) {
  const topic = typeof args.topic === 'string' ? args.topic.trim() : ''
  if (!topic || topic.length < 3) {
    errors.push('topic is required (min 3 characters)')
  }
  if (args.outputStyle != null && !OUTPUT_STYLES.has(args.outputStyle)) {
    errors.push(`outputStyle must be one of: ${[...OUTPUT_STYLES].join(', ')}`)
  }
  if (args.sourceCount != null) {
    const n = Number(args.sourceCount)
    if (!Number.isFinite(n) || n < 3 || n > 12) {
      errors.push('sourceCount must be a number between 3 and 12')
    }
  }
  validateFocusAreasArg(args, errors)
  validateQueriesArg(args, errors)
}

/** react_to_message: one of Em's expressive reaction ids (never down or done). */
function validateReactToMessageArgs(args, errors) {
  const id = typeof args.reaction === 'string' ? args.reaction.trim().toLowerCase() : ''
  if (!canEmGiveReaction(id)) {
    errors.push(`reaction must be one of: ${EM_REACTION_IDS.join(', ')}`)
  }
}

/** The argument check for each validated tool. A tool not listed here is not checked. */
const ARG_VALIDATORS = new Map([
  ['web_search', validateQueryArg],
  ['capture_page', validateCapturePageArgs],
  ['reference_hunt', validateReferenceHuntArgs],
  ['glance', validateGlanceArgs],
  ['read_style', validateReadStyleArgs],
  ['react_to_message', validateReactToMessageArgs],
  ['enqueue_research_report_job', validateReportJobArgs],
  ['enqueue_canvas_job', validateReportJobArgs],
])

/**
 * @returns {{ valid: false, errors: string[] } | null} null when valid
 */
export function validateCoreToolArgs(toolName, args = {}) {
  const validateArgs = ARG_VALIDATORS.get(toolName)
  if (!validateArgs) return null

  const errors = []
  validateArgs(args, errors)

  if (!errors.length) return null
  return { valid: false, errors }
}
