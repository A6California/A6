/**
 * Argument validation for Em compound skill tools.
 * Rejects malformed args before paid API calls (image gen, web research).
 */

import { normalizeSourceShapeIds } from '../capabilities/imageGen.js'

const IMAGE_ASPECT_RATIOS = new Set(['square', 'landscape', 'portrait', 'wide'])
const IMAGE_MODES = new Set(['generate', 'compose', 'study'])
const RESEARCH_MODES = new Set(['report', 'quick'])
const MAX_COMPOSE_SOURCES = 16

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    return `${field} must be a non-empty string`
  }
  return null
}

function pushIf(errors, error) {
  if (error) errors.push(error)
}

function checkEnum(value, allowed, field) {
  if (value == null || allowed.has(value)) return null
  return `${field} must be one of: ${[...allowed].join(', ')}`
}

/** Compose sources: an array of 1–16 non-empty ids. Trims the list in place when valid. */
function checkComposeSources(errors, args) {
  if (!Array.isArray(args.sourceShapeIds) || args.sourceShapeIds.length === 0) {
    errors.push(
      'compose mode requires sourceShapeIds as a JSON array of shape ids, e.g. ["image-abc123"] '
      + '(not a stringified array)',
    )
    return
  }
  const ids = args.sourceShapeIds.filter((id) => typeof id === 'string' && id.trim())
  if (!ids.length) errors.push('sourceShapeIds must contain at least one non-empty shape id')
  else if (ids.length > MAX_COMPOSE_SOURCES) errors.push(`sourceShapeIds supports at most ${MAX_COMPOSE_SOURCES} images`)
  else args.sourceShapeIds = ids
}

function checkComposeArgs(errors, args) {
  const wantsCompose =
    args.mode === 'compose'
    || args.mode === 'study'
    || (Array.isArray(args.sourceShapeIds) && args.sourceShapeIds.length > 0)
  if (!wantsCompose) return
  checkComposeSources(errors, args)
  if (args.maskShapeId != null && (typeof args.maskShapeId !== 'string' || !args.maskShapeId.trim())) {
    errors.push('maskShapeId must be a non-empty string when provided')
  }
  if (args.preserveSubjects != null && typeof args.preserveSubjects !== 'boolean') {
    errors.push('preserveSubjects must be a boolean when provided')
  }
}

function checkContinuation(errors, continuation) {
  if (continuation == null) return
  if (!continuation || typeof continuation !== 'object' || Array.isArray(continuation)) {
    errors.push('continuation must be an object when provided')
    return
  }
  pushIf(errors, requireNonEmptyString(continuation.goal, 'continuation.goal'))
  pushIf(errors, requireNonEmptyString(continuation.nextAction, 'continuation.nextAction'))
  if (continuation.nextSteps != null && !Array.isArray(continuation.nextSteps)) {
    errors.push('continuation.nextSteps must be an array when provided')
  }
  if (continuation.successCriteria != null && !Array.isArray(continuation.successCriteria)) {
    errors.push('continuation.successCriteria must be an array when provided')
  }
}

const VALIDATORS = {
  create_canvas_image(errors, args) {
    pushIf(errors, requireNonEmptyString(args.prompt, 'prompt'))
    pushIf(errors, checkEnum(args.aspectRatio, IMAGE_ASPECT_RATIOS, 'aspectRatio'))
    pushIf(errors, checkEnum(args.mode, IMAGE_MODES, 'mode'))
    // Mutate in place so callers (executeSkillTool) see coerced array form.
    if (args.sourceShapeIds != null) {
      args.sourceShapeIds = normalizeSourceShapeIds(args.sourceShapeIds)
    }
    checkComposeArgs(errors, args)
    checkContinuation(errors, args.continuation)
  },
  search_and_create_document(errors, args) {
    pushIf(errors, requireNonEmptyString(args.query, 'query'))
    pushIf(errors, requireNonEmptyString(args.title, 'title'))
    pushIf(errors, checkEnum(args.mode, RESEARCH_MODES, 'mode'))
  },
  load_skill(errors, args) {
    pushIf(errors, requireNonEmptyString(args.skill_id, 'skill_id'))
  },
}

/**
 * @returns {{ valid: false, errors: string[] } | null} null when valid
 */
export function validateCompoundSkillArgs(skillName, args = {}) {
  const validate = Object.hasOwn(VALIDATORS, skillName) ? VALIDATORS[skillName] : null
  if (!validate) return null
  const errors = []
  validate(errors, args)
  if (!errors.length) return null
  return { valid: false, errors }
}
