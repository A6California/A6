/**
 * Where things are on a board index (see shared/boardIndex.js): which frame a
 * shape is in, the nearest labeled shape, what a connector joins, and what the
 * visible part of the board is centred on. Facts only, short, and silent
 * when the index does not carry the geometry to say it (old marks).
 */

import { normalizeViewportRect } from '../scene/viewportVisibility.js'

const PLACE_CHARS = 40
// Edge-to-edge distance (board px) within which a shape counts as "near".
export const NEAR_GAP_PX = 240
// A frame "fills the view" when it covers this share of the visible area.
const FRAME_FILLS_VIEW = 0.6
const LOOKING_NAMES = 3
const CONNECTOR_TYPES = new Set(['arrow', 'line'])

function clip(text, max = PLACE_CHARS) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function labelOf(record) {
  return typeof record?.label === 'string' ? record.label.trim() : ''
}

export function name(record) {
  const label = labelOf(record)
  return label ? `"${clip(label)}"` : ''
}

function sized(record) {
  return Number(record?.w) > 0 && Number(record?.h) > 0
}

function rect(record) {
  return { x: Number(record?.x) || 0, y: Number(record?.y) || 0, w: Number(record?.w) || 0, h: Number(record?.h) || 0 }
}

function center(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
}

function contains(outer, point) {
  return point.x >= outer.x && point.x <= outer.x + outer.w && point.y >= outer.y && point.y <= outer.y + outer.h
}

function gap(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(dx, dy)
}

function overlapArea(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** The frame a shape belongs to: its parent frame, else the smallest frame around its centre. */
export function frameOf(id, index) {
  const shapes = index?.shapes || {}
  const record = shapes[id]
  if (!record) return null
  if (record.parentId && shapes[record.parentId]?.type === 'frame') return record.parentId
  if (!sized(record)) return null
  const point = center(rect(record))
  let best = null
  let bestArea = Infinity
  for (const [frameId, frame] of Object.entries(shapes)) {
    if (frameId === id || frame.type !== 'frame' || !sized(frame)) continue
    const r = rect(frame)
    if (!contains(r, point) || r.w * r.h >= bestArea) continue
    best = frameId
    bestArea = r.w * r.h
  }
  return best
}

/** The closest labeled shape within NEAR_GAP_PX, skipping `exclude` ids. */
export function nearestLabeled(id, index, exclude = new Set()) {
  const shapes = index?.shapes || {}
  const record = shapes[id]
  if (!record || !sized(record)) return null
  const own = rect(record)
  let best = null
  let bestGap = Infinity
  for (const [otherId, other] of Object.entries(shapes)) {
    if (otherId === id || exclude.has(otherId) || CONNECTOR_TYPES.has(other.type) || !labelOf(other)) continue
    const d = gap(own, rect(other))
    if (d > NEAR_GAP_PX || d >= bestGap) continue
    best = otherId
    bestGap = d
  }
  return best
}

/**
 * A short phrase for where a changed shape is now, or '' when there is
 * nothing useful to say. `before` (optional) is the earlier index, so a move
 * can say "into" or "out of" a frame.
 */
export function placeOf(id, index, { exclude = new Set(), before = null } = {}) {
  const shapes = index?.shapes || {}
  const record = shapes[id]
  if (!record || CONNECTOR_TYPES.has(record.type) || !sized(record)) return ''
  const frameId = frameOf(id, index)
  const frame = frameId ? name(shapes[frameId]) : ''
  // Only an index with geometry can say where a shape was (old marks cannot).
  if (sized(before?.shapes?.[id])) {
    const wasId = frameOf(id, before)
    if (frameId && frame && wasId !== frameId) return `into frame ${frame}`
    if (!frameId && wasId && name(before.shapes[wasId])) return `out of frame ${name(before.shapes[wasId])}`
  }
  if (frame) return `in frame ${frame}`
  const nearId = nearestLabeled(id, index, exclude)
  return nearId ? `near ${name(shapes[nearId])}` : ''
}

/** A connector's two ends, when it is bound to shapes on the board and at least one has a label. */
export function connectorEnds(id, index) {
  const shapes = index?.shapes || {}
  const record = shapes[id]
  if (!record || !CONNECTOR_TYPES.has(record.type) || !record.from || !record.to) return null
  const from = shapes[record.from]
  const to = shapes[record.to]
  if (!from || !to || (!labelOf(from) && !labelOf(to))) return null
  const end = (shape) => name(shape) || `a ${shape.type}`
  return `${end(from)} → ${end(to)}`
}

/**
 * "- Looking at: …" when the view says something the board list does not:
 * a frame that fills the view, or the 1–3 labeled shapes nearest its centre.
 * Null when the whole board is in view, or nothing labeled is.
 */
export function describeLookingAt(index, viewport) {
  const view = normalizeViewportRect(viewport)
  const shapes = Object.values(index?.shapes || {}).filter((s) => !CONNECTOR_TYPES.has(s.type))
  if (!view || !shapes.length) return null

  const whole = shapes.every((s) => {
    const r = rect(s)
    return contains(view, r) && contains(view, { x: r.x + r.w, y: r.y + r.h })
  })
  if (whole) return null

  const viewArea = view.w * view.h
  const filling = shapes
    .filter((s) => s.type === 'frame' && sized(s) && labelOf(s))
    .map((s) => ({ s, share: overlapArea(rect(s), view) / viewArea }))
    .filter((f) => f.share >= FRAME_FILLS_VIEW)
    .sort((a, b) => b.share - a.share || rect(a.s).w * rect(a.s).h - rect(b.s).w * rect(b.s).h)[0]
  if (filling) return `- Looking at: inside frame ${name(filling.s)}`

  const mid = center(view)
  const inView = shapes
    .filter((s) => s.type !== 'frame' && labelOf(s))
    .map((s) => ({ s, c: center(rect(s)) }))
    .filter(({ c }) => contains(view, c))
    .sort((a, b) => Math.hypot(a.c.x - mid.x, a.c.y - mid.y) - Math.hypot(b.c.x - mid.x, b.c.y - mid.y))
    .slice(0, LOOKING_NAMES)
  if (!inView.length) return null
  return `- Looking at: the area around ${inView.map(({ s }) => name(s)).join(', ')}`
}
