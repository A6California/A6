/**
 * The one factual line a comment pin puts ahead of the user's words:
 *
 *   [Comment pinned at (412, 230) on "Budget" (note), inside frame "Trip"; nearby: "Flights", "Hotel"]
 *
 * Pure, from a board index (shared/boardIndex.js). Names come from the same
 * helpers as the "since your last reply" note (boardPlaces.js), so a frame or
 * a neighbour reads the same way in both. Shared-portable: no I/O.
 */

import { KIND_WORDS } from '../../../shared/boardGlance.js'
import { frameOf, name, NEAR_GAP_PX } from './boardPlaces.js'

const NEARBY_NAMES = 3
const CONNECTOR_TYPES = new Set(['arrow', 'line'])

function rect(record) {
  return { x: Number(record?.x) || 0, y: Number(record?.y) || 0, w: Number(record?.w) || 0, h: Number(record?.h) || 0 }
}

function sized(record) {
  return Number(record?.w) > 0 && Number(record?.h) > 0
}

function contains(r, p) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
}

/** Board px from a point to a box's edge (0 inside). */
function distance(r, p) {
  const dx = Math.max(0, r.x - p.x, p.x - (r.x + r.w))
  const dy = Math.max(0, r.y - p.y, p.y - (r.y + r.h))
  return Math.hypot(dx, dy)
}

function kindWord(record) {
  return KIND_WORDS[record?.type] || 'shape'
}

/** The smallest labeled frame around a point. */
function frameAround(point, shapes, skip) {
  let best = null
  let bestArea = Infinity
  for (const [id, record] of Object.entries(shapes)) {
    if (skip.has(id) || record.type !== 'frame' || !sized(record)) continue
    const r = rect(record)
    if (!contains(r, point) || r.w * r.h >= bestArea) continue
    best = id
    bestArea = r.w * r.h
  }
  return best
}

/**
 * @param {object} options
 * @param {{ x: number, y: number }} options.point where the pin is now (board px)
 * @param {string|null} [options.shapeId] the shape the pin sits on, when it is on the board
 * @param {object} options.index board index
 * @returns {string} the bracketed line
 */
export function describeCommentPin({ point, shapeId = null, index } = {}) {
  const shapes = index?.shapes || {}
  const p = { x: Math.round(Number(point?.x) || 0), y: Math.round(Number(point?.y) || 0) }
  const anchor = shapeId && shapes[shapeId] ? shapes[shapeId] : null
  const parts = [`Comment pinned at (${p.x}, ${p.y})`]

  if (anchor) {
    const label = name(anchor)
    parts[0] += label ? ` on ${label} (${kindWord(anchor)})` : ` on a ${kindWord(anchor)}`
  } else {
    parts[0] += ' on an empty spot'
  }

  const skip = new Set(anchor ? [shapeId] : [])
  let frameId = null
  if (anchor && anchor.type !== 'frame') frameId = frameOf(shapeId, index)
  else if (!anchor) frameId = frameAround(p, shapes, skip)
  const frame = frameId ? name(shapes[frameId]) : ''
  if (frame) parts[0] += `, inside frame ${frame}`
  if (frameId) skip.add(frameId)

  const nearby = Object.entries(shapes)
    .filter(([id, record]) => !skip.has(id) && !CONNECTOR_TYPES.has(record.type) && sized(record) && name(record))
    .map(([id, record]) => ({ id, record, d: distance(rect(record), p) }))
    .filter(({ d }) => d <= NEAR_GAP_PX)
    .sort((a, b) => a.d - b.d)
    .slice(0, NEARBY_NAMES)
  if (nearby.length) parts.push(`nearby: ${nearby.map(({ record }) => name(record)).join(', ')}`)

  return `[${parts.join('; ')}]`
}

// The pinned item's own words, so a pin on a long document is about its text
// and not only its 320-character index label.
export const PINNED_TEXT_CHARS = 3000
// Computed cards (SVG graphics, Mermaid diagrams) carry source, not plain text.
// 6,000 chars fits typical multi-element SVGs whole so Em can edit without hunting.
export const PINNED_SOURCE_CHARS = 6000
const TEXT_PROPS = ['content', 'text', 'htmlContent', 'title', 'label', 'name']
const LOOK_TYPES = new Set(['image', 'draw'])
const BLOCK_TAGS = /<\/?(?:p|div|li|ul|ol|h[1-6]|br|tr|blockquote|pre)\b[^>]*>/gi

/** A shape's text with its line breaks kept: tags dropped, block tags read as new lines. */
export function pinnedShapeText(shape) {
  const props = shape?.props || {}
  const raw = TEXT_PROPS.map((key) => props[key]).find((value) => typeof value === 'string' && value.trim())
    || (typeof shape?.text === 'string' ? shape.text : '')
  return String(raw)
    .replace(BLOCK_TAGS, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function capped(text, limit = PINNED_TEXT_CHARS) {
  if (text.length <= limit) return text
  return `${text.slice(0, limit).trimEnd()}\n… (cut at ${limit} of ${text.length} characters)`
}

function describePinnedComputed(shape) {
  const props = shape?.props || {}
  const renderer = typeof props.renderer === 'string' && props.renderer.trim() ? props.renderer.trim() : 'mermaid'
  const idPart = typeof shape?.id === 'string' && shape.id ? ` (id: ${shape.id})` : ''
  const lines = [`[The question is about the pinned ${renderer} computed card${idPart}: read its source and look at it first.]`]
  const source = typeof props.source === 'string' ? props.source.trim() : ''
  if (source) lines.push(`Pinned ${renderer} source:\n"""\n${capped(source, PINNED_SOURCE_CHARS)}\n"""`)
  return lines.join('\n')
}

/**
 * What follows the pin line when the pin sits on a shape: that the question is
 * about it, and its text when the pin line's short name does not already hold it.
 *
 * @param {object|null} shape the pinned shape from the turn's store state
 * @param {object|null} record the same shape in the board index
 * @returns {string} '' when the pin is on an empty spot
 */
export function describePinnedItem(shape, record) {
  if (!record) return ''
  if (record.type === 'computed') return describePinnedComputed(shape)
  const kind = kindWord(record)
  const verb = LOOK_TYPES.has(record.type) ? 'look at' : 'read'
  const lines = [`[The question is about the pinned ${kind}: ${verb} it first.]`]
  const text = LOOK_TYPES.has(record.type) ? '' : pinnedShapeText(shape)
  if (text && name(record) !== `"${text}"`) lines.push(`Pinned ${kind} text:\n"""\n${capped(text)}\n"""`)
  return lines.join('\n')
}

/** The comment line goes first, ahead of any board note and the user's words. */
export function applyCommentToUserMessage(message, line) {
  return line ? `${line}\n\n${message}` : message
}
