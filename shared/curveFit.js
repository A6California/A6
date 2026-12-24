/**
 * Points back to clean curves.
 *
 * refitRing() turns a closed ring of points (a combined outline, a traced
 * edge) into the few segments a person would have drawn: long edges stay
 * straight lines, real corners stay corners, and everything between becomes
 * smooth cubics within a tolerance (Schneider's least-squares fit, Graphics
 * Gems I). Pure, no imports: the SVG kit mounts it in Em's sandbox beside
 * itself, and the image tracer uses it in the runtime.
 *
 * Segment: { a, b } straight, or { a, c1, c2, b } cubic. Points are [x, y].
 */

const add = (a, b) => [a[0] + b[0], a[1] + b[1]]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]]
const times = (a, k) => [a[0] * k, a[1] * k]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1]
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const unit = (v) => {
  const length = Math.hypot(v[0], v[1])
  return length ? [v[0] / length, v[1] / length] : [0, 0]
}
/** The unsigned turn between two directions, in degrees. */
export const turnDeg = (u, v) => Math.abs((Math.atan2(u[0] * v[1] - u[1] * v[0], dot(u, v)) * 180) / Math.PI)

export function bezierAt(seg, t) {
  const u = 1 - t
  return [
    u * u * u * seg.a[0] + 3 * u * u * t * seg.c1[0] + 3 * u * t * t * seg.c2[0] + t * t * t * seg.b[0],
    u * u * u * seg.a[1] + 3 * u * u * t * seg.c1[1] + 3 * u * t * t * seg.c2[1] + t * t * t * seg.b[1],
  ]
}

