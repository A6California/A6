/**
 * Shared connector geometry — arrows, lines, hit layers, SVG export.
 */

import {
  anchorFromCursor,
  anchorFromDirection,
  boundTerminal,
  buildCurvedPortPath,
  buildElbowPoints,
  buildElbowPortRoute,
  connectorEdgeBandPage,
  filletedPolylinePathD,
  freeCurveTangents,
  freeTerminal,
  interiorAnchorFromPoint,
  isInteriorAnchor,
  resolvePort,
  rotatePointForShape,
  unrotatePointForShape,
} from './connectorPorts.js'
import { computeBoardDiff, elbowSurroundings, isAreaDirtyByDiff, routeElbowAround } from './elbowAvoid.js'

export {
  anchorFromCursor,
  anchorFromDirection,
  anchorFromPoint,
  connectorEdgeBandPage,
  connectorGapPage,
  connectorSnapPaddingPage,
  interiorAnchorFromPoint,
  isInteriorAnchor,
  pointFromAnchor,
  resolvePort,
  rotatePointForShape,
  rotateVectorForShape,
  SIDE_NORMALS,
  unrotatePointForShape,
} from './connectorPorts.js'

function _clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

/** Ray from `fromPt` toward shape centre → bbox edge intersection. */
export function getEdgePoint(fromPt, shape) {
  const localFrom = unrotatePointForShape(shape, fromPt)
  const cx = shape.x + shape.w / 2
  const cy = shape.y + shape.h / 2
  const dx = cx - localFrom.x
  const dy = cy - localFrom.y
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return { x: cx, y: cy }

  const hw = shape.w / 2
  const hh = shape.h / 2
  const tx = Math.abs(dx) > 0.01 ? 1 - hw / Math.abs(dx) : -Infinity
  const ty = Math.abs(dy) > 0.01 ? 1 - hh / Math.abs(dy) : -Infinity
  const t = Math.min(1, Math.max(0, Math.max(tx, ty)))
  return rotatePointForShape(shape, { x: localFrom.x + t * dx, y: localFrom.y + t * dy })
}

const VALID_SIDES = new Set(['n', 's', 'e', 'w'])

function normalizeAnchor(rawAnchor) {
  if (!rawAnchor || typeof rawAnchor !== 'object') return null
  if (VALID_SIDES.has(rawAnchor.side)) {
    const t = Number.isFinite(Number(rawAnchor.t)) ? _clamp(Number(rawAnchor.t), 0, 1) : 0.5
    const gap = Number.isFinite(Number(rawAnchor.gap)) ? _clamp(Number(rawAnchor.gap), 0, 40) : null
    return {
      side: rawAnchor.side,
      t,
      ...(rawAnchor.level === true ? { level: true } : {}),
      ...(gap != null && gap > 0 ? { gap } : {}),
    }
  }
  if (isInteriorAnchor(rawAnchor)) {
    return {
      rx: _clamp(Number(rawAnchor.rx), -0.25, 1.25),
      ry: _clamp(Number(rawAnchor.ry), -0.25, 1.25),
    }
  }
  return null
}

export function normalizeBinding(raw) {
  if (!raw) return null
  const shapeId = raw.shapeId || raw.boundShapeId || (typeof raw === 'string' ? raw : null)
  if (!shapeId) return null
  const binding = { shapeId }
  const anchor = normalizeAnchor(raw.anchor)
  if (anchor) binding.anchor = anchor
  return binding
}

function shapeCenter(shape) {
  return { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2 }
}

/**
 * A `level` end anchor lands where the start is level with it (A6-593): on a
 * side edge at the start's height, on a top or bottom edge at its x, so a
 * link drawn across reads as one straight line wherever the layout settles.
 */
