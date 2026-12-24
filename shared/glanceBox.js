/** Boxes and picture sizes for a glance (shared/boardGlance.js). Pure and browser-safe. */

/** Longest edge of a glance image, px. ~1,060 input tokens on the default model at any size up to this. */
export const GLANCE_MAX_EDGE = 1024
/** Never draw the board larger than 2× its own size (tiny crops stay honest). */
export const GLANCE_MAX_SCALE = 2
/** Board px of context kept around the targets. */
export const GLANCE_MARGIN = 120
/** Smallest crop, board px, so a single small shape still shows its neighbours. */
export const GLANCE_MIN_CROP = Object.freeze({ w: 520, h: 360 })

export function rectOf(record) {
  if (!record) return null
  const w = Math.max(1, Number(record.w) || 0)
  const h = Math.max(1, Number(record.h) || 0)
  return { x: Number(record.x) || 0, y: Number(record.y) || 0, w, h }
}

export function union(rects) {
  const list = rects.filter(Boolean)
  if (!list.length) return null
  const x = Math.min(...list.map((r) => r.x))
  const y = Math.min(...list.map((r) => r.y))
  const x2 = Math.max(...list.map((r) => r.x + r.w))
  const y2 = Math.max(...list.map((r) => r.y + r.h))
  return { x, y, w: x2 - x, h: y2 - y }
}

export function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

/** Expand the targets' box by the margin, then grow it to the minimum crop, centred. */
export function cropAround(box, { margin = GLANCE_MARGIN, min = GLANCE_MIN_CROP } = {}) {
  if (!box) return null
  let x = box.x - margin
  let y = box.y - margin
  let w = box.w + margin * 2
  let h = box.h + margin * 2
  if (w < min.w) { x -= (min.w - w) / 2; w = min.w }
  if (h < min.h) { y -= (min.h - h) / 2; h = min.h }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }
}

/** Board px → image px: long edge at most GLANCE_MAX_EDGE, never above GLANCE_MAX_SCALE. */
export function glanceScale(crop, { maxEdge = GLANCE_MAX_EDGE, maxScale = GLANCE_MAX_SCALE } = {}) {
  const long = Math.max(crop?.w || 1, crop?.h || 1)
  const scale = Math.min(maxEdge / long, maxScale)
  return {
    scale,
    width: Math.max(1, Math.min(maxEdge, Math.round(crop.w * scale))),
    height: Math.max(1, Math.min(maxEdge, Math.round(crop.h * scale))),
  }
}
