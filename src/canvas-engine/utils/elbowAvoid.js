/**
 * Elbow connectors that go around other shapes.
 *
 * The plain elbow (buildElbowPoints) only knows its two ends, so on a grid a
 * loop-back from the last box to the first ran straight through the box in
 * between, over its text, and along the same line as the forward arrows, which
 * then read as double-headed (test run 2026-11-22).
 *
 * This is a small, bounded search, run only when the plain route is in the
 * way: it crosses a shape that is not one of its ends, or lies on another
 * arrow's segment. The candidates are the plain route from each side of a
 * whole-shape end (an end the person pinned to a spot keeps its side) and
 * three-leg routes through a lane: the clear lines between shapes and the
 * lines just outside them all. Each is scored by the shapes it crosses, the
 * length it shares with other arrows, its bends and its length; the cheapest
 * wins, and the plain route stays when nothing does better.
 */

import { boundTerminal, buildElbowPoints } from './connectorPorts.js'

const SIDES = ['n', 'e', 's', 'w']
/** Clearance between a lane outside the shapes and the shapes. */
const LANE_MARGIN = 32
/** Look this far around the two ends for shapes in the way. */
const REACH = 640
/** At most this many shapes are checked, nearest first. */
const MAX_OBSTACLES = 48
/** At most this many lanes per axis. */
const MAX_LANES = 10
/** Shared length below this is a touch, not a line drawn twice. */
const OVERLAP_SLACK = 8
/** Two parallel legs closer than this read as one line drawn twice. */
const SAME_LINE = 12
const CROSS_COST = 1e6
const OVERLAP_COST = 400
const BEND_COST = 60
const LEG_CROSS_COST = 120
/** A leg closer than this to a box it does not cross runs along its edge. */
const CLEARANCE = 12
const TOUCH_COST = 3000
/** An end this close to where another arrow meets the same box reads as one double-headed arrow. */
const PORT_NEAR = 20
const PORT_COST = 1500
/** An arrowhead needs a straight last leg at least this long. */
const MIN_LAST_LEG = 16
const SHORT_LAST_COST = 500
const NOT_OBSTACLES = new Set(['arrow', 'line', 'draw', 'frame', 'group'])

const rectOf = (shape) => ({ x: Number(shape.x) || 0, y: Number(shape.y) || 0, w: Number(shape.w) || 0, h: Number(shape.h) || 0 })
const contains = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y
  && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h

function unionOf(rects) {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

const near = (rect, area) => rect.x < area.x + area.w && rect.x + rect.w > area.x && rect.y < area.y + area.h && rect.y + rect.h > area.y

/** Does an axis-aligned segment pass through the inside of rect (its edges do not count)? */
export function segmentCrossesRect(a, b, rect, inset = 1) {
  const x0 = rect.x + inset
  const y0 = rect.y + inset
  const x1 = rect.x + rect.w - inset
  const y1 = rect.y + rect.h - inset
  if (x1 <= x0 || y1 <= y0) return false
  const sx0 = Math.min(a.x, b.x)
  const sx1 = Math.max(a.x, b.x)
  const sy0 = Math.min(a.y, b.y)
  const sy1 = Math.max(a.y, b.y)
  return sx1 > x0 && sx0 < x1 && sy1 > y0 && sy0 < y1
}

/** Length two axis-aligned segments share when they lie on the same line. */
export function sharedLength(a, b, c, d, tolerance = 2) {
  const horizontal = (p, q) => Math.abs(p.y - q.y) < 0.5
  if (horizontal(a, b) && horizontal(c, d) && Math.abs(a.y - c.y) <= tolerance) {
    return Math.max(0, Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)))
  }
  const vertical = (p, q) => Math.abs(p.x - q.x) < 0.5
  if (vertical(a, b) && vertical(c, d) && Math.abs(a.x - c.x) <= tolerance) {
    return Math.max(0, Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)))
  }
  return 0
}