function levelAnchor(anchor, shape, startPt) {
  if (!anchor?.level || !startPt) return anchor
  const localStart = unrotatePointForShape(shape, startPt)
  const clamp = v => Math.min(0.95, Math.max(0.05, v))
  const across = anchor.side === 'e' || anchor.side === 'w'
  const t = across ? (localStart.y - shape.y) / (shape.h || 1) : (localStart.x - shape.x) / (shape.w || 1)
  return {
    side: anchor.side,
    t: clamp(t),
    ...(anchor.gap != null ? { gap: anchor.gap } : {}),
  }
}

/** Resolve FigJam-style terminals for both ends of a connector. */
export function resolveConnectorTerminals({
  startBinding,
  endBinding,
  startFallback,
  endFallback,
  shapesMap,
  zoom = 1,
}) {
  const startB = normalizeBinding(startBinding)
  const endB = normalizeBinding(endBinding)
  const startShape = startB?.shapeId ? shapesMap?.[startB.shapeId] : null
  const endShape = endB?.shapeId ? shapesMap?.[endB.shapeId] : null

  const approxEnd = endShape ? shapeCenter(endShape) : endFallback
  const approxStart = startShape ? shapeCenter(startShape) : startFallback

  let startTerm
  if (startShape) {
    const anchor = startB.anchor ?? anchorFromDirection(startShape, approxEnd, true)
    startTerm = boundTerminal(startShape, anchor, approxEnd, zoom)
  } else {
    startTerm = freeTerminal(startFallback, approxEnd)
  }

  let endTerm
  if (endShape) {
    const anchor = levelAnchor(endB.anchor, endShape, startTerm.edge) ?? anchorFromDirection(endShape, approxStart, true)
    endTerm = boundTerminal(endShape, anchor, approxStart, zoom)
  } else {
    endTerm = freeTerminal(endFallback, approxStart)
  }

  return { startTerm, endTerm }
}

/**
 * Snap a dragged connector end onto `shape`. Deep inside the shape binds to
 * the whole shape (no anchor; the side follows the other end). Near an edge
 * binds to that spot on the edge (see `anchorFromCursor`).
 */
export function snapBindingToShape(shape, otherPt, cursorPt, zoom = 1) {
  const anchor = anchorFromCursor(shape, cursorPt, { otherPt, zoom })
  const resolved = anchor ?? anchorFromDirection(shape, otherPt ?? cursorPt, true)
  const port = resolvePort(shape, resolved, otherPt, zoom)
  return {
    point: port.outer,
    binding: anchor ? { shapeId: shape.id, anchor } : { shapeId: shape.id },
    port,
    whole: !anchor,
  }
}

/** Binding for connector start (pointer down on shape). */
export function bindingFromCursor(shape, cursorPt, zoom = 1) {
  const anchor = anchorFromCursor(shape, cursorPt, { zoom })
  return anchor ? { shapeId: shape.id, anchor } : { shapeId: shape.id }
}

export function resolveEndpoint(binding, fallbackX, fallbackY, shapesMap, otherPt, zoom = 1) {
  const b = normalizeBinding(binding)
  if (b?.shapeId && shapesMap) {
    const target = shapesMap[b.shapeId]
    if (target) {
      if (b.anchor) {
        return resolvePort(target, b.anchor, otherPt, zoom).outer
      }
      const from = otherPt ?? { x: fallbackX, y: fallbackY }
      const anchor = anchorFromDirection(target, from, true)
      return resolvePort(target, anchor, from, zoom).outer
    }
  }
  return { x: fallbackX, y: fallbackY }
}

function normDir(dx, dy) {
  const len = Math.sqrt(dx * dx + dy * dy) || 1
  return { dx: dx / len, dy: dy / len }
}

export function buildArrowPath(x1, y1, x2, y2, bend = 0) {
  if (Math.abs(bend) < 0.005) {
    return {
      d: `M ${x1} ${y1} L ${x2} ${y2}`,
      cpx: (x1 + x2) / 2,
      cpy: (y1 + y2) / 2,
    }
  }
  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.sqrt(dx * dx + dy * dy) || 1
  const px = -dy / len
  const py = dx / len
  const off = len * bend * 0.4
  const cpx = mx + px * off
  const cpy = my + py * off
  return {
    d: `M ${x1} ${y1} Q ${cpx} ${cpy} ${x2} ${y2}`,
    cpx,
    cpy,
  }
}

