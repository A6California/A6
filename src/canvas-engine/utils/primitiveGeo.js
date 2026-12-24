/**
 * Primitive geometry aliases and default sizes.
 *
 * Toolbar tools use `primitive-${geo}` (e.g. primitive-rectangle-round).
 * Em / older snapshots sometimes send rounded-rect, lozenge, circle, etc.
 */

/** Geos that stay square on click-to-place and default to proportional resize. */
export const ASPECT_LOCKED_GEOS = new Set([
  'ellipse',
  'triangle',
  'diamond',
  'hexagon',
  'star',
  'squircle',
  'icon',
])

const GEO_ALIASES = {
  circle: 'ellipse',
  'rounded-rect': 'rectangle-round',
  lozenge: 'pill',
  capsule: 'pill',
  stadium: 'pill',
}

/**
 * @param {string} [raw]
 * @returns {{ geo: string, borderRadius?: number }}
 */
export function normalizePrimitiveGeo(raw) {
  const key = String(raw || 'rectangle').trim().toLowerCase()
  const geo = GEO_ALIASES[key] || key
  if (geo === 'rectangle-round') return { geo: 'rectangle', borderRadius: 12 }
  if (geo === 'pill') return { geo: 'pill', borderRadius: 0 }
  if (geo === 'icon') return { geo: 'icon', borderRadius: 0 }
  return { geo, borderRadius: geo === 'rectangle' ? 0 : undefined }
}

/**
 * Perfect capsule radius: half the shorter side, inset by stroke so the
 * stroke stays inside the box. Horizontal and vertical pills both read as
 * a stadium — stretch past 1:1 and the ends stay semicircles.
 */
export function pillRadiusFor(w, h, strokeWidth = 0) {
  const sw = Number.isFinite(strokeWidth) ? Math.max(0, strokeWidth) : 0
  return Math.max(0, (Math.min(w, h) - sw) / 2)
}

/**
 * Click-to-place size for a normalized geo.
 * @param {string} geo
 * @returns {{ w: number, h: number }}
 */
export function defaultPrimitiveSize(geo) {
  if (geo === 'pill') return { w: 160, h: 48 }
  if (geo === 'icon') return { w: 80, h: 80 }
  if (ASPECT_LOCKED_GEOS.has(geo)) return { w: 120, h: 120 }
  return { w: 160, h: 80 }
}