/** Drop repeated points and points in the middle of a straight run. */
export function simplifyPolyline(points) {
  const out = []
  for (const p of points) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) continue
    const prev = out[out.length - 2]
    if (prev && last && ((Math.abs(prev.x - last.x) < 0.01 && Math.abs(last.x - p.x) < 0.01) || (Math.abs(prev.y - last.y) < 0.01 && Math.abs(last.y - p.y) < 0.01))) {
      out[out.length - 1] = p
      continue
    }
    out.push(p)
  }
  return out
}

/** A route that turns straight back on itself retraces its own line. */
function doublesBack(points) {
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]
    const b = points[i]
    const c = points[i + 1]
    if ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < 0) return true
  }
  return false
}

function crossings(points, rects) {
  let hits = 0
  for (const rect of rects) {
    for (let i = 1; i < points.length; i++) {
      if (segmentCrossesRect(points[i - 1], points[i], rect)) { hits += 1; break }
    }
  }
  return hits
}

const grown = (r, by) => ({ x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 })

/** Boxes a route runs along or close by without crossing; an end's own legs out and in do not count. */
function touches(points, obstacles, ends) {
  let count = 0
  const near = (rect, from, to) => {
    const zone = grown(rect, CLEARANCE)
    for (let i = from; i < to; i++) {
      if (segmentCrossesRect(points[i - 1], points[i], zone, 0)) return true
    }
    return false
  }
  for (const rect of obstacles) if (near(rect, 1, points.length)) count += 1
  for (const rect of ends) if (near(rect, 2, points.length - 1)) count += 1
  return count
}

function overlapWith(points, segments) {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    for (const [c, d] of segments) total += sharedLength(points[i - 1], points[i], c, d, SAME_LINE)
  }
  return total
}

/** Where two axis-aligned legs cross at a right angle, away from their ends. */
function crossesLeg(a, b, c, d) {
  const h1 = Math.abs(a.y - b.y) < 0.5
  const h2 = Math.abs(c.y - d.y) < 0.5
  if (h1 === h2) return false
  const [h, v] = h1 ? [[a, b], [c, d]] : [[c, d], [a, b]]
  const x = v[0].x
  const y = h[0].y
  const inside = (p, lo, hi) => p > Math.min(lo, hi) + 1 && p < Math.max(lo, hi) - 1
  return inside(x, h[0].x, h[1].x) && inside(y, v[0].y, v[1].y)
}

function legCrossings(points, segments) {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    for (const [c, d] of segments) if (crossesLeg(points[i - 1], points[i], c, d)) total += 1
  }
  return total
}

function lengthOf(points) {
  let total = 0
  for (let i = 1; i < points.length; i++) total += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y)
  return total
}

/** How many of the route's two ends sit on a spot another arrow already meets. */
function portClashes(points, ports) {
  const taken = (p) => ports.some((q) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) < PORT_NEAR)
  return Number(taken(points[0])) + Number(taken(points[points.length - 1]))
}

/** Cost of one route: shapes crossed first, then lines shared, boxes grazed, shared spots, arrows crossed, bends and length. */
export function scoreRoute(points, { obstacles = [], ends = [], segments = [], ports = [] } = {}) {
  // An end's own shape counts too: a leg that starts on its edge and leaves does not pass through it.
  const hits = crossings(points, obstacles) + crossings(points, ends)
  const overlap = overlapWith(points, segments)
  const shared = overlap > OVERLAP_SLACK ? overlap : 0
  const crossed = legCrossings(points, segments)
  const close = touches(points, obstacles, ends)
  const n = points.length
  const lastLeg = n > 1 ? Math.abs(points[n - 1].x - points[n - 2].x) + Math.abs(points[n - 1].y - points[n - 2].y) : 0
  const shortLast = lastLeg < MIN_LAST_LEG ? SHORT_LAST_COST : 0
  const clashes = portClashes(points, ports)
  return {
    hits,
    overlap: shared,
    clashes,
    cost: hits * CROSS_COST + shared * OVERLAP_COST + close * TOUCH_COST + clashes * PORT_COST + crossed * LEG_CROSS_COST + shortLast + (n - 2) * BEND_COST + lengthOf(points),
  }
}