/**
 * Build connector path from resolved terminals (FigJam-style).
 * routing: 'direct' | 'curved' | 'elbow'
 */
export function buildConnectorRoute(startTerm, endTerm, opts = {}) {
  const { routing = 'direct', strokeWidth = 4, bend = 0, avoid } = opts
  const cornerRadius = Math.max(6, Math.min(14, (strokeWidth ?? 4) * 2.2))

  if (routing === 'elbow') {
    // `avoid` (arrowRouteAvoid): go around other shapes and off other arrows' lines.
    const around = elbowPointsAround(startTerm, endTerm, avoid)
    const elbow = buildElbowPortRoute(startTerm, endTerm, cornerRadius, around)
    return { routing: 'elbow', ...elbow, pathD: elbow.d }
  }

  if (routing === 'curved') {
    let startNormal = startTerm.normal
    let endNormal = endTerm.normal
    // Free–free: soften endpoint tangents so the line leaves/arrives more forward along the chord.
    if (!startTerm.bound && !endTerm.bound) {
      const { startNormal: freeStart, endNormal: freeEnd, len } = freeCurveTangents(
        startTerm.outer,
        endTerm.outer,
      )
      startNormal = freeStart
      endNormal = freeEnd
      const handle = Math.max(20, Math.min(len * 0.42, len * 0.5))
      const curved = buildCurvedPortPath(startTerm.outer, startNormal, endTerm.outer, endNormal, { handle })
      return { routing: 'curved', ...curved, pathD: curved.d }
    }
    const curvedOpts = {
      startStub: startTerm.bound ? startTerm.stub : undefined,
      endStub: endTerm.bound ? endTerm.stub : undefined,
    }
    const curved = buildCurvedPortPath(startTerm.outer, startNormal, endTerm.outer, endNormal, curvedOpts)
    return { routing: 'curved', ...curved, pathD: curved.d }
  }

  const x1 = startTerm.outer.x
  const y1 = startTerm.outer.y
  const x2 = endTerm.outer.x
  const y2 = endTerm.outer.y

  const isCurved = Math.abs(bend) >= 0.005
  const { d, cpx, cpy } = buildArrowPath(x1, y1, x2, y2, bend)
  const mid = isCurved
    ? { x: 0.25 * x1 + 0.5 * cpx + 0.25 * x2, y: 0.25 * y1 + 0.5 * cpy + 0.25 * y2 }
    : { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
  const st = isCurved ? normDir(cpx - x1, cpy - y1) : normDir(x2 - x1, y2 - y1)
  const et = isCurved ? normDir(x2 - cpx, y2 - cpy) : normDir(x2 - x1, y2 - y1)

  return {
    d,
    pathD: d,
    routing: 'direct',
    isElbow: false,
    isCurved,
    cpx,
    cpy,
    points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
    mid,
    st,
    et,
  }
}

/** The route around (null with nothing to avoid): worked out once per board when `avoid` can say so, else now. */
function elbowPointsAround(startTerm, endTerm, avoid) {
  if (!avoid) return null
  const settled = avoid.settled?.()
  return settled?.length >= 2 ? settled : routeElbowAround(startTerm, endTerm, avoid).points
}

/**
 * The route each arrow on a board settles on, once per shapes map (the store
 * replaces the map on every change), so an elbow arrow keeps off the lines
 * the arrows before it really take. Across consecutive maps, unaffected arrows
 * reuse the previous frame's settled points in O(1). Direct arrows are their
 * straight line; curves are left out.
 */
const settledBoards = new WeakMap()
let lastSettledBoard = null
const IN_PROGRESS = Symbol('in-progress')

function boardStateFor(shapesMap) {
  let state = settledBoards.get(shapesMap)
  if (state) return state
  let diff = null
  let prevEntries = null
  if (lastSettledBoard && lastSettledBoard.shapesMap !== shapesMap && lastSettledBoard.entries.size > 0) {
    const candidate = computeBoardDiff(lastSettledBoard.shapesMap, shapesMap)
    if (candidate.reusable) {
      diff = candidate
      prevEntries = lastSettledBoard.entries
    }
  }
  state = { shapesMap, entries: new Map(), diff, prevEntries }
  settledBoards.set(shapesMap, state)
  if (lastSettledBoard) {
    lastSettledBoard.diff = null
    lastSettledBoard.prevEntries = null
  }
  lastSettledBoard = state
  return state
}

function arrowEndpointPair(shape, shapesMap) {
  const startId = normalizeBinding(shape?.props?.startBinding)?.shapeId ?? null
  const endId = normalizeBinding(shape?.props?.endBinding)?.shapeId ?? null
  return {
    startId,
    endId,
    startShape: startId ? (shapesMap?.[startId] ?? null) : null,
    endShape: endId ? (shapesMap?.[endId] ?? null) : null,
  }
}

function samePoints(a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false
  }
  return true
}

