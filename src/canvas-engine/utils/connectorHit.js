/**
 * Stroke hit-testing for lines and arrows.
 *
 * SVG hit targets sit on a CSS-transformed layer and miss thin strokes.
 * This page-space test is what the select tool uses so a 1px line can be
 * grabbed a short distance off the ink, including when it is not snapped
 * to a shape.
 */
import {
  arrowRouteAvoid,
  buildConnectorRoute,
  linePagePoints,
  resolveArrowEndpoints,
} from './connectorGeometry'

export function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  if (len2 === 0) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * Page units over a shape's body: about 5 screen pixels, so a press must land
 * on the ink itself to take a connector instead of the shape under it.
 */
export function connectorHitSlopOverBody(zoom = 1) {
  return 5 / Math.max(zoom || 1, 0.2)
}

/** Page units. About 16 screen pixels, capped so a zoomed-out line does not eat the board. */
export function connectorHitSlop(zoom = 1) {
  const z = Math.max(zoom || 1, 0.2)
  return Math.min(28, Math.max(12, 16 / z))
}

/**
 * Page-space radius of a selected connector's endpoint handle.
 * About 8 screen pixels. A larger radius (it used to be ~34) covered the
 * near edge of a note the arrow was bound to, so a click meant for the note
 * grabbed the arrow instead.
 */
export function connectorHandleHitRadius(zoom = 1) {
  const z = Math.max(zoom || 1, 0.2)
  return 8 / z
}

/**
 * Page-space width of the grab stroke on a selected connector's shaft.
 * About 10 screen pixels plus the ink, so the shaft stays easy to drag
 * without covering the notes on either side of a short gutter.
 */
export function connectorHandlePickStroke(zoom = 1, strokeWidth = 2) {
  const z = Math.max(zoom || 1, 0.2)
  return (Number(strokeWidth) || 2) + 10 / z
}

const CURVE_SAMPLES = 24

function sampleCubic(p0, p1, p2, p3) {
  const out = []
  for (let i = 0; i <= CURVE_SAMPLES; i++) {
    const t = i / CURVE_SAMPLES
    const u = 1 - t
    const a = u * u * u
    const b = 3 * u * u * t
    const c = 3 * u * t * t
    const d = t * t * t
    out.push({ x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y })
  }
  return out
}

function sampleQuad(p0, p1, p2) {
  const out = []
  for (let i = 0; i <= CURVE_SAMPLES; i++) {
    const t = i / CURVE_SAMPLES
    const u = 1 - t
    out.push({ x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y })
  }
  return out
}

function arrowStrokePoints(shape, shapes) {
  const resolved = resolveArrowEndpoints(shape, shapes, 1)
  const geom = buildConnectorRoute(resolved.startTerm, resolved.endTerm, {
    bend: shape.props?.bend ?? 0,
    routing: shape.props?.routing ?? 'direct',
    strokeWidth: shape.props?.strokeWidth ?? 2,
    zoom: 1,
    avoid: arrowRouteAvoid(shape, shapes, { startTerm: resolved.startTerm, endTerm: resolved.endTerm, zoom: 1 }),
  })
  if (geom.isElbow && geom.points?.length >= 2) return geom.points
  // Curves are sampled along the real bezier. A start–mid–end chord cuts
  // corners, and on a long loop-back it runs straight through the nodes the
  // curve goes around, so clicks on those nodes picked the arrow.
  if (geom.isCurved && geom.c2x != null) {
    const p0 = geom.startStub ?? geom.points?.[0] ?? resolved.start
    const p3 = geom.endStub ?? geom.points?.[1] ?? resolved.end
    const pts = sampleCubic(p0, { x: geom.cpx, y: geom.cpy }, { x: geom.c2x, y: geom.c2y }, p3)
    if (geom.startStub) pts.unshift(geom.points?.[0] ?? resolved.start)
    if (geom.endStub) pts.push(geom.points?.[1] ?? resolved.end)
    return pts
  }
  if (geom.cpx != null && Math.abs(shape.props?.bend ?? 0) >= 0.005) {
    return sampleQuad(resolved.start, { x: geom.cpx, y: geom.cpy }, resolved.end)
  }
  if (geom.mid && (geom.isCurved || Math.abs(shape.props?.bend ?? 0) >= 0.005)) {
    return [resolved.start, geom.mid, resolved.end]
  }
  if (geom.points?.length >= 2) return geom.points
  return [resolved.start, resolved.end]
}

function strokePoints(shape, shapes) {
  if (shape.type === 'line') return linePagePoints(shape)
  if (shape.type === 'arrow') return arrowStrokePoints(shape, shapes)
  return []
}

/**
 * Closest line or arrow whose stroke is within the grab slop.
 * @returns {object|null}
 */
export function hitConnectorStroke(shapes, pageId, px, py, zoom = 1, { slop: slopOverride } = {}) {
  const slop = slopOverride ?? connectorHitSlop(zoom)
  let best = null
  let bestDist = slop
  const list = Array.isArray(shapes) ? shapes : Object.values(shapes || {})
  for (const shape of list) {
    if (!shape || shape.pageId !== pageId) continue
    if (shape.type !== 'line' && shape.type !== 'arrow') continue
    const pts = strokePoints(shape, shapes)
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      if (!a || !b) continue
      const dist = distanceToSegment(px, py, a.x, a.y, b.x, b.y)
      const z = shape.zIndex ?? 0
      if (dist < bestDist - 0.01 || (Math.abs(dist - bestDist) <= 0.01 && best && z >= (best.zIndex ?? 0))) {
        bestDist = dist
        best = shape
      }
    }
  }
  return best
}
