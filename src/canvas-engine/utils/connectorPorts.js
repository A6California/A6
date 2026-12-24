/**
 * FigJam-style connector ports — side magnets, padding, stub legs, routing.
 */
import { curveHandle } from './curveHandle.js'

export const SIDE_NORMALS = {
  n: { x: 0, y: -1 },
  s: { x: 0, y: 1 },
  e: { x: 1, y: 0 },
  w: { x: -1, y: 0 },
}

const STUB_LENGTH = 24

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function normDir(dx, dy) {
  const len = Math.hypot(dx, dy) || 1
  return { dx: dx / len, dy: dy / len }
}

function shapeRotationRad(shape) {
  const deg = Number(shape?.rotation) || 0
  if (!deg) return 0
  const norm = ((deg % 360) + 360) % 360
  return norm === 0 ? 0 : (deg * Math.PI) / 180
}

/** Rotate a local point around a shape's center into page space. */
export function rotatePointForShape(shape, pt) {
  if (!pt) return pt
  const rad = shapeRotationRad(shape)
  if (!rad) return pt
  const cx = shape.x + shape.w / 2
  const cy = shape.y + shape.h / 2
  const dx = pt.x - cx
  const dy = pt.y - cy
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c }
}

/** Rotate a page-space point around a shape's center back into local space. */
export function unrotatePointForShape(shape, pt) {
  if (!pt) return pt
  const rad = shapeRotationRad(shape)
  if (!rad) return pt
  const cx = shape.x + shape.w / 2
  const cy = shape.y + shape.h / 2
  const dx = pt.x - cx
  const dy = pt.y - cy
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return { x: cx + dx * c + dy * s, y: cy - dx * s + dy * c }
}

/** Rotate a direction vector by a shape's rotation angle. */
export function rotateVectorForShape(shape, vec) {
  if (!vec) return vec
  const rad = shapeRotationRad(shape)
  if (!rad) return vec
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return { x: vec.x * c - vec.y * s, y: vec.x * s + vec.y * c }
}

/**
 * Gap between a connector end and the shape edge. None: the end sits on the edge,
 * so a bound arrow reads as attached. It used to stop ~8px short, which looked
 * like it was floating beside the shape. `zoom` stays so a gap can come back
 * without touching the callers.
 */
export function connectorGapPage(_zoom = 1) {
  return 0
}

/** Screen-constant snap hit area for connector targets. */
export function connectorSnapPaddingPage(zoom = 1) {
  return 32 / Math.max(zoom, 0.25)
}

/** True when an anchor pins to an interior relative coordinate `{ rx, ry }` (0..1) inside a shape. */
export function isInteriorAnchor(anchor) {
  return Boolean(
    anchor
    && !anchor.side
    && Number.isFinite(Number(anchor.rx))
    && Number.isFinite(Number(anchor.ry))
  )
}

/** Normalized interior anchor `{ rx, ry }` for a page point inside `shape`. */
export function interiorAnchorFromPoint(shape, pt) {
  const local = unrotatePointForShape(shape, pt)
  const w = shape.w || 1
  const h = shape.h || 1
  return {
    rx: Math.round(clamp((local.x - shape.x) / w, 0, 1) * 1000) / 1000,
    ry: Math.round(clamp((local.y - shape.y) / h, 0, 1) * 1000) / 1000,
  }
}

function localBboxPointFromAnchor(shape, anchor) {
  const { x, y, w, h } = shape
  if (isInteriorAnchor(anchor)) {
    return {
      x: x + w * clamp(Number(anchor.rx), -0.25, 1.25),
      y: y + h * clamp(Number(anchor.ry), -0.25, 1.25),
    }
  }
  const t = anchor?.t ?? 0.5
  switch (anchor?.side) {
    case 'n': return { x: x + w * t, y }
    case 's': return { x: x + w * t, y: y + h }
    case 'e': return { x: x + w, y: y + h * t }
    case 'w': return { x, y: y + h * t }
    default: return { x: x + w / 2, y: y + h / 2 }
  }
}

/** Point on shape bbox for a side anchor or interior relative `{ rx, ry }` anchor. */
export function bboxPointFromAnchor(shape, anchor) {
  return rotatePointForShape(shape, localBboxPointFromAnchor(shape, anchor))
}