function earlierDepsUnchanged(earlierDeps, shapesMap, zoom, state) {
  if (!earlierDeps?.size) return true
  for (const depId of earlierDeps) {
    if (state.diff.directlyDirtyArrowIds.has(depId)) return false
    const depShape = shapesMap[depId]
    const prevDep = state.prevEntries.get(depId)
    if (!depShape || !prevDep || prevDep === IN_PROGRESS) return false
    const depPoints = settledArrowPoints(depShape, shapesMap, zoom)
    if (!samePoints(depPoints, prevDep.points)) return false
  }
  return true
}

function tryReuseSettledEntry(shape, shapesMap, zoom, state) {
  if (!state.diff || !state.prevEntries) return null
  const prevEntry = state.prevEntries.get(shape.id)
  if (!prevEntry || prevEntry === IN_PROGRESS || prevEntry.shape !== shape) return null
  const { startShape, endShape } = arrowEndpointPair(shape, shapesMap)
  if (startShape !== prevEntry.startShape || endShape !== prevEntry.endShape) return null
  if (!prevEntry.area) return prevEntry
  if (isAreaDirtyByDiff(shape, prevEntry, state.diff)) return null
  if (!earlierDepsUnchanged(prevEntry.earlierDeps, shapesMap, zoom, state)) return null
  return prevEntry
}

function buildElbowSurroundings(shape, shapesMap, startTerm, endTerm, zoom, onDeps = null) {
  return elbowSurroundings(shape, shapesMap, {
    startTerm,
    endTerm,
    zoom,
    onDeps,
    routeOf: (other) => settledArrowPoints(other, shapesMap, zoom),
    portsOf: (other) => plainArrowEnds(other, shapesMap, zoom),
  })
}

function computeSettledEntry(shape, shapesMap, zoom, state) {
  const deps = { area: null, earlierDeps: new Set() }
  const rawPoints = arrowPointsOnBoard(shape, shapesMap, zoom, deps)
  const prevEntry = state.prevEntries?.get(shape.id)
  const points = prevEntry && prevEntry !== IN_PROGRESS && samePoints(rawPoints, prevEntry.points)
    ? prevEntry.points
    : rawPoints
  const { startId, endId, startShape, endShape } = arrowEndpointPair(shape, shapesMap)
  return {
    shape,
    startId,
    endId,
    startShape,
    endShape,
    area: deps.area,
    earlierDeps: deps.earlierDeps,
    points,
  }
}

function settledArrowPoints(shape, shapesMap, zoom) {
  const state = boardStateFor(shapesMap)
  const existing = state.entries.get(shape.id)
  if (existing !== undefined) {
    return existing === IN_PROGRESS ? [] : existing.points
  }
  state.entries.set(shape.id, IN_PROGRESS)
  const entry = tryReuseSettledEntry(shape, shapesMap, zoom, state) ?? computeSettledEntry(shape, shapesMap, zoom, state)
  state.entries.set(shape.id, entry)
  return entry.points
}

