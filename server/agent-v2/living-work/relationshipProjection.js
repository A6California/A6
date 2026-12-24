/**
 * Deterministic projection of person-level facts into collaborator context.
 *
 * This module deliberately has no storage or model dependency. Facts are the
 * editable input; the portrait is only a replaceable view of those facts.
 * Surface/work context, goals, reminders, and transient posture do not belong
 * in this projection.
 */

export const RELATIONSHIP_PORTRAIT_CHAR_CAP = 3200
export const RELATIONSHIP_PORTRAIT_VERSION = 1

const PERSON_FACT_TYPES = new Set(['identity', 'preference'])
const EXPLICIT_SOURCES = new Set(['user', 'explicit_tool'])
const INACTIVE_STATUSES = new Set([
  'dismissed',
  'archived',
  'inactive',
  'excluded',
  'rejected',
  'deleted',
  'disabled',
])

// A strict content guard keeps legacy/malformed facts from turning into
// current-surface or transient working-state claims in the person portrait.
const NON_PERSON_CONTENT = /\b(?:on|off|this|the)\s+(?:the\s+)?(?:board|canvas)\b|\b(?:board|canvas)\s+(?:contains|shows|has|is)\b|\b(?:sticky|shape|artifact|card)\s+(?:on|in|at)\b|\b(?:work|collaboration)\s+posture\b|\b(?:explor(?:e|ing)|shap(?:e|ing)|decid(?:e|ing)|commit(?:ment|ting)?)\s+(?:mode|state|posture)\b|\b(?:my|the|this)\s+(?:current\s+)?project\b|\b(?:current|active)\s+project\b|\b(?:building|shipping|launching|working\s+on)\s+(?:the\s+)?project\b|\bproject\s+[A-Z0-9][\w-]*\b|\bcurrently\s+(?:decid(?:e|ing)|explor(?:e|ing)|consider(?:ing)?|building|shipping|working)\b/i

/**
 * Project eligible facts into a bounded, replaceable relationship portrait.
 *
 * @param {Object} params
 * @param {Array} [params.facts] - Existing fact records.
 * @param {Object|null} [params.previousPortrait] - Prior projection view only.
 * @param {number|string} [params.now] - Timestamp used for changed metadata.
 * @param {string} [params.generatedAt] - Stable ISO timestamp override.
 * @param {number} [params.charCap] - Body cap for the generated portrait.
 * @returns {Object} versioned portrait projection record
 */
export function projectRelationshipContext({
  facts = [],
  previousPortrait = null,
  now = null,
  generatedAt,
  charCap = RELATIONSHIP_PORTRAIT_CHAR_CAP,
} = {}) {
  const eligible = eligibleRelationshipFacts(facts)
  const text = formatRelationshipText(eligible, charCap)
  const sourceIds = eligible.map((fact) => fact.id)
  const previous = normalizePreviousPortrait(previousPortrait)
  const unchanged = previous && previous.text === text && sameIds(previous.sourceIds, sourceIds)
  const revision = unchanged
    ? previous.revision
    : (previous?.revision || 0) + 1
  const timestamp = unchanged
    ? previous.generatedAt
    : (normalizeTimestamp(generatedAt) || normalizeTimestamp(now))

  const previousIds = previous?.sourceIds || []
  const currentIds = new Set(sourceIds)
  const oldIds = new Set(previousIds)

  return {
    version: RELATIONSHIP_PORTRAIT_VERSION,
    text,
    revision,
    generatedAt: timestamp,
    sourceIds,
    sourceCount: sourceIds.length,
    reason: unchanged ? 'unchanged' : 'deterministic_fact_projection',
    diff: {
      addedIds: sourceIds.filter((id) => !oldIds.has(id)),
      removedIds: previousIds.filter((id) => !currentIds.has(id)),
      retainedIds: sourceIds.filter((id) => oldIds.has(id)),
    },
  }
}

/**
 * Return normalized facts that may shape a person-level portrait.
 * Exported for deterministic policy tests and non-prompt UI projections.
 */
export function eligibleRelationshipFacts(facts = []) {
  return normalizedPersonFacts(facts)
    .filter((fact) => PERSON_FACT_TYPES.has(fact.type))
    .filter((fact) => !isInactive(fact))
    .filter((fact) => !NON_PERSON_CONTENT.test(fact.content))
    .filter((fact) => fact.explicit || fact.approved || fact.evidenceScopeCount >= 2)
    .sort(compareRelationshipFacts)
}

/** Inferred person-level observations that are not yet safe for projection. */
export function candidateRelationshipFacts(facts = []) {
  return normalizedPersonFacts(facts)
    .filter((fact) => PERSON_FACT_TYPES.has(fact.type))
    .filter((fact) => !isInactive(fact))
    .filter((fact) => !NON_PERSON_CONTENT.test(fact.content))
    .filter((fact) => !fact.explicit && !fact.approved && fact.evidenceScopeCount < 2)
    .sort(compareRelationshipFacts)
}