/** Lines between and around the shapes, along one axis ('x' for vertical lanes). */
function lanesAlong(axis, rects, fixed) {
  const size = axis === 'x' ? 'w' : 'h'
  const lanes = new Set(fixed.map((v) => Math.round(v)))
  if (rects.length) {
    const lo = Math.min(...rects.map((r) => r[axis]))
    const hi = Math.max(...rects.map((r) => r[axis] + r[size]))
    lanes.add(Math.round(lo - LANE_MARGIN))
    lanes.add(Math.round(hi + LANE_MARGIN))
    // The middle of each clear gap between shapes.
    const spans = rects.map((r) => [r[axis], r[axis] + r[size]]).sort((p, q) => p[0] - q[0])
    let reach = spans[0][1]
    for (const [start, end] of spans.slice(1)) {
      if (start > reach + 2) lanes.add(Math.round((reach + start) / 2))
      reach = Math.max(reach, end)
    }
  }
  return [...lanes].slice(0, MAX_LANES)
}

function laneRoutes(s, e, lanes) {
  const routes = []
  for (const y of lanes.y) routes.push([s.outer, s.stub, { x: s.stub.x, y }, { x: e.stub.x, y }, e.stub, e.outer])
  for (const x of lanes.x) routes.push([s.outer, s.stub, { x, y: s.stub.y }, { x, y: e.stub.y }, e.stub, e.outer])
  return routes
}

/**
 * The same end with no straight lead out of its side: between boxes closer
 * than two leads, a lead runs past the middle of the gap and the route has to
 * double back, so the only clean way through the gap is without one.
 */
const withoutLead = (term) => (term.bound ? { ...term, stub: term.outer } : term)

function candidateRoutes(startOptions, endOptions, lanes) {
  const routes = []
  const starts = [...startOptions, ...startOptions.map(withoutLead)]
  const ends = [...endOptions, ...endOptions.map(withoutLead)]
  for (const s of starts) {
    for (const e of ends) {
      for (const raw of [buildElbowPoints(s, e), ...laneRoutes(s, e, lanes)]) routes.push({ raw, s, e })
    }
  }
  return routes
}

/** A bound end is left and entered square to its side, the way the plain elbow does. */
function squareToSides(points, s, e) {
  const along = (a, b, normal, sign) => {
    const dx = (b.x - a.x) * sign
    const dy = (b.y - a.y) * sign
    return dx * normal.x + dy * normal.y > 0 && Math.abs(dx * normal.y - dy * normal.x) < 0.5
  }
  const n = points.length
  if (s.bound && !along(points[0], points[1], s.normal, 1)) return false
  return !e.bound || along(points[n - 2], points[n - 1], e.normal, -1)
}

/**
 * The elbow points for two terminals, around `obstacles` (rects) and off
 * `segments` (other arrows' legs). `startOptions` / `endOptions`: terminals
 * to try at each end, the plain one first.
 */
const listOf = (value) => (typeof value === 'function' ? value() : value || [])
// `ports`: { settled, planned } (portsInUse), or a plain list of settled spots.
const portsList = (value) => {
  const ports = listOf(value)
  return Array.isArray(ports) ? { settled: ports, planned: [] } : ports
}

const isClean = (score) => !score.hits && !score.overlap && !score.clashes

/** The cheapest candidate that leaves and enters square and does not double back, or `best`. */
function cheapest(candidates, world, best) {
  for (const { raw, s, e } of candidates) {
    const points = simplifyPolyline(raw)
    if (points.length < 2 || doublesBack(points) || !squareToSides(points, s, e)) continue
    const score = scoreRoute(points, world)
    if (score.cost < best.cost) best = { points, ...score }
  }
  return best
}