function arrowPointsOnBoard(shape, shapesMap, zoom, onDeps = null) {
  const routing = shape.props?.routing ?? 'direct'
  if (routing !== 'elbow' && (routing !== 'direct' || Math.abs(shape.props?.bend ?? 0) >= 0.005)) return []
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, shapesMap, zoom)
  if (routing !== 'elbow') return [startTerm.outer, endTerm.outer]
  const avoid = buildElbowSurroundings(shape, shapesMap, startTerm, endTerm, zoom, onDeps)
  return avoid ? routeElbowAround(startTerm, endTerm, avoid).points : buildElbowPoints(startTerm, endTerm)
}

/** Where an arrow meets its boxes before any route around: its two terminals. */
function plainArrowEnds(shape, shapesMap, zoom) {
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, shapesMap, zoom)
  return [startTerm.outer, endTerm.outer]
}

/**
 * What an elbow arrow on the board routes around (src/canvas-engine/utils/elbowAvoid.js),
 * for buildConnectorRoute's `avoid`; null for other routings. Every place that
 * draws or hits an arrow passes it, so the line, its hit band and its label agree.
 */
export function arrowRouteAvoid(shape, shapesMap, { startTerm, endTerm, zoom = 1 } = {}) {
  if (shape?.props?.routing !== 'elbow' || !shapesMap || !startTerm || !endTerm) return null
  const own = shapesMap[shape.id] === shape
  if (own && boardStateFor(shapesMap).entries.get(shape.id) !== IN_PROGRESS) {
    const points = settledArrowPoints(shape, shapesMap, zoom)
    return points?.length >= 2 ? { settled: () => points } : null
  }
  return buildElbowSurroundings(shape, shapesMap, startTerm, endTerm, zoom)
}

/** The two ends a route was drawn to: an elbow's first and last point, else the terminals'. */
export function routeEnds(geom, startTerm, endTerm) {
  const points = geom?.isElbow && geom.points?.length >= 2 ? geom.points : null
  return points
    ? { start: points[0], end: points[points.length - 1] }
    : { start: startTerm.outer, end: endTerm.outer }
}

/** Live preview + commit helper for arrow-draw interaction. */
export function computeConnectorPreview({
  startBinding,
  endBinding,
  startFallback,
  endFallback,
  shapesMap,
  routing = 'direct',
  strokeWidth = 4,
  zoom = 1,
  bend = 0,
}) {
  const { startTerm, endTerm } = resolveConnectorTerminals({
    startBinding,
    endBinding,
    startFallback,
    endFallback,
    shapesMap,
    zoom,
  })
  const geom = buildConnectorRoute(startTerm, endTerm, { routing, strokeWidth, zoom, bend })
  return {
    ...geom,
    startTerm,
    endTerm,
    x1: startTerm.outer.x,
    y1: startTerm.outer.y,
    x2: endTerm.outer.x,
    y2: endTerm.outer.y,
    snap: {
      start: startBinding?.shapeId
        ? { shapeId: startBinding.shapeId, anchor: startTerm.anchor, port: startTerm.outer, whole: !startBinding.anchor }
        : null,
      end: endBinding?.shapeId
        ? { shapeId: endBinding.shapeId, anchor: endTerm.anchor, port: endTerm.outer, whole: !endBinding.anchor }
        : null,
    },
  }
}

export function resolveArrowEndpoints(shape, shapesMap, zoom = 1) {
  const {
    startX = 0, startY = 0, endX = 100, endY = 0,
    startBinding = null,
    endBinding = null,
  } = shape.props || {}

  const fallbackStart = { x: shape.x + startX, y: shape.y + startY }
  const fallbackEnd = { x: shape.x + endX, y: shape.y + endY }

  const { startTerm, endTerm } = resolveConnectorTerminals({
    startBinding,
    endBinding,
    startFallback: fallbackStart,
    endFallback: fallbackEnd,
    shapesMap,
    zoom,
  })

  return {
    start: startTerm.outer,
    end: endTerm.outer,
    startTerm,
    endTerm,
  }
}