/** Convex outline (page space) for primitive shapes whose ink leaves the bbox edge. */
function outlinePolygon(shape) {
  if (shape?.type !== 'primitive') return null
  const { x, y, w, h } = shape
  const geo = shape.props?.geo || 'rectangle'
  switch (geo) {
    case 'diamond':
      return [{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 }, { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }]
    case 'triangle':
      return [{ x: x + w / 2, y }, { x: x + w, y: y + h }, { x, y: y + h }]
    case 'trapezoid': {
      // Same default as PrimitiveShape: a tier with no stored taper draws at 0.5.
      const taper = Math.max(0, Math.min(1, Number(shape.props?.taper ?? 0.5) || 0))
      const inset = (w * (1 - taper)) / 2
      return [{ x: x + inset, y }, { x: x + w - inset, y }, { x: x + w, y: y + h }, { x, y: y + h }]
    }
    case 'pill': {
      const r = Math.min(w, h) / 2
      const pts = []
      const corners = [
        { cx: x + w - r, cy: y + r, a0: -Math.PI / 2 },
        { cx: x + w - r, cy: y + h - r, a0: 0 },
        { cx: x + r, cy: y + h - r, a0: Math.PI / 2 },
        { cx: x + r, cy: y + r, a0: Math.PI },
      ]
      for (const c of corners) {
        for (let i = 0; i <= 8; i++) {
          const a = c.a0 + (i / 8) * (Math.PI / 2)
          pts.push({ x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r })
        }
      }
      return pts
    }
    default:
      return null
  }
}

/** Shrink factor s so `c + s·d` lands on the polygon (ray from inside). */
function rayPolygonScale(c, d, poly) {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const ex = b.x - a.x
    const ey = b.y - a.y
    const den = d.x * ey - d.y * ex
    if (Math.abs(den) < 1e-9) continue
    const s = ((a.x - c.x) * ey - (a.y - c.y) * ex) / den
    const u = ((a.x - c.x) * d.y - (a.y - c.y) * d.x) / den
    if (s > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, s)
  }
  return Number.isFinite(best) ? best : 1
}

/**
 * Point where an anchor meets the shape's visible outline. Rectangles use the
 * bbox edge; ellipses, diamonds, triangles, trapezoids and pills slide the
 * bbox point in toward the centre until it touches the ink, so an arrow
 * attached off-centre still lands on the shape and not in empty corner space.
 */
export function pointFromAnchor(shape, anchor) {
  const p = localBboxPointFromAnchor(shape, anchor)
  if (!anchor?.side || shape?.type !== 'primitive') return rotatePointForShape(shape, p)
  const c = { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 }
  const d = { x: p.x - c.x, y: p.y - c.y }
  if (Math.abs(d.x) < 1e-9 && Math.abs(d.y) < 1e-9) return rotatePointForShape(shape, p)
  const s = Math.min(1, outlineScale(shape, c, d) ?? 1)
  return rotatePointForShape(shape, { x: c.x + d.x * s, y: c.y + d.y * s })
}

/** Does this shape draw an outline that leaves its bbox edges? */
function hasOutline(shape) {
  if (shape?.type !== 'primitive') return false
  const geo = shape.props?.geo || 'rectangle'
  return geo === 'ellipse' || geo === 'circle' || !!outlinePolygon(shape)
}

/** Scale s so `c + s·d` touches the outline; null for box-edged shapes. */
function outlineScale(shape, c, d) {
  const geo = shape.props?.geo || 'rectangle'
  if (geo === 'ellipse' || geo === 'circle') {
    const rx = shape.w / 2 || 1
    const ry = shape.h / 2 || 1
    return 1 / Math.sqrt((d.x / rx) ** 2 + (d.y / ry) ** 2)
  }
  const poly = outlinePolygon(shape)
  return poly ? rayPolygonScale(c, d, poly) : null
}

/** Side + t where the ray from the centre through `pt` leaves the bbox. */
function anchorAlongRay(shape, pt) {
  const w = shape.w || 1
  const h = shape.h || 1
  const dx = pt.x - (shape.x + w / 2)
  const dy = pt.y - (shape.y + h / 2)
  const kx = Math.abs(dx) > 1e-9 ? (w / 2) / Math.abs(dx) : Infinity
  const ky = Math.abs(dy) > 1e-9 ? (h / 2) / Math.abs(dy) : Infinity
  if (kx <= ky) {
    return { side: dx > 0 ? 'e' : 'w', t: clamp((h / 2 + dy * kx) / h, 0, 1) }
  }
  return { side: dy > 0 ? 's' : 'n', t: clamp((w / 2 + dx * ky) / w, 0, 1) }
}

