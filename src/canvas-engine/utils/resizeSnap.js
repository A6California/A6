/**
 * Resize snapping — Figma / tldraw style.
 *
 * While a resize handle is dragged, the edges under the handle snap to other
 * shapes' edges, centers and the 20px gutter, and the box width or height
 * snaps to equal another shape's size. Aspect-locked drags (images, circles)
 * scale uniformly, so a snap on one axis drives the other.
 *
 * The threshold is in screen px, so snapping feels the same at any zoom.
 */
import { CORNER_ANCHORS } from './resizeMath'

export const SNAP_SCREEN_PX = 8
export const SNAP_GUTTER = 20

const MIN_DIM = 20
const ALIGNED_EPS = 1e-6
const NO_SIZE_MATCH = new Set(['arrow', 'line', 'draw', 'highlight'])

const AXES = {
  x: { pos: 'x', size: 'w', guide: 'v', far: 'e', near: 'w' },
  y: { pos: 'y', size: 'h', guide: 'h', far: 's', near: 'n' },
}

/** +1 when the handle moves the far edge (e/s), -1 for the near edge (w/n), 0 when the axis is fixed. */
function handleSide(anchor, axis) {
  const a = AXES[axis]
  if (anchor.includes(a.far)) return 1
  if (anchor.includes(a.near)) return -1
  return 0
}

function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function bboxOf(s) {
  return { x: s.x, y: s.y, w: s.w, h: s.h }
}

/**
 * Every snap target on one axis, as the box length that would satisfy it.
 * `dist` is how far the moving edge has to travel, in page units.
 */
function axisCandidates(axis, side, box, others, sizeSources) {
  const { pos, size, guide } = AXES[axis]
  const fixed = side > 0 ? box[pos] : box[pos] + box[size]
  const lengthTo = (edge) => (side > 0 ? edge - fixed : fixed - edge)
  const out = []
  const push = (length, snapGuide) => {
    if (!(length >= MIN_DIM)) return
    out.push({ axis, length, dist: Math.abs(length - box[size]), guide: snapGuide })
  }
  for (const s of others) {
    const lo = s[pos]
    const hi = s[pos] + s[size]
    push(lengthTo(lo), { type: guide, [pos]: lo })
    push(lengthTo(hi), { type: guide, [pos]: hi })
    push(lengthTo((lo + hi) / 2), { type: guide, [pos]: (lo + hi) / 2 })
    if (side > 0) push(lengthTo(lo - SNAP_GUTTER), { type: guide, [pos]: lo, gutter: true })
    else push(lengthTo(hi + SNAP_GUTTER), { type: guide, [pos]: hi, gutter: true })
  }
  for (const s of sizeSources) {
    push(s[size], { type: 'size', axis: size, value: s[size], source: bboxOf(s) })
  }
  return out
}

function closest(candidates, tol) {
  let best = null
  for (const c of candidates) {
    if (c.dist < tol && (!best || c.dist < best.dist)) best = c
  }
  return best
}

/** Set one axis length, keeping the edge opposite the handle fixed. */
function withLength(box, axis, side, length) {
  const { pos, size } = AXES[axis]
  const next = { ...box, [size]: length }
  if (side < 0) next[pos] = box[pos] + box[size] - length
  return next
}

/** Set one axis length and center the box on that axis. */
function withCenteredLength(box, axis, length) {
  const { pos, size } = AXES[axis]
  const center = box[pos] + box[size] / 2
  return { ...box, [size]: length, [pos]: center - length / 2 }
}

function guidesFor(box, candidates) {
  const guides = []
  const seen = new Set()
  for (const c of candidates) {
    if (Math.abs(c.length - box[AXES[c.axis].size]) > ALIGNED_EPS) continue
    const g = c.guide
    const key = g.type === 'size' ? `size:${g.axis}` : `${g.type}:${g.x ?? g.y}:${!!g.gutter}`
    if (seen.has(key)) continue
    seen.add(key)
    guides.push(g.type === 'size'
      ? { type: 'size', axis: g.axis, value: g.value, boxes: [g.source, { ...box }] }
      : g)
  }
  return guides
}

/**
 * @param {{
 *   anchor: string,
 *   origBbox: { x: number, y: number, w: number, h: number },
 *   box: { x: number, y: number, w: number, h: number },
 *   others: Array<{ type?: string, x: number, y: number, w: number, h: number }>,
 *   zoom: number,
 *   proportional?: boolean,
 *   viewport?: { x: number, y: number, w: number, h: number } | null,
 * }} opts
 * @returns {{ box: { x: number, y: number, w: number, h: number }, guides: object[] }}
 */
export function snapResizeBox({ anchor, origBbox, box, others, zoom, proportional = false, viewport = null }) {
  const tol = SNAP_SCREEN_PX / (zoom > 0 ? zoom : 1)
  const sizeSources = others.filter((s) =>
    !NO_SIZE_MATCH.has(s.type) && s.w > 0 && s.h > 0 && (!viewport || intersects(s, viewport)))

  const sideX = handleSide(anchor, 'x')
  const sideY = handleSide(anchor, 'y')
  const candX = sideX ? axisCandidates('x', sideX, box, others, sizeSources) : []
  const candY = sideY ? axisCandidates('y', sideY, box, others, sizeSources) : []

  let next = { ...box }
  if (proportional && origBbox.w > 0 && origBbox.h > 0) {
    const aspect = origBbox.w / origBbox.h
    const best = closest([...candX, ...candY], tol)
    if (best) {
      const w = best.axis === 'x' ? best.length : best.length * aspect
      const h = best.axis === 'y' ? best.length : best.length / aspect
      if (CORNER_ANCHORS.has(anchor)) {
        next = withLength(withLength(next, 'x', sideX, w), 'y', sideY, h)
      } else if (sideX) {
        next = withCenteredLength(withLength(next, 'x', sideX, w), 'y', h)
      } else {
        next = withCenteredLength(withLength(next, 'y', sideY, h), 'x', w)
      }
    }
  } else {
    const bestX = closest(candX, tol)
    const bestY = closest(candY, tol)
    if (bestX) next = withLength(next, 'x', sideX, bestX.length)
    if (bestY) next = withLength(next, 'y', sideY, bestY.length)
  }

  // Guides show every target the final box actually meets — re-measured so an
  // aspect-driven axis lights up when it lands on something too.
  const finalX = sideX ? axisCandidates('x', sideX, next, others, sizeSources) : []
  const finalY = sideY ? axisCandidates('y', sideY, next, others, sizeSources) : []
  return { box: next, guides: guidesFor(next, [...finalX, ...finalY]) }
}