const arrowBoundsCache = new WeakMap()
const resolvedRouteCache = new WeakMap()

function boundsFromEndpoints(start, end) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  }
}

function routeCacheKey(shape, shapesMap, zoom) {
  const routing = shape?.props?.routing ?? 'direct'
  const { startShape, endShape } = arrowEndpointPair(shape, shapesMap)
  const isOwnElbow = routing === 'elbow' && Boolean(shapesMap && shapesMap[shape.id] === shape)
  const settledPoints = isOwnElbow ? settledArrowPoints(shape, shapesMap, zoom) : null
  const canCache = Boolean(shape && typeof shape === 'object') && (routing !== 'elbow' || !shapesMap || isOwnElbow)
  return { canCache, startShape, endShape, zoom, settledPoints }
}

function matchingCachedRoute(shape, key) {
  if (!key.canCache) return null
  const cached = resolvedRouteCache.get(shape)
  if (!cached) return null
  if (cached.startShape !== key.startShape || cached.endShape !== key.endShape) return null
  if (cached.zoom !== key.zoom || cached.settledPoints !== key.settledPoints) return null
  return cached.result
}

function computeArrowRoute(shape, shapesMap, zoom) {
  const { start, end, startTerm, endTerm } = resolveArrowEndpoints(shape, shapesMap, zoom)
  const { bend = 0, routing = 'direct', strokeWidth = 4 } = shape?.props || {}
  const avoid = arrowRouteAvoid(shape, shapesMap, { startTerm, endTerm, zoom })
  const geom = buildConnectorRoute(startTerm, endTerm, { bend, routing, strokeWidth, zoom, avoid })
  return { startTerm, endTerm, geom, bounds: boundsFromEndpoints(start, end) }
}

/**
 * Resolve endpoints, route geometry, and page bounds for an arrow, returning
 * an identical object reference across frames while endpoints, settled elbow
 * points, arrow props, and `zoom` stay unchanged.
 */
export function resolveArrowRoute(shape, shapesMap, zoom = 1) {
  const key = routeCacheKey(shape, shapesMap, zoom)
  const hit = matchingCachedRoute(shape, key)
  if (hit) return hit
  const result = computeArrowRoute(shape, shapesMap, zoom)
  if (key.canCache) {
    resolvedRouteCache.set(shape, {
      startShape: key.startShape,
      endShape: key.endShape,
      zoom: key.zoom,
      settledPoints: key.settledPoints,
      result,
    })
  }
  return result
}

/**
 * Page-space box of an arrow from its resolved ends. A bound arrow's stored
 * x/y/endX/endY can be stale or a placeholder (Em's connect writes 0,0); the
 * bound shapes are the truth, the same way ArrowShape draws it.
 */
export function arrowPageBounds(shape, shapesMap) {
  if (!shape || typeof shape !== 'object') return { x: 0, y: 0, w: 0, h: 0 }
  const map = shapesMap || {}
  const { startShape, endShape } = arrowEndpointPair(shape, map)
  const cached = arrowBoundsCache.get(shape)
  if (cached && cached.startShape === startShape && cached.endShape === endShape) {
    return cached.bounds
  }
  const { start, end } = resolveArrowEndpoints(shape, map, 1)
  const bounds = boundsFromEndpoints(start, end)
  arrowBoundsCache.set(shape, { startShape, endShape, bounds })
  return bounds
}

/**
 * The arrow with its stored box rewritten from its resolved ends: x/y at the
 * top-left, start/end relative to it — what the arrow tool stores.
 */