/** Screen-constant pull toward the middle (or a straight line) on an edge. */
export function connectorMagnetPage(zoom = 1) {
  return 10 / Math.max(zoom, 0.25)
}

/** Depth inside a shape past which an end binds to the whole shape. */
export function connectorEdgeBandPage(shape, zoom = 1) {
  const band = 18 / Math.max(zoom, 0.25)
  return Math.min(band, 0.3 * Math.min(shape.w || 1, shape.h || 1))
}

/**
 * Where should a connector end attach for this pointer position?
 *
 * - Deep inside the shape → `null`: bind to the whole shape. The side is
 *   picked on every render to face the other end, so it stays tidy as
 *   things move (the default for flow diagrams).
 * - Near or outside an edge → `{ side, t }` at the pointer's spot on that
 *   edge. It pulls to the middle, and to the point level with `otherPt`
 *   (a straight arrow), when within a few screen pixels, and keeps clear
 *   of the corners.
 */
export function anchorFromCursor(shape, cursorPt, { otherPt = null, zoom = 1 } = {}) {
  const localCursor = unrotatePointForShape(shape, cursorPt)
  const localOther = unrotatePointForShape(shape, otherPt)
  const w = shape.w || 1
  const h = shape.h || 1
  const band = connectorEdgeBandPage(shape, zoom)
  let raw
  const outlined = hasOutline(shape)
  if (outlined) {
    // Ellipses, diamonds, triangles…: measure depth from the drawn ink, and
    // pick the anchor whose outline point sits under the pointer.
    const c = { x: shape.x + w / 2, y: shape.y + h / 2 }
    const d = { x: localCursor.x - c.x, y: localCursor.y - c.y }
    const dist = Math.hypot(d.x, d.y)
    if (dist < 1e-6) return null
    const s = outlineScale(shape, c, d)
    if (s > 1 && dist * (s - 1) > band) return null
    raw = anchorAlongRay(shape, localCursor)
  } else {
    const relX = localCursor.x - shape.x
    const relY = localCursor.y - shape.y
    const inside = relX >= 0 && relX <= w && relY >= 0 && relY <= h
    if (inside && Math.min(relX, w - relX, relY, h - relY) > band) return null
    raw = localAnchorFromPoint(localCursor, shape)
  }
  const across = raw.side === 'e' || raw.side === 'w'
  const len = across ? h : w
  const magnetT = connectorMagnetPage(zoom) / len

  let t = raw.t
  const candidates = [0.5]
  if (localOther) {
    const level = across ? (localOther.y - shape.y) / h : (localOther.x - shape.x) / w
    if (level > 0 && level < 1) candidates.push(level)
  }
  // Every magnet is measured from the pointer's own spot, never a snapped one.
  let bestD = magnetT
  for (const c of candidates) {
    const dist = Math.abs(raw.t - c)
    if (dist <= bestD) {
      bestD = dist
      t = c
    }
  }

  // Box corners are ink corners only on box-edged shapes; outlines already
  // land on the drawn edge, so they only stay off the exact bbox corner.
  const margin = outlined
    ? 0.001
    : Math.min(0.2, Math.max(0.04, (8 / Math.max(zoom, 0.25)) / len))
  t = clamp(t, margin, 1 - margin)
  return { side: raw.side, t: Math.round(t * 1000) / 1000 }
}

/**
 * FigJam AUTO magnet — pick the side facing `fromPt`, center of edge (t=0.5).
 */
export function anchorFromDirection(shape, fromPt, snapCenter = true) {
  const localFrom = unrotatePointForShape(shape, fromPt)
  const cx = shape.x + shape.w / 2
  const cy = shape.y + shape.h / 2
  const dx = localFrom.x - cx
  const dy = localFrom.y - cy
  let side
  if (Math.abs(dx) > Math.abs(dy)) {
    side = dx > 0 ? 'e' : 'w'
  } else {
    side = dy > 0 ? 's' : 'n'
  }
  if (!snapCenter) {
    const _edge = pointFromAnchor(shape, { side, t: 0.5 })
    const rel = side === 'n' || side === 's'
      ? clamp((localFrom.x - shape.x) / (shape.w || 1), 0, 1)
      : clamp((localFrom.y - shape.y) / (shape.h || 1), 0, 1)
    return { side, t: rel }
  }
  return { side, t: 0.5 }
}

