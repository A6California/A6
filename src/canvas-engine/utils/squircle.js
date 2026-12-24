/**
 * A6 Canvas Engine — Squircle geometry.
 *
 * A rounded rectangle joins a straight edge to a circular arc. The join is
 * tangent-continuous but not curvature-continuous: curvature jumps from 0 to
 * 1/r the instant the arc starts, and the eye reads that jump as the corner
 * "pinching". It is why a rounded rect looks like a rectangle wearing corners
 * rather than one continuous shape.
 *
 * A squircle removes the jump. Between the edge and a (shortened) arc it
 * inserts Bézier segments whose curvature ramps from 0 up to 1/r, so curvature
 * is continuous all the way round — G2 rather than G1. This is the construction
 * Apple uses for app icons and Figma exposes as "corner smoothing", and it is
 * what makes the shape read as a true superellipse rather than an approximation.
 *
 * Parameters, per corner:
 *   radius     the circular radius the corner would have had
 *   smoothing  0 = plain circular arc, 1 = fully smoothed
 *
 * Geometry (all angles in degrees before conversion):
 *   arcMeasure  90 × (1 − smoothing)   how much true arc survives in the middle
 *   p           (1 + smoothing) × r    how far along each edge the corner reaches
 *   a, b, c, d  Bézier control offsets that span the rest of that run
 *
 * By construction a + b + c + d + arcSection = p, so each corner lands exactly
 * on the next edge; the tests assert that rather than trusting it.
 */

const toRad = deg => (deg * Math.PI) / 180
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

/**
 * Named squircle default: proportion of the shorter side used as corner radius.
 *
 * At full smoothing a corner reaches 2r along each edge and two corners share
 * every edge, so r can never exceed a quarter of the shorter side. 0.25 is
 * therefore the roundest a squircle gets — anything larger silently clamps to
 * the same shape, so the constant states the real limit rather than a number
 * that only looks bigger.
 */
export const SQUIRCLE_RADIUS_RATIO = 0.25
/** Named squircle default smoothing — full, this is the point of the shape. */
export const SQUIRCLE_SMOOTHING = 1

/** Corner radius a squircle of this size takes when nothing overrides it. */
export function squircleRadiusFor(w, h) {
  return Math.min(w, h) * SQUIRCLE_RADIUS_RATIO
}

/**
 * Bézier/arc offsets for one corner, plus the radius actually used.
 *
 * Two corners share every edge, so a corner may consume at most half the
 * shorter side. When the requested radius does not fit we shrink the radius and
 * keep the smoothing: a slightly tighter corner still reads as a squircle,
 * whereas dropping the smoothing turns it back into the rounded rect we are
 * trying to replace.
 */
export function squircleCorner(w, h, radius, smoothing) {
  const s = clamp(smoothing, 0, 1)
  const budget = Math.min(w, h) / 2
  let r = clamp(radius, 0, budget)
  if ((1 + s) * r > budget) r = budget / (1 + s)

  const arcMeasure = 90 * (1 - s)
  const arcSection = Math.sin(toRad(arcMeasure / 2)) * r * Math.SQRT2
  const angleAlpha = (90 - arcMeasure) / 2
  const angleBeta = 45 * s
  const p3ToP4 = r * Math.tan(toRad(angleAlpha / 2))
  const c = p3ToP4 * Math.cos(toRad(angleBeta))
  const d = c * Math.tan(toRad(angleBeta))
  const p = (1 + s) * r
  const b = (p - arcSection - c - d) / 3
  const a = 2 * b

  return { r, a, b, c, d, p, arcSection }
}

const n = value => Number(value.toFixed(4))

/**
 * SVG path for a squircle.
 *
 * @param {object} opts
 * @param {number} opts.w          width of the box
 * @param {number} opts.h          height of the box
 * @param {number} [opts.radius]   corner radius; defaults to the squircle ratio
 * @param {number} [opts.smoothing] 0 (circular) … 1 (fully smoothed)
 * @param {number} [opts.x]        left offset, for insetting a stroke
 * @param {number} [opts.y]        top offset
 * @returns {string} path data, drawn clockwise from the top edge
 */
export function squirclePath({ w, h, radius, smoothing = SQUIRCLE_SMOOTHING, x = 0, y = 0 } = {}) {
  if (!(w > 0) || !(h > 0)) return ''
  const { r, a, b, c, d, p, arcSection } = squircleCorner(
    w, h, radius ?? squircleRadiusFor(w, h), smoothing,
  )
  if (r <= 0) {
    return `M ${n(x)} ${n(y)} H ${n(x + w)} V ${n(y + h)} H ${n(x)} Z`
  }

  const arc = `a ${n(r)} ${n(r)} 0 0 1`
  const ab = a + b
  const abc = a + b + c

  return [
    `M ${n(x + w - p)} ${n(y)}`,
    // top-right
    `c ${n(a)} 0 ${n(ab)} 0 ${n(abc)} ${n(d)}`,
    `${arc} ${n(arcSection)} ${n(arcSection)}`,
    `c ${n(d)} ${n(c)} ${n(d)} ${n(b + c)} ${n(d)} ${n(abc)}`,
    `L ${n(x + w)} ${n(y + h - p)}`,
    // bottom-right
    `c 0 ${n(a)} 0 ${n(ab)} ${n(-d)} ${n(abc)}`,
    `${arc} ${n(-arcSection)} ${n(arcSection)}`,
    `c ${n(-c)} ${n(d)} ${n(-(b + c))} ${n(d)} ${n(-abc)} ${n(d)}`,
    `L ${n(x + p)} ${n(y + h)}`,
    // bottom-left
    `c ${n(-a)} 0 ${n(-ab)} 0 ${n(-abc)} ${n(-d)}`,
    `${arc} ${n(-arcSection)} ${n(-arcSection)}`,
    `c ${n(-d)} ${n(-c)} ${n(-d)} ${n(-(b + c))} ${n(-d)} ${n(-abc)}`,
    `L ${n(x)} ${n(y + p)}`,
    // top-left
    `c 0 ${n(-a)} 0 ${n(-ab)} ${n(d)} ${n(-abc)}`,
    `${arc} ${n(arcSection)} ${n(-arcSection)}`,
    `c ${n(c)} ${n(-d)} ${n(b + c)} ${n(-d)} ${n(abc)} ${n(-d)}`,
    'Z',
  ].join(' ')
}