export function routeElbowAround(startTerm, endTerm, around = {}) {
  const plain = buildElbowPoints(startTerm, endTerm)
  const obstacles = around.obstacles || []
  const ends = around.ends || []
  const segments = listOf(around.segments)
  const { settled = [], planned = [] } = portsList(around.ports)
  // Only an arrow before this one, which keeps its route, makes the plain route wrong;
  // a later one's plain spot only steers a route that moves anyway.
  if (isClean(scoreRoute(plain, { obstacles, ends, segments, ports: settled }))) return { points: plain, rerouted: false }
  const world = { obstacles, ends, segments, ports: [...settled, ...planned] }
  const rects = [...obstacles, ...ends]
  const lanes = { x: lanesAlong('x', rects, []), y: lanesAlong('y', rects, []) }
  const candidates = candidateRoutes(around.startOptions || [startTerm], around.endOptions || [endTerm], lanes)
  const best = cheapest(candidates, world, { points: plain, ...scoreRoute(plain, world) })
  return { points: best.points, rerouted: best.points !== plain }
}

/** A whole-shape end may leave from any side; a pinned end keeps its own. */
function terminalOptions(term, binding, shape, otherPt, zoom) {
  if (!term?.bound || !shape || binding?.anchor) return [term]
  const options = [term]
  for (const side of SIDES) {
    if (side === term.anchor?.side) continue
    options.push(boundTerminal(shape, { side, t: 0.5 }, otherPt, zoom))
  }
  return options
}

function bindingOf(raw) {
  if (!raw) return null
  if (typeof raw === 'string') return { shapeId: raw }
  return raw.shapeId ? raw : null
}

const boardIndices = new WeakMap()

export function boardIndexFor(shapesMap) {
  if (!shapesMap || typeof shapesMap !== 'object') {
    return { obstacles: [], arrows: [], obstaclePos: new Map(), arrowPos: new Map() }
  }
  let index = boardIndices.get(shapesMap)
  if (index) return index
  const obstacles = []
  const arrows = []
  const obstaclePos = new Map()
  const arrowPos = new Map()
  for (const shape of Object.values(shapesMap)) {
    if (!shape) continue
    if (shape.type === 'arrow') {
      arrowPos.set(shape.id, arrows.length)
      arrows.push(shape)
    }
    if (!NOT_OBSTACLES.has(shape.type)) {
      const rect = rectOf(shape)
      if (rect.w > 0 && rect.h > 0) {
        obstaclePos.set(shape.id, obstacles.length)
        obstacles.push({ shape, rect })
      }
    }
  }
  index = { obstacles, arrows, obstaclePos, arrowPos }
  boardIndices.set(shapesMap, index)
  return index
}

function pageMatches(aPageId, bPageId) {
  return !(aPageId && bPageId && aPageId !== bPageId)
}

function anyBoundId(raw) {
  if (!raw) return null
  if (typeof raw === 'string') return raw
  return raw.shapeId || raw.boundShapeId || null
}

function collectChangedIds(prevShapesMap, nextShapesMap) {
  const changedIds = new Set()
  for (const id of Object.keys(nextShapesMap)) {
    if (nextShapesMap[id] !== prevShapesMap[id]) changedIds.add(id)
  }
  for (const id of Object.keys(prevShapesMap)) {
    if (!Object.hasOwn(nextShapesMap, id)) changedIds.add(id)
  }
  return changedIds
}

function isOrderPreserved(nextList, prevPosMap, changedIds, idOf) {
  let lastPos = -1
  for (const item of nextList) {
    const id = idOf(item)
    if (changedIds.has(id)) continue
    const pos = prevPosMap.get(id)
    if (pos === undefined || pos <= lastPos) return false
    lastPos = pos
  }
  return true
}

function pushDirtyObstacle(out, shape) {
  if (!shape || NOT_OBSTACLES.has(shape.type)) return
  const rect = rectOf(shape)
  if (rect.w > 0 && rect.h > 0) out.push({ rect, pageId: shape.pageId ?? null })
}

function collectDirtyObstacleRects(changedIds, prevShapesMap, nextShapesMap) {
  const dirtyObstacleRects = []
  for (const id of changedIds) {
    pushDirtyObstacle(dirtyObstacleRects, prevShapesMap[id])
    pushDirtyObstacle(dirtyObstacleRects, nextShapesMap[id])
  }
  return dirtyObstacleRects
}