function localAnchorFromPoint(pt, shape) {
  const relX = pt.x - shape.x
  const relY = pt.y - shape.y
  const w = shape.w || 1
  const h = shape.h || 1

  const distTop = Math.abs(relY)
  const distBottom = Math.abs(h - relY)
  const distLeft = Math.abs(relX)
  const distRight = Math.abs(w - relX)
  const min = Math.min(distTop, distBottom, distLeft, distRight)

  if (min === distTop) return { side: 'n', t: clamp(relX / w, 0, 1) }
  if (min === distBottom) return { side: 's', t: clamp(relX / w, 0, 1) }
  if (min === distLeft) return { side: 'w', t: clamp(relY / h, 0, 1) }
  return { side: 'e', t: clamp(relY / h, 0, 1) }
}

/** Legacy closest-edge anchor (pointer hover). */
export function anchorFromPoint(pt, shape) {
  return localAnchorFromPoint(unrotatePointForShape(shape, pt), shape)
}

/** Resolve port geometry: edge attach, padded outer point, routing stub, outward normal. */
export function resolvePort(shape, anchor, otherPt, zoom = 1) {
  if (isInteriorAnchor(anchor)) {
    const edge = bboxPointFromAnchor(shape, anchor)
    const dir = otherPt ? normDir(otherPt.x - edge.x, otherPt.y - edge.y) : { dx: 1, dy: 0 }
    return { edge, outer: edge, stub: edge, normal: { x: dir.dx, y: dir.dy }, anchor }
  }
  const gap = Number.isFinite(Number(anchor?.gap)) ? clamp(Number(anchor.gap), 0, 40) : connectorGapPage(zoom)
  const edge = pointFromAnchor(shape, anchor)
  const normal = rotateVectorForShape(shape, SIDE_NORMALS[anchor?.side] || { x: 0, y: -1 })
  const outer = {
    x: edge.x + normal.x * gap,
    y: edge.y + normal.y * gap,
  }
  const stub = {
    x: edge.x + normal.x * (gap + STUB_LENGTH),
    y: edge.y + normal.y * (gap + STUB_LENGTH),
  }
  return { edge, outer, stub, normal, anchor }
}

export function freeTerminal(point, otherPoint) {
  const tangentOut = normDir(otherPoint.x - point.x, otherPoint.y - point.y)
  return {
    bound: false,
    edge: point,
    outer: point,
    stub: point,
    // Port normals use { x, y } — same as SIDE_NORMALS on bound ports.
    normal: { x: tangentOut.dx, y: tangentOut.dy },
  }
}

export function boundTerminal(shape, anchor, otherPt, zoom) {
  const port = resolvePort(shape, anchor, otherPt, zoom)
  return { bound: true, shapeId: shape.id, ...port }
}

/** Middle elbow corners between two stub points, respecting side normals. */
export function elbowMiddle(S, nS, E, nE) {
  const firstIsVertical = Math.abs(nS.x) > Math.abs(nS.y)
  const lastIsVertical = Math.abs(nE.x) > Math.abs(nE.y)

  if (firstIsVertical === lastIsVertical) {
    if (firstIsVertical) return [{ x: S.x, y: E.y }]
    return [{ x: E.x, y: S.y }]
  }

  if (firstIsVertical) {
    const midY = (S.y + E.y) / 2
    return [{ x: S.x, y: midY }, { x: E.x, y: midY }]
  }
  const midX = (S.x + E.x) / 2
  return [{ x: midX, y: S.y }, { x: midX, y: E.y }]
}

/** Simple L-route for one bound + one free end. */
export function elbowToFree(stub, normal, freePt) {
  const firstIsVertical = Math.abs(normal.x) > Math.abs(normal.y)
  if (firstIsVertical) return [{ x: stub.x, y: freePt.y }]
  return [{ x: freePt.x, y: stub.y }]
}

/** L-route from a free point toward a bound stub. */
export function elbowFromFree(freePt, stub, normal) {
  const lastIsVertical = Math.abs(normal.x) > Math.abs(normal.y)
  if (lastIsVertical) return [{ x: freePt.x, y: stub.y }]
  return [{ x: stub.x, y: freePt.y }]
}