function normalizedPersonFacts(facts) {
  return (Array.isArray(facts) ? facts : [])
    .map(normalizeFact)
    .filter(Boolean)
}

function normalizeFact(raw) {
  if (!raw || typeof raw !== 'object') return null
  const content = String(raw.content || '').replace(/\s+/g, ' ').trim()
  if (!content) return null

  const evidenceScopes = evidenceScopeIds(raw)
  const source = String(raw.source || '').trim().toLowerCase()
  const status = String(raw.status || 'active').trim().toLowerCase()

  return {
    ...raw,
    id: String(raw.id || content),
    content,
    type: String(raw.type || '').trim().toLowerCase(),
    source,
    status,
    explicit: EXPLICIT_SOURCES.has(source),
    // `pinned` was the pre-status user approval affordance. Preserve that
    // meaning for existing records while new writes also set approved.
    approved: status === 'approved' || raw.pinned === true,
    evidenceScopeCount: evidenceScopes.size,
    evidenceScopes,
  }
}

function isInactive(fact) {
  return INACTIVE_STATUSES.has(fact.status)
    || fact.active === false
    || fact.dismissed === true
    || fact.excluded === true
}

/**
 * Count distinct session/surface evidence while accepting both current and
 * likely legacy field names. Bare evidence IDs are intentionally not counted:
 * repeated evidence from one unknown scope is not enough for promotion.
 */
function evidenceScopeIds(fact) {
  const scopes = new Set()
  addScope(scopes, fact.sessionId)
  addScope(scopes, fact.surfaceId)
  addScope(scopes, fact.canvasId)
  addScope(scopes, fact.scopeId)
  addScopeList(scopes, fact.sessionIds)
  addScopeList(scopes, fact.surfaceIds)
  addScopeList(scopes, fact.canvasIds)
  addScopeList(scopes, fact.evidenceSessions)
  addScopeList(scopes, fact.evidenceSurfaces)

  for (const evidence of Array.isArray(fact.evidence) ? fact.evidence : []) {
    if (typeof evidence === 'object' && evidence) {
      addScope(scopes, evidence.sessionId)
      addScope(scopes, evidence.surfaceId)
      addScope(scopes, evidence.canvasId)
      addScope(scopes, evidence.scopeId)
    }
  }
  return scopes
}

function addScope(scopes, value) {
  if (typeof value === 'string' || typeof value === 'number') {
    const normalized = String(value).trim()
    if (normalized) scopes.add(normalized)
  }
}

function addScopeList(scopes, values) {
  if (!Array.isArray(values)) return
  values.forEach((value) => addScope(scopes, value))
}

function compareRelationshipFacts(a, b) {
  // Explicit statements always outrank inferred observations.
  if (a.explicit !== b.explicit) return a.explicit ? -1 : 1
  if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
  const importance = numeric(b.importance) - numeric(a.importance)
  if (importance) return importance
  const evidence = b.evidenceScopeCount - a.evidenceScopeCount
  if (evidence) return evidence
  const freshness = timestampValue(b.lastSeenAt || b.updatedAt || b.addedAt || b.createdAt)
    - timestampValue(a.lastSeenAt || a.updatedAt || a.addedAt || a.createdAt)
  if (freshness) return freshness
  const content = a.content.localeCompare(b.content)
  if (content) return content
  return a.id.localeCompare(b.id)
}

function formatRelationshipText(facts, charCap) {
  if (!facts.length) return ''
  const explicit = facts.filter((fact) => fact.explicit)
  const inferred = facts.filter((fact) => !fact.explicit)
  const sections = []
  if (explicit.length) sections.push(`Explicit collaborator context:\n${explicit.map(formatFact).join('\n')}`)
  if (inferred.length) sections.push(`Observed collaborator patterns:\n${inferred.map(formatFact).join('\n')}`)
  return truncateAtBoundary(sections.join('\n\n'), Math.max(1, Number(charCap) || RELATIONSHIP_PORTRAIT_CHAR_CAP))
}

function formatFact(fact) {
  return `- ${fact.content}`
}

function truncateAtBoundary(text, cap) {
  if (text.length <= cap) return text
  const sliced = text.slice(0, cap)
  const newline = sliced.lastIndexOf('\n')
  return (newline > Math.floor(cap * 0.55) ? sliced.slice(0, newline) : sliced).trim()
}

function normalizePreviousPortrait(raw) {
  if (!raw || typeof raw !== 'object') return null
  const text = String(raw.text || '')
  const sourceIds = Array.isArray(raw.sourceIds) ? raw.sourceIds.map(String) : []
  if (!text && !sourceIds.length) return null
  return {
    text,
    sourceIds,
    revision: Number.isFinite(Number(raw.revision)) ? Number(raw.revision) : 0,
    generatedAt: raw.generatedAt || null,
  }
}

function sameIds(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function numeric(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function timestampValue(value) {
  if (typeof value === 'number') return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizeTimestamp(value) {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString()
  }
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return null
}