function arrowEndpointRects(arrow, shapesMap) {
  const rects = []
  const sId = anyBoundId(arrow.props?.startBinding)
  const eId = anyBoundId(arrow.props?.endBinding)
  const sShape = sId ? shapesMap[sId] : null
  const eShape = eId ? shapesMap[eId] : null
  if (sShape) rects.push(rectOf(sShape))
  if (eShape) rects.push(rectOf(eShape))
  return rects
}

function recordDirtyArrow(
  arrow,
  nextShapesMap,
  arrowPos,
  directlyDirtyArrowIds,
  dirtyEndpointShapeIds,
  dirtyEarlierNearArrows,
  includeNear,
) {
  directlyDirtyArrowIds.add(arrow.id)
  const startId = anyBoundId(arrow.props?.startBinding)
  const endId = anyBoundId(arrow.props?.endBinding)
  if (startId) dirtyEndpointShapeIds.add(startId)
  if (endId) dirtyEndpointShapeIds.add(endId)
  if (!includeNear) return
  dirtyEarlierNearArrows.push({
    id: arrow.id,
    pos: arrowPos.get(arrow.id),
    pageId: arrow.pageId ?? null,
    rects: arrowEndpointRects(arrow, nextShapesMap),
  })
}

function isArrowDirectlyDirty(arrow, changedIds, directlyDirtyArrowIds) {
  if (directlyDirtyArrowIds?.has(arrow.id) || changedIds.has(arrow.id)) return true
  const startId = anyBoundId(arrow.props?.startBinding)
  const endId = anyBoundId(arrow.props?.endBinding)
  return Boolean((startId && changedIds.has(startId)) || (endId && changedIds.has(endId)))
}

function collectDirtyArrows(changedIds, nextShapesMap, prevIdx, nextIdx) {
  const directlyDirtyArrowIds = new Set()
  const dirtyEndpointShapeIds = new Set()
  const dirtyEarlierNearArrows = []
  for (const arrow of prevIdx.arrows) {
    if (isArrowDirectlyDirty(arrow, changedIds, null)) {
      recordDirtyArrow(arrow, nextShapesMap, nextIdx.arrowPos, directlyDirtyArrowIds, dirtyEndpointShapeIds, dirtyEarlierNearArrows, false)
    }
  }
  for (const arrow of nextIdx.arrows) {
    if (isArrowDirectlyDirty(arrow, changedIds, directlyDirtyArrowIds)) {
      recordDirtyArrow(arrow, nextShapesMap, nextIdx.arrowPos, directlyDirtyArrowIds, dirtyEndpointShapeIds, dirtyEarlierNearArrows, true)
    }
  }
  return { directlyDirtyArrowIds, dirtyEndpointShapeIds, dirtyEarlierNearArrows }
}

/**
 * Diff two consecutive `shapesMap` snapshots for incremental elbow-route reuse.
 * Returns `{ reusable: false }` if bulk-changed or key-reordered.
 */
export function computeBoardDiff(prevShapesMap, nextShapesMap) {
  if (!prevShapesMap || !nextShapesMap || typeof prevShapesMap !== 'object' || typeof nextShapesMap !== 'object') {
    return { reusable: false }
  }
  const prevIdx = boardIndexFor(prevShapesMap)
  const nextIdx = boardIndexFor(nextShapesMap)
  const changedIds = collectChangedIds(prevShapesMap, nextShapesMap)
  if (changedIds.size > 64 && changedIds.size * 2 > nextIdx.obstacles.length + nextIdx.arrows.length) {
    return { reusable: false }
  }
  const obsPreserved = isOrderPreserved(nextIdx.obstacles, prevIdx.obstaclePos, changedIds, (o) => o.shape.id)
  const arrPreserved = isOrderPreserved(nextIdx.arrows, prevIdx.arrowPos, changedIds, (a) => a.id)
  if (!obsPreserved || !arrPreserved) return { reusable: false }
  const dirtyObstacleRects = collectDirtyObstacleRects(changedIds, prevShapesMap, nextShapesMap)
  const { directlyDirtyArrowIds, dirtyEndpointShapeIds, dirtyEarlierNearArrows } =
    collectDirtyArrows(changedIds, nextShapesMap, prevIdx, nextIdx)
  return {
    reusable: true,
    nextIdx,
    changedIds,
    dirtyObstacleRects,
    directlyDirtyArrowIds,
    dirtyEndpointShapeIds,
    dirtyEarlierNearArrows,
  }
}