export function withResolvedArrowBox(shape, shapesMap) {
  if (!shape || shape.type !== 'arrow') return shape
  const { start, end } = resolveArrowEndpoints(shape, shapesMap || {}, 1)
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  return {
    ...shape,
    x,
    y,
    w: Math.max(Math.abs(end.x - start.x), 1),
    h: Math.max(Math.abs(end.y - start.y), 1),
    props: {
      ...shape.props,
      startX: start.x - x,
      startY: start.y - y,
      endX: end.x - x,
      endY: end.y - y,
    },
  }
}

/** Append a page-space point to a native line shape; returns full shape patch. */
export function appendLinePoint(shape, pagePoint) {
  if (!shape || shape.type !== 'line' || !pagePoint) return null
  const existing = linePagePoints(shape)
  const nextAbs = [...existing, { x: pagePoint.x, y: pagePoint.y }]
  const rebuilt = pagePointsToLineShape(nextAbs, {
    spline: shape.props?.spline,
    color: shape.props?.color,
    strokeWidth: shape.props?.strokeWidth,
    dash: shape.props?.dash,
  })
  if (!rebuilt) return null
  return {
    x: rebuilt.x,
    y: rebuilt.y,
    w: rebuilt.w,
    h: rebuilt.h,
    props: rebuilt.props,
  }
}

/**
 * Freeze a connector at its current page endpoints and drop shape bindings
 * so a body drag can translate it, including off the shapes it was snapped to.
 * x/y stay put so an in-progress move can keep using the original origin.
 */
export function unbindArrowInPlace(shape, shapesMap) {
  if (!shape || shape.type !== 'arrow') return null
  const { start, end } = resolveArrowEndpoints(shape, shapesMap, 1)
  return {
    props: {
      startX: start.x - shape.x,
      startY: start.y - shape.y,
      endX: end.x - shape.x,
      endY: end.y - shape.y,
      startBinding: undefined,
      endBinding: undefined,
    },
  }
}

/** Page-space points from a line shape. */
export function linePagePoints(shape) {
  const pts = shape.props?.points || []
  return pts.map(p => ({ x: shape.x + p.x, y: shape.y + p.y }))
}

export function buildLinePathD(points, spline = 'line') {
  if (!points?.length) return ''
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`
  if (spline !== 'cubic' || points.length === 2) {
    return `M ${points[0].x} ${points[0].y} ${points.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ')}`
  }
  let d = `M ${points[0].x} ${points[0].y}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[0]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] || p2
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = p1.y + (p2.y - p0.y) / 6
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`
  }
  return d
}

/** Build native line shape from page-space points. */
export function pagePointsToLineShape(absPoints, extraProps = {}) {
  if (!absPoints?.length) return null
  const pad = 4
  const xs = absPoints.map(p => p.x)
  const ys = absPoints.map(p => p.y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const maxX = Math.max(...xs)
  const maxY = Math.max(...ys)
  const ox = minX - pad
  const oy = minY - pad
  return {
    type: 'line',
    x: ox,
    y: oy,
    w: Math.max(maxX - minX + pad * 2, 1),
    h: Math.max(maxY - minY + pad * 2, 1),
    props: {
      points: absPoints.map(p => ({ x: p.x - ox, y: p.y - oy })),
      spline: extraProps.spline || 'line',
      color: extraProps.color || '#2A2928',
      strokeWidth: extraProps.strokeWidth ?? 1,
      dash: extraProps.dash || 'solid',
    },
  }
}

/** Convert Tldraw line points object → sorted array of relative points. */
export function tldrawLinePointsToRelative(pointsObj) {
  if (!pointsObj) return []
  const entries = Object.values(pointsObj).sort((a, b) =>
    String(a.index ?? a.id ?? '').localeCompare(String(b.index ?? b.id ?? ''))
  )
  return entries.map(p => ({ x: p.x ?? 0, y: p.y ?? 0 }))
}

export function tldrawLinePointsToAbsolute(pointsObj, originX, originY) {
  return tldrawLinePointsToRelative(pointsObj).map(p => ({
    x: (originX || 0) + p.x,
    y: (originY || 0) + p.y,
  }))
}

export { filletedPolylinePathD }
