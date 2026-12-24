import { loadRecipeArtifact } from './recipeShapeResolver.js'

export const SLOT_PLACEMENT = {
  morning: { x: 120, y: 120 },
  evening: { x: 520, y: 420 },
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/
const DATE_LABEL = { weekday: 'long', month: 'short', day: 'numeric' }

export function deliveryDateLabel(job) {
  const target = job?.targetDate
  // A day key is already the person's calendar day. Parsed as UTC midnight and
  // shown in Mac local time, it reads as the day before anywhere west of UTC.
  if (typeof target === 'string' && DAY_KEY.test(target)) {
    return new Date(`${target}T12:00:00Z`).toLocaleDateString('en-US', { ...DATE_LABEL, timeZone: 'UTC' })
  }
  return new Date(target || Date.now()).toLocaleDateString('en-US', DATE_LABEL)
}

export function placementForJob(job, config = {}) {
  if (job?.placement?.x != null && job?.placement?.y != null) {
    return { x: job.placement.x, y: job.placement.y }
  }
  const slot = config.slot || job?.slot || 'morning'
  return SLOT_PLACEMENT[slot] || SLOT_PLACEMENT.morning
}

export function resolveLayoutVariant(config = {}, job = {}) {
  return config.layoutVariant || job.layoutVariant || 'document_only'
}

export function resolveExecutionMode(config = {}, job = {}) {
  if (job.layoutOnly) return 'layout'
  return config.executionMode || job.executionMode || 'template'
}

export async function loadExistingArtifact(kv, job, recipeId) {
  if (!kv || !job?.userId || !job?.surfaceId) return null
  return loadRecipeArtifact(kv, job.userId, job.surfaceId, recipeId)
}