/** Build orthogonal point list between two terminals (includes outer + stub legs). */
export function buildElbowPoints(startTerm, endTerm) {
  const sO = startTerm.outer
  const sS = startTerm.stub
  const eS = endTerm.stub
  const eO = endTerm.outer

  if (startTerm.bound && endTerm.bound) {
    const mid = elbowMiddle(sS, startTerm.normal, eS, endTerm.normal)
    return [sO, sS, ...mid, eS, eO]
  }
  if (startTerm.bound) {
    const mid = elbowToFree(sS, startTerm.normal, eO)
    return [sO, sS, ...mid, eO]
  }
  if (endTerm.bound) {
    const mid = elbowFromFree(sO, eS, endTerm.normal)
    return [sO, ...mid, eS, eO]
  }

  const dx = Math.abs(eO.x - sO.x)
  const dy = Math.abs(eO.y - sO.y)
  if (dx >= dy) {
    const x = (sO.x + eO.x) / 2
    return [sO, { x, y: sO.y }, { x, y: eO.y }, eO]
  }
  const y = (sO.y + eO.y) / 2
  return [sO, { x: sO.x, y }, { x: eO.x, y }, eO]
}

/** Blend lateral S-curve bias with chord direction for softer free-floating endpoints. */
export function freeCurveTangents(start, end, forwardWeight = 0.55) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const len = Math.hypot(dx, dy) || 1
  const chord = { x: dx / len, y: dy / len }
  const perpA = { x: -dy / len, y: dx / len }
  const perpB = { x: dy / len, y: -dx / len }
  const blend = (fwd, lat) => {
    const x = fwd.x * forwardWeight + lat.x * (1 - forwardWeight)
    const y = fwd.y * forwardWeight + lat.y * (1 - forwardWeight)
    const l = Math.hypot(x, y) || 1
    return { x: x / l, y: y / l }
  }
  return {
    startNormal: blend(chord, perpA),
    endNormal: blend({ x: -chord.x, y: -chord.y }, perpB),
    len,
  }
}

/** Cubic S-curve with tangents locked to port normals (FigJam curved mode). */
/**
 * The lead point a curve starts from: the full stub when there is room,
 * shorter when the other end is close ahead, none when there is no stub.
 */
function shortLead(outer, stub, normal, other) {
  if (!stub) return outer
  const full = Math.hypot(stub.x - outer.x, stub.y - outer.y)
  const along = (other.x - outer.x) * normal.x + (other.y - outer.y) * normal.y
  const distAlong = Math.abs(along)
  if (distAlong >= full * 4) return stub
  const len = distAlong / 4
  if (len < 1) return outer
  return { x: outer.x + normal.x * len, y: outer.y + normal.y * len }
}

function tangentOrFallback(dx, dy, fx, fy) {
  return Math.hypot(dx, dy) > 1e-6 ? normDir(dx, dy) : normDir(fx, fy)
}