/**
 * Whether an arrow's cached surroundings area or endpoint-sharing cohort
 * is affected by `diff`.
 */
export function isAreaDirtyByDiff(arrow, prevEntry, diff) {
  if (!prevEntry?.area) return false
  const { dirtyEndpointShapeIds, dirtyObstacleRects, dirtyEarlierNearArrows, nextIdx } = diff
  if ((prevEntry.startId && dirtyEndpointShapeIds.has(prevEntry.startId))
    || (prevEntry.endId && dirtyEndpointShapeIds.has(prevEntry.endId))) {
    return true
  }
  for (const obs of dirtyObstacleRects) {
    if (pageMatches(arrow.pageId, obs.pageId) && near(obs.rect, prevEntry.area)) return true
  }
  const myPos = nextIdx.arrowPos.get(arrow.id)
  if (myPos === undefined) return true
  for (const item of dirtyEarlierNearArrows) {
    if (item.pos < myPos && pageMatches(arrow.pageId, item.pageId) && item.rects.some((r) => near(r, prevEntry.area))) {
      return true
    }
  }
  return false
}

function recordSurroundingsDeps(onDeps, area) {
  if (!onDeps) return null
  onDeps.area = area
  onDeps.earlierDeps = onDeps.earlierDeps || new Set()
  return onDeps
}

function obstaclesAround(arrow, shapesMap, endShapes, area) {
  const endRects = endShapes.map(rectOf)
  const endIds = new Set(endShapes.map((end) => end.id))
  const found = []
  for (const { shape, rect } of boardIndexFor(shapesMap).obstacles) {
    if (shape.id === arrow.id || endIds.has(shape.id)) continue
    if (arrow.pageId && shape.pageId && shape.pageId !== arrow.pageId) continue
    if (!near(rect, area)) continue
    // A shape around an end (a panel, a background) is where the arrow lives, not in its way.
    if (endRects.some((end) => contains(rect, end))) continue
    found.push(rect)
  }
  const cx = area.x + area.w / 2
  const cy = area.y + area.h / 2
  const away = (r) => Math.abs(r.x + r.w / 2 - cx) + Math.abs(r.y + r.h / 2 - cy)
  return found.sort((a, b) => away(a) - away(b)).slice(0, MAX_OBSTACLES)
}

/**
 * Everything routeElbowAround needs for one elbow arrow on the board.
 * `routeOf(other)` gives another arrow's plain points (its legs are what this
 * arrow keeps off). Only arrows listed before this one count, so of two
 * arrows on one line the later one moves and the earlier one stays.
 */
export function elbowSurroundings(arrow, shapesMap, { startTerm, endTerm, zoom = 1, routeOf = null, portsOf = null, onDeps } = {}) {
  const startBinding = bindingOf(arrow?.props?.startBinding)
  const endBinding = bindingOf(arrow?.props?.endBinding)
  const startShape = startBinding ? shapesMap?.[startBinding.shapeId] : null
  const endShape = endBinding ? shapesMap?.[endBinding.shapeId] : null
  if (!startShape && !endShape) return null
  const endShapes = [startShape, endShape].filter(Boolean)
  const span = unionOf([...endShapes.map(rectOf), { x: startTerm.outer.x, y: startTerm.outer.y, w: 0, h: 0 }, { x: endTerm.outer.x, y: endTerm.outer.y, w: 0, h: 0 }])
  const area = { x: span.x - REACH, y: span.y - REACH, w: span.w + REACH * 2, h: span.h + REACH * 2 }
  const deps = recordSurroundingsDeps(onDeps, area)
  return {
    startOptions: terminalOptions(startTerm, startBinding, startShape, endTerm.outer, zoom),
    endOptions: terminalOptions(endTerm, endBinding, endShape, startTerm.outer, zoom),
    obstacles: obstaclesAround(arrow, shapesMap, endShapes, area),
    ends: endShapes.map(rectOf),
    segments: () => earlierArrowLegs(arrow, shapesMap, area, routeOf, deps),
    ports: () => portsInUse(arrow, shapesMap, endShapes, routeOf, portsOf, deps),
  }
}