function cubicThrough(points, t1, t2, params) {
  const [first, last] = [points[0], points[points.length - 1]]
  let [c00, c01, c11, x0, x1] = [0, 0, 0, 0, 0]
  points.forEach((p, i) => {
    const t = params[i]
    const u = 1 - t
    const [b0, b1, b2, b3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    const [a0, a1] = [times(t1, b1), times(t2, b2)]
    const rest = sub(p, add(times(first, b0 + b1), times(last, b2 + b3)))
    c00 += dot(a0, a0); c01 += dot(a0, a1); c11 += dot(a1, a1)
    x0 += dot(a0, rest); x1 += dot(a1, rest)
  })
  const det = c00 * c11 - c01 * c01
  const span = dist(first, last)
  let [left, right] = Math.abs(det) > 1e-12 ? [(x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det] : [0, 0]
  // A handle that came out backwards or absurdly long is replaced by the safe third.
  if (left < span * 1e-6 || right < span * 1e-6 || left > span * 3 || right > span * 3) left = right = span / 3
  return { a: first, c1: add(first, times(t1, left)), c2: add(last, times(t2, right)), b: last }
}

function chordParams(points) {
  const params = [0]
  for (let i = 1; i < points.length; i += 1) params.push(params[i - 1] + dist(points[i], points[i - 1]))
  const total = params[params.length - 1] || 1
  return params.map(value => value / total)
}

function worstMiss(points, seg, params) {
  let [worst, at] = [0, Math.floor(points.length / 2)]
  points.forEach((p, i) => {
    const miss = dist(bezierAt(seg, params[i]), p)
    if (miss > worst) [worst, at] = [miss, i]
  })
  return { worst, at: Math.max(1, Math.min(points.length - 2, at)) }
}

/** One Newton step that slides each point's parameter to the nearest place on the curve. */
function nearerParams(points, seg, params) {
  const d1 = [sub(seg.c1, seg.a), sub(seg.c2, seg.c1), sub(seg.b, seg.c2)].map(v => times(v, 3))
  const d2 = [sub(d1[1], d1[0]), sub(d1[2], d1[1])].map(v => times(v, 2))
  return params.map((t, i) => {
    const u = 1 - t
    const q = sub(bezierAt(seg, t), points[i])
    const q1 = add(add(times(d1[0], u * u), times(d1[1], 2 * u * t)), times(d1[2], t * t))
    const q2 = add(times(d2[0], u), times(d2[1], t))
    const below = dot(q1, q1) + dot(q, q2)
    return Math.abs(below) < 1e-12 ? t : Math.max(0, Math.min(1, t - dot(q, q1) / below))
  })
}

/**
 * Cubic segments through the points, leaving along t1 and arriving against t2, within `tol`.
 * `hop`: how many points to look each way for the direction at a split (more than 1 on a
 * pixel edge, whose neighbouring points only ever lie at 0, 45 or 90 degrees).
 */
export function fitRun(points, t1, t2, tol, hop = 1) {
  if (points.length === 2) {
    const third = dist(points[0], points[1]) / 3
    return [{ a: points[0], c1: add(points[0], times(t1, third)), c2: add(points[1], times(t2, third)), b: points[1] }]
  }
  let params = chordParams(points)
  let seg = cubicThrough(points, t1, t2, params)
  let miss = worstMiss(points, seg, params)
  for (let pass = 0; pass < 8 && miss.worst > tol && miss.worst < tol * 60; pass += 1) {
    params = nearerParams(points, seg, params)
    seg = cubicThrough(points, t1, t2, params)
    miss = worstMiss(points, seg, params)
  }
  if (miss.worst <= tol) return [seg]
  const through = unit(sub(points[Math.min(points.length - 1, miss.at + hop)], points[Math.max(0, miss.at - hop)]))
  return [
    ...fitRun(points.slice(0, miss.at + 1), t1, times(through, -1), tol, hop),
    ...fitRun(points.slice(miss.at), through, t2, tol, hop),
  ]
}

function footOnChord(p, a, b) {
  const d = sub(b, a)
  const length2 = dot(d, d)
  return length2 ? add(a, times(d, dot(sub(p, a), d) / length2)) : a
}

const isStraight = (seg, eps) => dist(seg.a, seg.b) < eps
  || (dist(seg.c1, footOnChord(seg.c1, seg.a, seg.b)) < eps && dist(seg.c2, footOnChord(seg.c2, seg.a, seg.b)) < eps)

/**
 * A closed ring of points as clean segments.
 * @param {number[][]} ring
 * @param {{ tol: number, longEdge?: number, cornerDeg?: number, reach?: number }} options
 *   tol: how far the curves may stray from the points.
 *   longEdge: an edge longer than this is a straight line of the outline, not a curve sample.
 *   cornerDeg: a turn sharper than this is a real corner.
 *   reach: measure the turn between the points this far along the ring on each
 *     side instead of the neighbours (for pixel edges, whose neighbours always turn).
 * @returns {{ closed: true, segs: object[] } | null}
 */
export function refitRing(ring, { tol, longEdge = Infinity, cornerDeg = 20, reach = 0 }) {
  const points = ring.filter((p, i) => dist(p, ring[(i + 1) % ring.length]) > 1e-9)
  const n = points.length
  if (n < 3) return null
  const at = i => points[((i % n) + n) % n]
  const edge = i => sub(at(i + 1), at(i))
  const isLong = i => Math.hypot(...edge(i)) > longEdge
  const isCorner = reach > 0 ? cornersByReach(points, reach, cornerDeg) : i => turnDeg(edge(i - 1), edge(i)) > cornerDeg
  const breaks = []
  for (let i = 0; i < n; i += 1) if (isCorner(i) || isLong(i - 1) || isLong(i)) breaks.push(i)
  const tidy = segs => segs.map(seg => (seg.c1 && isStraight(seg, tol / 4) ? { a: seg.a, b: seg.b } : seg))
  // On a pixel edge the very next point says little about direction: look a few points along.
  const hop = Math.max(1, Math.round(reach))
  if (!breaks.length) {
    const flow = unit(sub(at(hop), at(-hop)))
    return { closed: true, segs: tidy(fitRun([...points, points[0]], flow, times(flow, -1), tol, hop)) }
  }
  const segs = []
  breaks.forEach((from, k) => {
    const to = k + 1 < breaks.length ? breaks[k + 1] : breaks[0] + n
    if (to === from + 1 && isLong(from)) { segs.push({ a: at(from), b: at(to) }); return }
    const run = []
    for (let i = from; i <= to; i += 1) run.push(at(i))
    // Beside a straight edge the curve leaves along that edge, so the join has no kink.
    const leave = !isCorner(from) && isLong(from - 1) ? unit(edge(from - 1)) : unit(sub(run[Math.min(run.length - 1, hop)], run[0]))
    const arrive = !isCorner(to) && isLong(to) ? times(unit(edge(to)), -1) : unit(sub(run[Math.max(0, run.length - 1 - hop)], run[run.length - 1]))
    segs.push(...fitRun(run, leave, arrive, tol, hop))
  })
  return { closed: true, segs: tidy(segs) }
}

/**
 * Corner test for a pixel-stepped ring: the turn between the stretch `reach`
 * back and the stretch `reach` ahead, kept only where it peaks, so one corner
 * is one point and a staircase is none.
 */
function cornersByReach(points, reach, cornerDeg) {
  const n = points.length
  const at = i => points[((i % n) + n) % n]
  // Walk outward along the ring until the straight-line distance reaches `reach`.
  const stepTo = (i, dir) => {
    let j = i
    for (let guard = 0; guard < n && dist(at(j), at(i)) < reach; guard += 1) j += dir
    return at(j)
  }
  const turns = points.map((p, i) => turnDeg(sub(p, stepTo(i, -1)), sub(stepTo(i, 1), p)))
  const window = Math.max(1, Math.round(reach))
  const corners = new Set()
  for (let i = 0; i < n; i += 1) {
    if (turns[i] <= cornerDeg) continue
    let peak = true
    for (let k = 1; k <= window && peak; k += 1) {
      if (turns[(i + k) % n] > turns[i] || turns[(i - k + n) % n] >= turns[i]) peak = false
    }
    if (peak) corners.add(i)
  }
  return i => corners.has(((i % n) + n) % n)
}
