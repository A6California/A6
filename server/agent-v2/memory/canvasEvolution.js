/**
 * Canvas evolution — how a board formed, as a durable memory artifact.
 *
 * Two things live here, deliberately separated by cost and by truth status:
 *
 *   canvasTimeline — factual chronology. One compact entry per changed tick,
 *     recorded whether or not the observer decided to say anything. Silence in
 *     the panel must not mean amnesia in memory.
 *
 *   canvasEvolution — the observer's reading: a through-line it holds and
 *     revises rather than regenerates. Interpretation, never verified board
 *     state; every consumer has to label it as such.
 *
 * Both are bounded and stored on surface meta.
 */

import { describeCanvasChange } from '../../../shared/canvasChangeVocabulary.js'

export const MAX_TIMELINE_ENTRIES = 30
const MAX_TIMELINE_LABELS = 3
const MAX_LABEL_CHARS = 40
const THROUGH_LINE_CHARS = 160
const LAST_SHIFT_CHARS = 120
const OPEN_THREAD_CHARS = 140
const STANCES = ['confirm', 'refine', 'revise', 'open']

function cleanText(value, max) {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, max) : null
}

function cleanLabels(labels) {
  return (Array.isArray(labels) ? labels : [])
    .map((label) => cleanText(label, MAX_LABEL_CHARS))
    .filter(Boolean)
    .slice(0, MAX_TIMELINE_LABELS)
}

/** Cluster reorganisation, when the spatial pass saw one. */
function structureFrom(delta) {
  const signals = Array.isArray(delta?.structuralSignals) ? delta.structuralSignals : []
  if (signals.includes('clusters_merged')) return 'grouped'
  if (signals.includes('clusters_split')) return 'separated'
  return null
}

/**
 * One chronology entry. Written on every changed tick, including quiet ones.
 *
 * @param {object} params
 * @param {object} params.diff result of diffShapeIndexes
 * @param {object} [params.delta] result of summarizeDigestDelta
 * @param {number} [params.at]
 * @param {boolean} [params.narrated] whether this tick produced a visible nod
 */
export function buildTimelineEntry({ diff, delta = null, at = Date.now(), narrated = false }) {
  const counts = diff?.counts || {}
  const structure = structureFrom(delta)
  return {
    at,
    kind: diff?.kind || 'none',
    added: Number(counts.added || 0),
    removed: Number(counts.removed || 0),
    edited: Number(counts.edited || 0),
    moved: Number(counts.moved || 0),
    labels: cleanLabels(diff?.labels),
    ...(structure ? { structure } : {}),
    narrated: Boolean(narrated),
  }
}

export function appendTimelineEntry(timeline, entry, max = MAX_TIMELINE_ENTRIES) {
  const existing = Array.isArray(timeline) ? timeline : []
  if (!entry) return existing.slice(-max)
  return [...existing, entry].slice(-max)
}

/** Flag the most recent entry once the observer decides the moment was worth a nod. */
export function markLatestNarrated(timeline) {
  const existing = Array.isArray(timeline) ? timeline : []
  if (!existing.length) return existing
  const last = { ...existing[existing.length - 1], narrated: true }
  return [...existing.slice(0, -1), last]
}

/**
 * Compact human-readable chronology lines, oldest first.
 *
 * @param {Array} timeline
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {number} [options.now] reference time for relative stamps
 */
export function formatTimelineLines(timeline, { limit = 4, now = Date.now() } = {}) {
  const entries = Array.isArray(timeline) ? timeline : []
  return entries.slice(-limit).map((entry) => {
    const minutes = Math.max(0, Math.round((now - Number(entry?.at || now)) / 60_000))
    const stamp = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`
    return `${stamp}: ${describeCanvasChange(entry)}`
  })
}

/**
 * Fold a new observation into the standing reading. The observer keeps a
 * position and updates it; it does not start over each tick.
 *
 * @param {object} params
 * @param {object|null} params.previous existing surface reading
 * @param {object} params.observation narrator output
 * @param {number} [params.at]
 */
export function updateCanvasReading({ previous = null, observation = {}, at = Date.now() }) {
  const priorThroughLine = cleanText(previous?.throughLine, THROUGH_LINE_CHARS)
  const nextThroughLine = cleanText(observation.throughLine, THROUGH_LINE_CHARS)
    || cleanText(observation.canvasIntent, THROUGH_LINE_CHARS)
    || priorThroughLine

  const declaredStance = STANCES.includes(observation.stance) ? observation.stance : null
  // Only a move away from a reading the observer already held counts as
  // changing its mind; arriving at the first one does not.
  const changed = Boolean(priorThroughLine) && Boolean(nextThroughLine) && nextThroughLine !== priorThroughLine
  const stance = declaredStance || (!priorThroughLine ? 'open' : changed ? 'refine' : 'confirm')

  return {
    throughLine: nextThroughLine,
    stance,
    // Revision counts how many times the observer changed its mind, which is a
    // more useful trust signal than how many times it looked.
    revision: Number(previous?.revision || 0) + (changed ? 1 : 0),
    observedCount: Number(previous?.observedCount || 0) + 1,
    lastShift: cleanText(observation.traceLine, LAST_SHIFT_CHARS) || cleanText(previous?.lastShift, LAST_SHIFT_CHARS),
    openThread: cleanText(observation.openThread, OPEN_THREAD_CHARS)
      || cleanText(observation.nextHypothesis, OPEN_THREAD_CHARS)
      || cleanText(previous?.openThread, OPEN_THREAD_CHARS),
    evidence: (Array.isArray(observation.evidence) ? observation.evidence : [])
      .map((item) => cleanText(item, 60))
      .filter(Boolean)
      .slice(0, 3),
    confidence: Number.isFinite(Number(observation.confidence)) ? Number(observation.confidence) : null,
    updatedAt: at,
  }
}

/**
 * Render the reading plus a short chronology for the Em prompt. Bounded, and
 * explicitly framed as inference so the model verifies before acting.
 */
export function formatCanvasEvolutionForPrompt({
  reading = null,
  timeline = [],
  timelineLimit = 3,
  now = Date.now(),
  maxChars = 700,
} = {}) {
  const lines = []
  const throughLine = cleanText(reading?.throughLine, THROUGH_LINE_CHARS)
  if (throughLine) lines.push(`Through-line: ${throughLine}`)
  const lastShift = cleanText(reading?.lastShift, LAST_SHIFT_CHARS)
  if (lastShift) lines.push(`Latest shift: ${lastShift}`)
  const openThread = cleanText(reading?.openThread, OPEN_THREAD_CHARS)
  if (openThread) lines.push(`Open thread: ${openThread}`)

  const chronology = formatTimelineLines(timeline, { limit: timelineLimit, now })
  if (chronology.length) {
    lines.push(`Chronology (observed ticks):\n${chronology.map((line) => `- ${line}`).join('\n')}`)
  }

  if (!lines.length) return null
  return lines.join('\n').slice(0, maxChars)
}