export function buildCurvedPortPath(startOuter, startNormal, endOuter, endNormal, opts = {}) {
  // Straight leads out of bound sides shrink when the ends sit close, so the
  // two leads never run past each other and force the curve to double back.
  const startCurve = shortLead(startOuter, opts.startStub, startNormal, endOuter)
  const endCurve = shortLead(endOuter, opts.endStub, endNormal, startOuter)
  const hasStartLead = startCurve !== startOuter
  const hasEndLead = endCurve !== endOuter

  const dist = Math.hypot(endCurve.x - startCurve.x, endCurve.y - startCurve.y)
  const fallback = Math.max(48, dist * 0.38)
  const handleAt = (from, normal, to) => {
    if (opts.handle != null) return opts.handle
    const dx = to.x - from.x
    const dy = to.y - from.y
    const along = dx * normal.x + dy * normal.y
    const cross = dx * normal.y - dy * normal.x
    return curveHandle(along, cross, fallback)
  }
  const h1 = handleAt(startCurve, startNormal, endCurve)
  const h2 = handleAt(endCurve, endNormal, startCurve)
  const c1x = startCurve.x + startNormal.x * h1
  const c1y = startCurve.y + startNormal.y * h1
  const c2x = endCurve.x + endNormal.x * h2
  const c2y = endCurve.y + endNormal.y * h2

  let d = hasStartLead
    ? `M ${startOuter.x} ${startOuter.y} L ${startCurve.x} ${startCurve.y}`
    : `M ${startCurve.x} ${startCurve.y}`
  d += ` C ${c1x} ${c1y} ${c2x} ${c2y} ${endCurve.x} ${endCurve.y}`
  if (hasEndLead) d += ` L ${endOuter.x} ${endOuter.y}`

  const st = hasStartLead
    ? normDir(startCurve.x - startOuter.x, startCurve.y - startOuter.y)
    : tangentOrFallback(c1x - startCurve.x, c1y - startCurve.y, startNormal.x, startNormal.y)
  const et = hasEndLead
    ? normDir(endOuter.x - endCurve.x, endOuter.y - endCurve.y)
    : tangentOrFallback(endCurve.x - c2x, endCurve.y - c2y, -endNormal.x, -endNormal.y)

  return {
    d,
    points: [{ x: startOuter.x, y: startOuter.y }, { x: endOuter.x, y: endOuter.y }],
    mid: {
      x: 0.125 * startCurve.x + 0.375 * c1x + 0.375 * c2x + 0.125 * endCurve.x,
      y: 0.125 * startCurve.y + 0.375 * c1y + 0.375 * c2y + 0.125 * endCurve.y,
    },
    st,
    et,
    isElbow: false,
    isCurved: true,
    cpx: c1x,
    cpy: c1y,
    c2x,
    c2y,
    startStub: hasStartLead ? startCurve : null,
    endStub: hasEndLead ? endCurve : null,
    hasStartLead,
    hasEndLead,
  }
}

/** Convert polyline to SVG path with rounded corners. */
export function filletedPolylinePathD(points, cornerRadius = 10) {
  // Every path has a `mid` (labels and the sketch box read it), short ones included.
  if (!points?.length) return { d: '', points: [], st: { dx: 1, dy: 0 }, et: { dx: 1, dy: 0 }, mid: { x: 0, y: 0 } }
  if (points.length === 1) {
    const p = points[0]
    return { d: `M ${p.x} ${p.y}`, points: [p], st: { dx: 1, dy: 0 }, et: { dx: 1, dy: 0 }, mid: { x: p.x, y: p.y } }
  }
  if (points.length === 2) {
    const [a, b] = points
    const d = `M ${a.x} ${a.y} L ${b.x} ${b.y}`
    const dir = normDir(b.x - a.x, b.y - a.y)
    return { d, points: [a, b], st: dir, et: dir, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  }

  let d = `M ${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]
    const curr = points[i]
    const next = points[i + 1]
    const len1 = Math.hypot(curr.x - prev.x, curr.y - prev.y)
    const len2 = Math.hypot(next.x - curr.x, next.y - curr.y)
    const r = Math.min(cornerRadius, len1 * 0.48, len2 * 0.48)
    if (r < 1 || len1 < 2 || len2 < 2) {
      d += ` L ${curr.x} ${curr.y}`
      continue
    }
    const u1x = (curr.x - prev.x) / len1
    const u1y = (curr.y - prev.y) / len1
    const u2x = (next.x - curr.x) / len2
    const u2y = (next.y - curr.y) / len2
    const ax = curr.x - u1x * r
    const ay = curr.y - u1y * r
    const bx = curr.x + u2x * r
    const by = curr.y + u2y * r
    d += ` L ${ax} ${ay} Q ${curr.x} ${curr.y} ${bx} ${by}`
  }
  const last = points[points.length - 1]
  d += ` L ${last.x} ${last.y}`

  const st = normDir(points[1].x - points[0].x, points[1].y - points[0].y)
  const et = normDir(last.x - points[points.length - 2].x, last.y - points[points.length - 2].y)
  const midIdx = Math.floor((points.length - 1) / 2)
  const mid = {
    x: (points[midIdx].x + points[midIdx + 1].x) / 2,
    y: (points[midIdx].y + points[midIdx + 1].y) / 2,
  }
  return { d, points, st, et, mid }
}

export function buildElbowPortRoute(startTerm, endTerm, cornerRadius, routed = null) {
  const pts = routed || buildElbowPoints(startTerm, endTerm)
  const { d, points, st, et, mid } = filletedPolylinePathD(pts, cornerRadius)
  return {
    d,
    points,
    mid,
    st,
    et,
    isElbow: true,
    isCurved: false,
    cpx: null,
    cpy: null,
    fillet: null,
  }
}