/**
 * Where the other arrows meet this arrow's two boxes: an arrow listed before
 * this one where its route ends, a later one where it would plainly meet them.
 */
function portsInUse(arrow, shapesMap, endShapes, routeOf, portsOf, onDeps) {
  const ids = new Set(endShapes.map((shape) => shape.id))
  const ports = { settled: [], planned: [] }
  const depSet = onDeps?.earlierDeps || null
  let earlier = true
  for (const other of boardIndexFor(shapesMap).arrows) {
    if (other.id === arrow.id) {
      earlier = false
      continue
    }
    const read = earlier ? routeOf : portsOf
    addPortsOn(earlier ? ports.settled : ports.planned, other, ids, read, earlier ? depSet : null)
  }
  return ports
}

/** The spots where `other` meets the boxes in `ids`: the first and last of its points. */
function addPortsOn(list, other, ids, read, depSet) {
  if (other?.type !== 'arrow' || typeof read !== 'function') return
  const atStart = ids.has(boundShapeId(other.props?.startBinding))
  const atEnd = ids.has(boundShapeId(other.props?.endBinding))
  if (!atStart && !atEnd) return
  depSet?.add(other.id)
  const points = read(other) || []
  if (points.length < 2) return
  if (atStart) list.push(points[0])
  if (atEnd) list.push(points[points.length - 1])
}

const boundShapeId = (raw) => bindingOf(raw)?.shapeId

/** Another arrow on the same page with an end near `area`. */
function arrowNear(other, arrow, shapesMap, area) {
  if (other?.type !== 'arrow') return false
  if (arrow.pageId && other.pageId && other.pageId !== arrow.pageId) return false
  const endNear = (binding) => {
    const shape = shapesMap[boundShapeId(binding)]
    return shape ? near(rectOf(shape), area) : false
  }
  return endNear(other.props?.startBinding) || endNear(other.props?.endBinding)
}

/** The legs of the arrows listed before this one whose ends are near it. */
function earlierArrowLegs(arrow, shapesMap, area, routeOf, onDeps) {
  const segments = []
  if (typeof routeOf !== 'function') return segments
  for (const other of boardIndexFor(shapesMap).arrows) {
    if (other.id === arrow.id) break
    if (!arrowNear(other, arrow, shapesMap, area)) continue
    onDeps?.earlierDeps?.add(other.id)
    const points = routeOf(other) || []
    for (let i = 1; i < points.length; i++) segments.push([points[i - 1], points[i]])
  }
  return segments
}

/** The same surroundings moved by (-ox, -oy): SVG export draws in its own origin. */
export function offsetSurroundings(avoid, ox, oy) {
  if (!avoid) return null
  const pt = (p) => ({ x: p.x - ox, y: p.y - oy })
  if (typeof avoid.settled === 'function' && !avoid.startOptions) {
    return { settled: () => (avoid.settled() || []).map(pt) }
  }
  const term = (t) => ({ ...t, edge: pt(t.edge), outer: pt(t.outer), stub: pt(t.stub) })
  const rect = (r) => ({ ...r, x: r.x - ox, y: r.y - oy })
  const segments = typeof avoid.segments === 'function' ? avoid.segments() : avoid.segments || []
  const { settled = [], planned = [] } = portsList(avoid.ports)
  return {
    ports: { settled: settled.map(pt), planned: planned.map(pt) },
    startOptions: avoid.startOptions.map(term),
    endOptions: avoid.endOptions.map(term),
    obstacles: avoid.obstacles.map(rect),
    ends: avoid.ends.map(rect),
    segments: segments.map(([a, b]) => [pt(a), pt(b)]),
  }
}
