/**
 * SVG construction kit: Em decides the design, this does the geometry.
 *
 * Em's sandbox mounts this file as /canvases/_lib/svgkit.mjs. A drawing is a
 * short program: points get names, shared points are computed once
 * (meet, pointAtX, mirrorX), shapes are built from them, and each named part
 * becomes one element with that id. The program is saved inside the SVG, so a
 * later "make the crossbar thinner" changes one number and re-runs it; the
 * rest cannot drift.
 *
 * One ES module whose only imports are `fs` (for stage()), the polygon
 * library behind union/subtract/intersect, and shared/curveFit.js, so it runs
 * the same in QuickJS, in Node and under test. Points are [x, y]. Angles are
 * degrees, clockwise on screen from 3 o'clock (y grows downward), the same
 * sense as SVG's rotate().
 */
import fs from 'fs'
// The sandbox mounts this library beside the kit and points this import at it (canvas-bash-script.js).
import PolyBool from 'polybooljs'
import { bezierAt, refitRing, turnDeg } from './curveFit.js'

export const PAPER = '#FDFCFB'
export const INK = '#1A1A1A'

const KAPPA = 0.5522847498307936
const rad = deg => (deg * Math.PI) / 180
const fix = value => String(Math.round(value * 1000) / 1000)
const SOURCE_MAX = 100_000 // characters a board's SVG graphic may hold (COMPUTED_SOURCE_MAX_CHARS)

// ── Points ─────────────────────────────────────────────────────────────────

export const pt = (x, y) => [x, y]
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]]
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]]
export const times = (a, k) => [a[0] * k, a[1] * k]
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
/** The point a share `t` of the way from a to b (0 = a, 1 = b, 0.5 = halfway). */
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
export const mid = (a, b) => lerp(a, b, 0.5)
/** Direction from a to b in degrees. */
export const angleOf = (a, b) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
/** The point `r` from `centre` in direction `deg`. */
export const polar = (centre, r, deg) => [centre[0] + r * Math.cos(rad(deg)), centre[1] + r * Math.sin(rad(deg))]
export function rotate(point, deg, about = [0, 0]) {
  const [cos, sin] = [Math.cos(rad(deg)), Math.sin(rad(deg))]
  const [dx, dy] = sub(point, about)
  return [about[0] + dx * cos - dy * sin, about[1] + dx * sin + dy * cos]
}
/** Flip left-to-right across the upright line at `x`. */
export const mirrorX = (point, x = 0) => [2 * x - point[0], point[1]]
/** Flip top-to-bottom across the level line at `y`. */
export const mirrorY = (point, y = 0) => [point[0], 2 * y - point[1]]
/** Flip across the line through a and b. */
export function reflect(point, a, b) {
  const base = foot(point, line(a, b))
  return [2 * base[0] - point[0], 2 * base[1] - point[1]]
}

// ── Lines and circles ──────────────────────────────────────────────────────

/**
 * The endless line through a and b. xAt(y) and yAt(x) put a point exactly on
 * it: the way to make a crossbar end sit on a stem.
 */
export function line(a, b) {
  const [dx, dy] = sub(b, a)
  return {
    a,
    b,
    length: Math.hypot(dx, dy),
    angle: angleOf(a, b),
    at: t => lerp(a, b, t),
    pointAtY: y => [a[0] + ((y - a[1]) * dx) / dy, y],
    pointAtX: x => [x, a[1] + ((x - a[0]) * dy) / dx],
  }
}

/** Where two endless lines cross, or null when they are parallel. */
export function meet(l1, l2) {
  const [d1, d2] = [sub(l1.b, l1.a), sub(l2.b, l2.a)]
  const cross = d1[0] * d2[1] - d1[1] * d2[0]
  if (Math.abs(cross) < 1e-12) return null
  const t = ((l2.a[0] - l1.a[0]) * d2[1] - (l2.a[1] - l1.a[1]) * d2[0]) / cross
  return add(l1.a, times(d1, t))
}

/** The same line moved sideways by `d` (positive = to the right of a→b on screen). */
export function parallel(l, d) {
  const n = times([-(l.b[1] - l.a[1]), l.b[0] - l.a[0]], d / l.length)
  return line(add(l.a, n), add(l.b, n))
}

/** The nearest point to `point` on the endless line. */
export function foot(point, l) {
  const d = sub(l.b, l.a)
  const t = ((point[0] - l.a[0]) * d[0] + (point[1] - l.a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])
  return add(l.a, times(d, t))
}

/** Where an endless line crosses a circle: 0, 1 or 2 points, in a→b order. */
export function meetCircle(l, centre, r) {
  const base = foot(centre, l)
  const off = dist(base, centre)
  if (off > r + 1e-9) return []
  const half = Math.sqrt(Math.max(0, r * r - off * off))
  const unit = times(sub(l.b, l.a), 1 / l.length)
  return half < 1e-9 ? [base] : [sub(base, times(unit, half)), add(base, times(unit, half))]
}

/** Where two circles cross: 0 or 2 points. */
export function circlesMeet(c1, r1, c2, r2) {
  const d = dist(c1, c2)
  if (d === 0 || d > r1 + r2 || d < Math.abs(r1 - r2)) return []
  const along = (d * d + r1 * r1 - r2 * r2) / (2 * d)
  const half = Math.sqrt(Math.max(0, r1 * r1 - along * along))
  const base = lerp(c1, c2, along / d)
  const n = times([-(c2[1] - c1[1]), c2[0] - c1[0]], half / d)
  return [add(base, n), sub(base, n)]
}

// ── Shapes ─────────────────────────────────────────────────────────────────

const mapSeg = (seg, fn) => ({ a: fn(seg.a), b: fn(seg.b), ...(seg.c1 ? { c1: fn(seg.c1), c2: fn(seg.c2) } : {}) })
const reverseSeg = seg => ({ a: seg.b, b: seg.a, ...(seg.c1 ? { c1: seg.c2, c2: seg.c1 } : {}) })

/** One or more outlines made of straight and cubic segments. Every method returns a new Shape. */
export class Shape {
  constructor(subpaths) {
    this.subpaths = subpaths.filter(sub => sub.segs.length)
  }

  map(fn, flips = false) {
    return new Shape(this.subpaths.map(sub => ({
      closed: sub.closed,
      // A flip turns the outline inside out; walking it backwards keeps its winding.
      segs: flips ? sub.segs.map(seg => reverseSeg(mapSeg(seg, fn))).reverse() : sub.segs.map(seg => mapSeg(seg, fn)),
    })))
  }

  move(dx, dy = 0) { return this.map(p => [p[0] + dx, p[1] + dy]) }
  rotate(deg, about = this.centre()) { return this.map(p => rotate(p, deg, about)) }
  scale(kx, ky = kx, about = this.centre()) { return this.map(p => [about[0] + (p[0] - about[0]) * kx, about[1] + (p[1] - about[1]) * ky], kx * ky < 0) }
  mirrorX(x = this.centre()[0]) { return this.map(p => mirrorX(p, x), true) }
  mirrorY(y = this.centre()[1]) { return this.map(p => mirrorY(p, y), true) }
  reflect(a, b) { return this.map(p => reflect(p, a, b), true) }
  /** This shape and another as one compound outline (with fillRule "evenodd", the inner one is a hole). */
  and(...others) { return new Shape([this, ...others].flatMap(shape => shape.subpaths)) }

  points() {
    return this.subpaths.flatMap(sub => [sub.segs[0].a, ...sub.segs.map(seg => seg.b)])
  }

  bounds() {
    const all = this.subpaths.flatMap(sub => sub.segs.flatMap(seg => flatten(seg)))
    const [xs, ys] = [all.map(p => p[0]), all.map(p => p[1])]
    const [x, y] = [Math.min(...xs), Math.min(...ys)]
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
  }

  centre() {
    const box = this.bounds()
    return [box.x + box.w / 2, box.y + box.h / 2]
  }

  /**
   * Points along the outline about `gap` apart (the first outline's; pass
   * `all: true` for every outline, one list each). points() gives only the
   * corners of the curves; this follows the curves themselves.
   */
  sample(gap = 4, { all = false } = {}) {
    const lists = this.subpaths.map((sub) => {
      const out = [sub.segs[0].a]
      for (const seg of sub.segs) {
        const length = seg.c1 ? dist(seg.a, seg.c1) + dist(seg.c1, seg.c2) + dist(seg.c2, seg.b) : dist(seg.a, seg.b)
        const steps = Math.max(1, Math.round(length / gap))
        for (let i = 1; i <= steps; i += 1) out.push(seg.c1 ? cubicAt(seg, i / steps) : lerp(seg.a, seg.b, i / steps))
      }
      return out
    })
    return all ? lists : lists[0] || []
  }

  /**
   * The same outlines through fewer points, none moved more than about `tol`.
   * A corner stays a corner. For a drawing too heavy for the board to hold.
   */
  calmed(tol) {
    return new Shape(this.subpaths.map(sub => calmedSub(sub, tol)))
  }

  /**
   * The path data. `digits` is how many decimals each number keeps (3 unless a
   * large drawing needs fewer). `compact` writes the same outline in fewer
   * characters: each step from the point before it, for a heavy drawing.
   */
  d(digits = 3, { compact = false } = {}) {
    if (compact) return this.subpaths.map(sub => compactPath(sub, digits)).join('')
    const k = 10 ** digits
    const xy = point => `${Math.round(point[0] * k) / k} ${Math.round(point[1] * k) / k}`
    return this.subpaths.map((sub) => {
      const steps = sub.segs.map(seg => (seg.c1 ? `C${xy(seg.c1)} ${xy(seg.c2)} ${xy(seg.b)}` : `L${xy(seg.b)}`))
      // Z draws the closing edge itself when the last step is that straight edge.
      const last = sub.segs[sub.segs.length - 1]
      if (sub.closed && !last.c1 && dist(last.b, sub.segs[0].a) < 1e-9) steps.pop()
      return `M${xy(sub.segs[0].a)} ${steps.join(' ')}${sub.closed ? ' Z' : ''}`
    }).join(' ')
  }
}

/**
 * One outline as relative path data. Every point is rounded first and each
 * step is the difference of two rounded points, so nothing drifts: it draws
 * exactly what the absolute form at the same `digits` draws.
 */
function compactPath(sub, digits) {
  const k = 10 ** digits
  const grid = point => [Math.round(point[0] * k), Math.round(point[1] * k)]
  let at = grid(sub.segs[0].a)
  const out = [`M${at[0] / k} ${at[1] / k}`]
  let letter = ''
  const segs = [...sub.segs]
  const last = segs[segs.length - 1]
  if (sub.closed && !last.c1 && dist(last.b, sub.segs[0].a) < 1e-9) segs.pop()
  for (const seg of segs) {
    const points = (seg.c1 ? [seg.c1, seg.c2, seg.b] : [seg.b]).map(grid)
    const numbers = points.flatMap(point => [(point[0] - at[0]) / k, (point[1] - at[1]) / k])
    const next = seg.c1 ? 'c' : 'l'
    // A repeated command needs no letter, and a minus sign is its own separator.
    let text = next === letter ? ' ' : next
    numbers.forEach((n, i) => { text += `${i && n >= 0 ? ' ' : ''}${n}` })
    out.push(next === letter && numbers[0] < 0 ? text.slice(1) : text)
    letter = next
    at = points[points.length - 1]
  }
  return `${out.join('')}${sub.closed ? 'Z' : ''}`
}

const CALM_CORNER = 50 // degrees of turn at which a kept point is a corner, not a bend

function calmedSub(path, tol) {
  const anchors = [path.segs[0].a, ...path.segs.map(seg => seg.b)]
  const ring = path.closed && dist(anchors[0], anchors[anchors.length - 1]) < 1e-6
  const kept = fewestPoints(anchors, tol)
  const points = ring ? kept.slice(0, -1) : kept
  if (kept.length > anchors.length * 0.8 || points.length < (path.closed ? 3 : 2)) return path
  if (path.segs.every(seg => !seg.c1)) {
    return { segs: kept.slice(1).map((b, i) => ({ a: kept[i], b })), closed: path.closed }
  }
  const n = points.length
  const turn = (i) => {
    const [before, after] = [points[(i - 1 + n) % n], points[(i + 1) % n]]
    const [u, v] = [sub(points[i], before), sub(after, points[i])]
    return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * 180 / Math.PI
  }
  const sharp = points.map((_, i) => i).filter(i => (path.closed || (i > 0 && i < n - 1)) && turn(i) > CALM_CORNER)
  return smooth(points, { closed: path.closed, sharp }).subpaths[0]
}

function cubicAt(seg, t) {
  const u = 1 - t
  return [
    u * u * u * seg.a[0] + 3 * u * u * t * seg.c1[0] + 3 * u * t * t * seg.c2[0] + t * t * t * seg.b[0],
    u * u * u * seg.a[1] + 3 * u * u * t * seg.c1[1] + 3 * u * t * t * seg.c2[1] + t * t * t * seg.b[1],
  ]
}

function flatten(seg, steps = 12) {
  if (!seg.c1) return [seg.a, seg.b]
  const out = []
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    const u = 1 - t
    out.push([
      u * u * u * seg.a[0] + 3 * u * u * t * seg.c1[0] + 3 * u * t * t * seg.c2[0] + t * t * t * seg.b[0],
      u * u * u * seg.a[1] + 3 * u * u * t * seg.c1[1] + 3 * u * t * t * seg.c2[1] + t * t * t * seg.b[1],
    ])
  }
  return out
}

const straight = (points, closed) => {
  const segs = []
  for (let i = 1; i < points.length; i += 1) segs.push({ a: points[i - 1], b: points[i] })
  if (closed && points.length > 2) segs.push({ a: points[points.length - 1], b: points[0] })
  return segs
}

/** Several shapes as one Shape, to move, mirror, fit or paint together. */
export const merge = (...shapes) => new Shape(shapes.flat().flatMap(shape => shape.subpaths))

/** A closed shape through the points, straight edges. */
export const polygon = points => new Shape([{ segs: straight(points, true), closed: true }])
/** An open run of straight lines through the points. */
export const polyline = points => new Shape([{ segs: straight(points, false), closed: false }])

/** Arc segments of a circle from `from` to `to` degrees, as cubics (each a quarter turn or less). */
function arcSegs(centre, r, from, to) {
  const count = Math.max(1, Math.ceil(Math.abs(to - from) / 90 - 1e-9))
  const step = (to - from) / count
  const handle = (4 / 3) * Math.tan(rad(step) / 4) * r
  const segs = []
  for (let i = 0; i < count; i += 1) {
    const [t0, t1] = [from + i * step, from + (i + 1) * step]
    const [a, b] = [polar(centre, r, t0), polar(centre, r, t1)]
    segs.push({ a, b, c1: polar(a, handle, t0 + 90), c2: polar(b, handle, t1 - 90) })
  }
  return segs
}

export function ellipse(centre, rx, ry = rx) {
  const [cx, cy] = centre
  const [ox, oy] = [rx * KAPPA, ry * KAPPA]
  const [e, s, w, n] = [[cx + rx, cy], [cx, cy + ry], [cx - rx, cy], [cx, cy - ry]]
  return new Shape([{ closed: true, segs: [
    { a: e, c1: [cx + rx, cy + oy], c2: [cx + ox, cy + ry], b: s },
    { a: s, c1: [cx - ox, cy + ry], c2: [cx - rx, cy + oy], b: w },
    { a: w, c1: [cx - rx, cy - oy], c2: [cx - ox, cy - ry], b: n },
    { a: n, c1: [cx + ox, cy - ry], c2: [cx + rx, cy - oy], b: e },
  ] }])
}
export const circle = (centre, r) => ellipse(centre, r, r)

/** An open arc of a circle. */
export const arc = (centre, r, from, to) => new Shape([{ segs: arcSegs(centre, r, from, to), closed: false }])

/** A pie slice: centre, out along `from`, round to `to`, back. */
export function sector(centre, r, from, to) {
  const rim = arcSegs(centre, r, from, to)
  return new Shape([{ closed: true, segs: [{ a: centre, b: rim[0].a }, ...rim, { a: rim[rim.length - 1].b, b: centre }] }])
}

/** A slice of a ring between radius r0 and r1 (a donut-chart segment). */
export function ringSlice(centre, r0, r1, from, to) {
  const [outer, inner] = [arcSegs(centre, r1, from, to), arcSegs(centre, r0, to, from)]
  return new Shape([{ closed: true, segs: [
    ...outer,
    { a: outer[outer.length - 1].b, b: inner[0].a },
    ...inner,
    { a: inner[inner.length - 1].b, b: outer[0].a },
  ] }])
}

/**
 * A donut chart: one ring slice per value, sized by its share, with `gap`
 * degrees of air between slices. Starts at 12 o'clock unless `start` says
 * otherwise. Returns the slices in order, to paint one by one.
 */
export function donut(centre, r0, r1, values, { gap = 0, start = -90 } = {}) {
  const total = values.reduce((sum, value) => sum + value, 0) || 1
  let at = start
  return values.map((value) => {
    const sweep = (value / total) * 360
    const slice = ringSlice(centre, r0, r1, at + gap / 2, at + sweep - gap / 2)
    at += sweep
    return slice
  })
}

/** A full ring: paint it with fillRule "evenodd". */
export const ring = (centre, r0, r1) => circle(centre, r1).and(circle(centre, r0).map(p => p, true))

/** A rectangle; `r` rounds its corners. */
export function rect(x, y, w, h, r = 0) {
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
  return r > 0 ? rounded(corners, Math.min(r, w / 2, h / 2)) : polygon(corners)
}

/** A polygon with every corner rounded to radius `r` (true arcs, tangent to both edges). */
export function rounded(points, r) {
  const n = points.length
  const segs = []
  const cuts = points.map((corner, i) => {
    const [before, after] = [points[(i + n - 1) % n], points[(i + 1) % n]]
    const [u, v] = [sub(before, corner), sub(after, corner)]
    const [lu, lv] = [Math.hypot(...u), Math.hypot(...v)]
    const turn = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv))))
    const back = Math.min(r / Math.tan(turn / 2), lu / 2, lv / 2)
    const radius = back * Math.tan(turn / 2)
    const handle = (4 / 3) * Math.tan((Math.PI - turn) / 4) * radius
    const [start, end] = [add(corner, times(u, back / lu)), add(corner, times(v, back / lv))]
    return { start, end, c1: add(start, times(u, -handle / lu)), c2: add(end, times(v, -handle / lv)) }
  })
  cuts.forEach((cut, i) => {
    segs.push({ a: cut.start, c1: cut.c1, c2: cut.c2, b: cut.end })
    segs.push({ a: cut.end, b: cuts[(i + 1) % n].start })
  })
  return new Shape([{ segs, closed: true }])
}

/** A straight bar of the given width from a to b, as a filled outline. `cap: "round"` rounds both ends. */
export function bar(a, b, width, { cap = 'butt' } = {}) {
  const dir = angleOf(a, b)
  const half = width / 2
  const corners = [polar(a, half, dir - 90), polar(b, half, dir - 90), polar(b, half, dir + 90), polar(a, half, dir + 90)]
  if (cap !== 'round') return polygon(corners)
  return new Shape([{ closed: true, segs: [
    { a: corners[0], b: corners[1] },
    ...arcSegs(b, half, dir - 90, dir + 90),
    { a: corners[2], b: corners[3] },
    ...arcSegs(a, half, dir + 90, dir + 270),
  ] }])
}

/**
 * A line of constant width along the points, as a filled outline with mitred
 * corners: a monoline letter or frame drawn from its centre line.
 */
export function outline(points, width, { closed = false } = {}) {
  if (!Array.isArray(points) || points.length < 2) throw new Error('outline needs two or more points: the centre line it follows')
  const half = width / 2
  const n = points.length
  const side = (sign) => points.map((p, i) => {
    const before = closed ? points[(i + n - 1) % n] : points[i - 1]
    const after = closed ? points[(i + 1) % n] : points[i + 1]
    const inLine = before && parallel(line(before, p), sign * half)
    const outLine = after && parallel(line(p, after), sign * half)
    if (!inLine) return outLine.a
    if (!outLine) return inLine.b
    return meet(inLine, outLine) || inLine.b
  })
  const [right, left] = [side(1), side(-1)]
  if (!closed) return polygon([...right, ...left.reverse()])
  return new Shape([{ segs: straight(right, true), closed: true }, { segs: straight(left.reverse(), true), closed: true }])
}

/**
 * A stroke whose width changes along its length, as a filled outline: a
 * numeral's stem, a tail, a whisker, a brush line. It flows through `points`
 * like smooth(); `widths` gives the width at the start and the end, or one
 * width per point. `cap: 'round'` rounds both ends.
 */
export function taper(points, widths, { cap = 'butt', tension = 1, steps = 10 } = {}) {
  if (!Array.isArray(points) || points.length < 2) throw new Error('taper needs two or more points: the line it follows')
  const spine = smooth(points, { tension }).subpaths[0].segs
  const samples = []
  spine.forEach((seg, i) => {
    for (let k = i === 0 ? 0 : 1; k <= steps; k += 1) samples.push({ at: bezierAt(seg, k / steps), t: (i + k / steps) / spine.length })
  })
  const widthAt = (t) => {
    const place = t * (widths.length - 1)
    const i = Math.min(widths.length - 2, Math.floor(place))
    return widths[i] + (widths[i + 1] - widths[i]) * (place - i)
  }
  const side = sign => samples.map((sample, i) => {
    const [before, after] = [samples[Math.max(0, i - 1)].at, samples[Math.min(samples.length - 1, i + 1)].at]
    const along = unit(sub(after, before))
    return add(sample.at, times([-along[1], along[0]], (sign * widthAt(sample.t)) / 2))
  })
  const [right, left] = [side(1), side(-1).reverse()]
  const [first, last] = [samples[0].at, samples[samples.length - 1].at]
  const round = (centre, from) => arcSegs(centre, dist(centre, from), angleOf(centre, from), angleOf(centre, from) - 180).flatMap(seg => [bezierAt(seg, 0.5), seg.b]).slice(0, -1)
  const ring = cap === 'round' ? [...right, ...round(last, right[right.length - 1]), ...left, ...round(first, left[left.length - 1])] : [...right, ...left]
  const tol = Math.max(0.01, Math.max(...widths) / 40)
  return new Shape([refitRing(ring, { tol, cornerDeg: 35 })])
}

/**
 * A flowing curve through the points with no corners. `closed` joins the end
 * to the start. `sharp` lists the indexes that should be real corners (an ear
 * tip, a leaf point). `tension` 1 is natural; lower is tighter.
 */
export function smooth(points, { closed = false, sharp = [], tension = 1 } = {}) {
  const n = points.length
  const corners = new Set(sharp.map(i => ((i % n) + n) % n))
  const neighbour = i => (closed ? points[((i % n) + n) % n] : points[Math.max(0, Math.min(n - 1, i))])
  // Each point's tangent runs parallel to the chord between its neighbours.
  const tangent = i => (corners.has(((i % n) + n) % n) ? [0, 0] : times(sub(neighbour(i + 1), neighbour(i - 1)), tension / 6))
  const segs = []
  for (let i = 0; i < (closed ? n : n - 1); i += 1) {
    const [a, b] = [neighbour(i), neighbour(i + 1)]
    segs.push({ a, b, c1: add(a, tangent(i)), c2: sub(b, tangent(i + 1)) })
  }
  return new Shape([{ segs, closed }])
}

// ── Combining shapes ───────────────────────────────────────────────────────

const dot = (a, b) => a[0] * b[0] + a[1] * b[1]
const unit = (v) => {
  const length = Math.hypot(v[0], v[1])
  return length ? [v[0] / length, v[1] / length] : [0, 0]
}

/**
 * A closed outline as a ring of points on its curves: more points on a longer
 * curve, so a big circle and a small one are both followed closely.
 * `longest` collects the longest chord made, which tells curve from line later.
 */
function ringOf(sub, longest) {
  const points = []
  for (const seg of sub.segs) {
    if (!seg.c1) { points.push(seg.a); continue }
    const rough = dist(seg.a, seg.c1) + dist(seg.c1, seg.c2) + dist(seg.c2, seg.b)
    const count = Math.max(3, Math.min(40, Math.ceil(Math.sqrt(rough) * 1.6)))
    longest.value = Math.max(longest.value, rough / count)
    for (let i = 0; i < count; i += 1) points.push(bezierAt(seg, i / count))
  }
  // Two identical points in a row are an edge of no length, which the polygon library refuses.
  return points.filter((p, i) => dist(p, points[(i + 1) % points.length]) > 1e-7)
}

const diagonalOf = (shapes) => {
  const boxes = shapes.map(shape => shape.bounds())
  const [x0, y0] = [Math.min(...boxes.map(b => b.x)), Math.min(...boxes.map(b => b.y))]
  const [x1, y1] = [Math.max(...boxes.map(b => b.x + b.w)), Math.max(...boxes.map(b => b.y + b.h))]
  return Math.hypot(x1 - x0, y1 - y0)
}

const cornersOf = sub => [sub.segs[0].a, ...sub.segs.map(seg => seg.b)]

/**
 * Outlines wound so a hole runs against the outline around it. Then the shape
 * fills the same under SVG's default rule and under "evenodd", and nobody has
 * to remember a fill rule after a subtract.
 */
function wound(subpaths) {
  const rings = subpaths.map(cornersOf)
  return subpaths.map((sub, i) => {
    const depth = rings.filter((other, j) => j !== i && insideRing(rings[i][0], other)).length
    const wantPositive = depth % 2 === 0
    return (signedArea(rings[i]) > 0) === wantPositive ? sub : { closed: sub.closed, segs: sub.segs.map(reverseSeg).reverse() }
  })
}

const SELECT = { union: 'selectUnion', subtract: 'selectDifference', intersect: 'selectIntersect', exclude: 'selectXor' }

function combine(op, shapes) {
  const list = shapes.flat()
  if (list.length < 2 || list.some(shape => !(shape instanceof Shape))) throw new Error(`${op} needs two or more Shapes`)
  const longest = { value: 0 }
  const segmentsOf = shape => PolyBool.segments({ regions: shape.subpaths.filter(s => s.closed).map(s => ringOf(s, longest)), inverted: false })
  let segments = segmentsOf(list[0])
  for (const shape of list.slice(1)) segments = PolyBool[SELECT[op]](PolyBool.combine(segments, segmentsOf(shape)))
  const tol = Math.max(0.002, diagonalOf(list) / 2500)
  const longEdge = (longest.value || tol * 8) * 2.5
  return new Shape(wound(PolyBool.polygon(segments).regions.map(region => refitRing(region, { tol, longEdge })).filter(Boolean)))
}

/** Shapes merged into one outline. */
export const union = (...shapes) => combine('union', shapes)
/** The first shape with the others cut out of it. A hole needs `fillRule: 'evenodd'`. */
export const subtract = (...shapes) => combine('subtract', shapes)
/** Only where all the shapes overlap. */
export const intersect = (...shapes) => combine('intersect', shapes)
/** Where exactly one of two shapes is: the overlap is knocked out. */
export const exclude = (...shapes) => combine('exclude', shapes)

/** The arc of a circle from one point on it to another, the short way round. */
function arcBetween(centre, from, to) {
  const r = dist(centre, from)
  const start = angleOf(centre, from)
  let sweep = angleOf(centre, to) - start
  if (sweep > 180) sweep -= 360
  if (sweep < -180) sweep += 360
  const segs = arcSegs(centre, r, start, start + sweep)
  segs[0].a = from
  segs[segs.length - 1].b = to
  return segs
}

/** The neck between two circles: bounded by two arcs of radius `neck`, each tangent to both. */
function bridge([c1, r1], [c2, r2], neck) {
  const fillets = circlesMeet(c1, r1 + neck, c2, r2 + neck)
  if (fillets.length < 2) return null
  // Both fillet arcs must stay on their own side of the centre line, or the neck pinches shut.
  if (dist(fillets[0], foot(fillets[0], line(c1, c2))) <= neck) return null
  const touch = (centre, r, fillet) => lerp(centre, fillet, r / (r + neck))
  const [a, b] = fillets
  const [a1, a2, b1, b2] = [touch(c1, r1, a), touch(c2, r2, a), touch(c1, r1, b), touch(c2, r2, b)]
  return new Shape([{ closed: true, segs: [...arcBetween(a, a1, a2), { a: a2, b: b2 }, ...arcBetween(b, b2, b1), { a: b1, b: a1 }] }])
}

/**
 * Circles melted into one flowing outline (a metaball mark). Each circle is
 * [x, y, r]. Neighbours are joined by a neck whose sides are arcs of radius
 * `neck`, tangent to both circles, so the outline has no corners. `links`
 * names which pairs join (by index); left out, every pair close enough does.
 */
export function blob(circles, { neck, links = null } = {}) {
  const discs = circles.map(([x, y, r]) => [[x, y], r])
  const radius = neck ?? Math.min(...discs.map(disc => disc[1])) * 0.6
  const pairs = links ?? discs.flatMap((_, i) => discs.slice(i + 1).map((__, k) => [i, i + 1 + k]))
  const necks = []
  for (const [i, j] of pairs) {
    const made = bridge(discs[i], discs[j], radius)
    if (made) necks.push(made)
    else if (links) throw new Error(`blob: circles ${i} and ${j} are too far apart for a neck of radius ${radius}: move them closer or raise neck`)
  }
  const parts = [...discs.map(([centre, r]) => circle(centre, r)), ...necks]
  return parts.length > 1 ? union(...parts) : parts[0]
}

/**
 * A blob on a square grid: `cells` are [column, row] pairs, each a circle of
 * radius `r` at `origin` + cell × `pitch`, and every pair of cells that are
 * next to each other (not diagonal) is joined. The classic metaball mark.
 */
export function gridBlob(cells, pitch, r, { origin = [0, 0], neck } = {}) {
  const circles = cells.map(([col, row]) => [origin[0] + col * pitch, origin[1] + row * pitch, r])
  const links = []
  cells.forEach((a, i) => cells.forEach((b, j) => {
    if (j > i && Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1) links.push([i, j])
  }))
  return blob(circles, { neck: neck ?? Math.max(r * 0.6, (pitch - 2 * r) * 0.75), links })
}

// ── Growing, fitting, texture ──────────────────────────────────────────────

function signedArea(ring) {
  return ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0) / 2
}

function insideRing(point, ring) {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [a, b] = [ring[i], ring[j]]
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd
  }
  return odd
}

/**
 * "Is this point at least `reach` from the ring?" asked thousands of times:
 * the ring's edges are sorted into a grid of `reach`-sized cells once, so each
 * question looks at the few edges nearby instead of all of them.
 */
function clearanceTester(ring, reach) {
  const cell = Math.max(reach, 1e-6)
  const grid = new Map()
  const key = (cx, cy) => `${cx},${cy}`
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]
    const [x0, x1] = [Math.floor(Math.min(a[0], b[0]) / cell), Math.floor(Math.max(a[0], b[0]) / cell)]
    const [y0, y1] = [Math.floor(Math.min(a[1], b[1]) / cell), Math.floor(Math.max(a[1], b[1]) / cell)]
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cy = y0; cy <= y1; cy += 1) {
        const list = grid.get(key(cx, cy))
        if (list) list.push(i)
        else grid.set(key(cx, cy), [i])
      }
    }
  })
  const toEdge = (point, i) => {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
    const d = sub(b, a)
    const t = Math.max(0, Math.min(1, dot(sub(point, a), d) / (dot(d, d) || 1)))
    return dist(point, add(a, times(d, t)))
  }
  return (point, least) => {
    const [cx, cy] = [Math.floor(point[0] / cell), Math.floor(point[1] / cell)]
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const i of grid.get(key(cx + dx, cy + dy)) || []) if (toEdge(point, i) < least) return false
      }
    }
    return true
  }
}

/** One ring moved `d` along its outward normals; corners that open up get an arc. */
function offsetRing(ring, d, outwardSign) {
  const n = ring.length
  const out = []
  for (let i = 0; i < n; i += 1) {
    const [before, here, after] = [ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]]
    const normal = v => times(unit([v[1], -v[0]]), outwardSign)
    const [n1, n2] = [normal(sub(here, before)), normal(sub(after, here))]
    const [a1, a2] = [Math.atan2(n1[1], n1[0]), Math.atan2(n2[1], n2[0])]
    let sweep = a2 - a1
    if (sweep > Math.PI) sweep -= 2 * Math.PI
    if (sweep < -Math.PI) sweep += 2 * Math.PI
    // A corner that closes on the offset side keeps a corner: the point where the two moved edges meet.
    const [e1, e2] = [sub(here, before), sub(after, here)]
    if ((e1[0] * e2[1] - e1[1] * e2[0]) * outwardSign < 0 && Math.abs(sweep) < 3) {
      const reach = d / Math.cos(sweep / 2)
      out.push([here[0] + Math.cos(a1 + sweep / 2) * reach, here[1] + Math.sin(a1 + sweep / 2) * reach])
      continue
    }
    // A gentle bend moves as one point along its bisector; a corner that opens fans out into an arc.
    const steps = Math.abs(sweep) < 0.2 ? 0 : Math.ceil(Math.abs(sweep) / 0.2)
    for (let k = 0; k <= steps; k += 1) {
      const angle = a1 + sweep * (steps ? k / steps : 0.5)
      out.push([here[0] + Math.cos(angle) * d, here[1] + Math.sin(angle) * d])
    }
  }
  // Keep only the points that really are `d` from the outline: this trims the loops a tight bend makes.
  const isClear = clearanceTester(ring, Math.abs(d))
  return out.filter(p => isClear(p, Math.abs(d) * 0.98 - 1e-6))
}

/**
 * Did shrinking this ring by `d` pinch it off? Shrinking takes about
 * perimeter × d off the area. When that is nearly all of it, or the ring that
 * came back holds far less than what should be left, the shape was thinner
 * than 2 × d somewhere and what remains is not the shape any more.
 */
function pinchedOff(ring, moved, d) {
  const area = Math.abs(signedArea(ring))
  const perimeter = ring.reduce((sum, p, i) => sum + dist(p, ring[(i + 1) % ring.length]), 0)
  const expected = area - perimeter * d
  if (expected <= area * 0.05 || moved.length < 3) return true
  return Math.abs(signedArea(moved)) < expected * 0.5
}

/**
 * The shape grown by `d` all round (negative shrinks it), following its
 * contour: a gap or a rim of constant width. `subtract(a, offset(b, 5))` cuts
 * a 5-wide clearance around b out of a.
 */
export function offset(shape, d) {
  if (!d) return shape
  const longest = { value: 0 }
  // A repeated point has no direction, so its normal would point nowhere: drop repeats first.
  const rings = shape.subpaths.filter(s => s.closed).map(s => ringOf(s, longest)).map(ring => ring.filter((p, i) => dist(p, ring[(i + 1) % ring.length]) > 1e-6))
  const tol = Math.max(0.002, diagonalOf([shape]) / 2500)
  const subpaths = rings.map((ring, i) => {
    // A ring inside an odd number of the others is a hole: growing the shape shrinks it.
    const depth = rings.filter((other, j) => j !== i && insideRing(ring[0], other)).length
    const outward = signedArea(ring) > 0 ? 1 : -1
    const sign = outward * (d > 0 ? 1 : -1) * (depth % 2 ? -1 : 1)
    const moved = offsetRing(ring, Math.abs(d), sign)
    // A ring that grows is safe. One that shrinks can pinch off where the shape is thinner than 2 × d:
    // then most of its points are gone, and what is left is not the shape any more.
    const shrinking = (d < 0) === (depth % 2 === 0)
    if (shrinking && pinchedOff(ring, moved, Math.abs(d))) {
      const isHole = depth % 2 === 1
      if (isHole) return null // a counter closed up by growing the shape: that is right
      throw new Error(`offset: shrinking by ${Math.abs(d)} breaks this shape apart: part of it is thinner than ${Math.abs(d) * 2}. Use a smaller amount, or build the lighter shape from its own values.`)
    }
    return moved.length >= 3 ? refitRing(moved, { tol, longEdge: Math.max(longest.value, tol * 8) * 2.5 }) : null
  })
  const depths = rings.map((ring, i) => rings.filter((other, j) => j !== i && insideRing(ring[0], other)).length)
  const outers = subpaths.filter((sub, i) => sub && depths[i] % 2 === 0)
  // Separate pieces grown until they touch are one piece now: without this their overlap would read as a hole.
  if (d > 0 && outers.length > 1 && grownTogether(outers)) {
    const holes = subpaths.filter((sub, i) => sub && depths[i] % 2 === 1)
    const joined = union(...outers.map(sub => new Shape([sub])))
    return holes.length ? subtract(joined, ...holes.map(sub => new Shape([sub]))) : joined
  }
  return new Shape(wound(subpaths.filter(Boolean)))
}

function grownTogether(subs) {
  const boxes = subs.map(sub => new Shape([sub]).bounds())
  return boxes.some((a, i) => boxes.some((b, j) => j > i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h))
}

/**
 * The shape scaled and moved to fill a box { x, y, w, h } exactly. `keep`
 * 'ratio' keeps its proportions and centres it in the box instead of
 * stretching it. The way to put a letter or an icon where it was measured.
 */
export function fit(shape, box, { keep = 'stretch' } = {}) {
  const from = shape.bounds()
  let [kx, ky] = [box.w / from.w, box.h / from.h]
  if (keep === 'ratio') kx = ky = Math.min(kx, ky)
  const [dx, dy] = [box.x + (box.w - from.w * kx) / 2, box.y + (box.h - from.h * ky) / 2]
  return shape.map(p => [dx + (p[0] - from.x) * kx, dy + (p[1] - from.y) * ky])
}

/**
 * Parallel lines clipped to a shape: hatching, a beard, woodcut shading.
 * `gap` between lines, `angle` in degrees, `inset` keeps them off the edge.
 * Paint the result with a stroke.
 */
export function hatch(shape, { gap = 6, angle = 45, inset = 0 } = {}) {
  const inner = inset ? offset(shape, -inset) : shape
  const rings = inner.subpaths.filter(s => s.closed).map(s => ringOf(s, { value: 0 }))
  if (!rings.length) return new Shape([])
  const centre = inner.centre()
  const turn = p => rotate(p, -angle, centre)
  const level = rings.map(ring => ring.map(turn))
  const ys = level.flat().map(p => p[1])
  const segs = []
  for (let y = Math.min(...ys) + gap / 2; y < Math.max(...ys); y += gap) {
    const xs = []
    for (const ring of level) {
      for (let i = 0; i < ring.length; i += 1) {
        const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
        if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
      }
    }
    xs.sort((p, q) => p - q)
    for (let i = 0; i + 1 < xs.length; i += 2) segs.push([rotate([xs[i], y], angle, centre), rotate([xs[i + 1], y], angle, centre)])
  }
  return new Shape(segs.map(([a, b]) => ({ closed: false, segs: [{ a, b }] })))
}

const polylinesOf = shape => shape.sample(2, { all: true })

/** Where two shapes' outlines cross: every crossing point, curves included. The way to end one line exactly on another. */
export function crossings(a, b) {
  const out = []
  for (const pa of polylinesOf(a)) {
    for (const pb of polylinesOf(b)) {
      for (let i = 1; i < pa.length; i += 1) {
        for (let j = 1; j < pb.length; j += 1) {
          const [p, q, r, t] = [pa[i - 1], pa[i], pb[j - 1], pb[j]]
          const [d1, d2] = [sub(q, p), sub(t, r)]
          const cross = d1[0] * d2[1] - d1[1] * d2[0]
          if (Math.abs(cross) < 1e-12) continue
          const u = ((r[0] - p[0]) * d2[1] - (r[1] - p[1]) * d2[0]) / cross
          const v = ((r[0] - p[0]) * d1[1] - (r[1] - p[1]) * d1[0]) / cross
          if (u >= 0 && u < 1 && v >= 0 && v < 1) out.push(add(p, times(d1, u)))
        }
      }
    }
  }
  return out
}

/** The point on a shape's outline nearest to `point`: snap a loose end onto a line. */
export function nearest(shape, point) {
  let [best, gap] = [null, Infinity]
  for (const points of polylinesOf(shape)) {
    for (let i = 1; i < points.length; i += 1) {
      const [a, d] = [points[i - 1], sub(points[i], points[i - 1])]
      const t = Math.max(0, Math.min(1, dot(sub(point, a), d) / (dot(d, d) || 1)))
      const on = add(a, times(d, t))
      if (dist(on, point) < gap) [best, gap] = [on, dist(on, point)]
    }
  }
  return best
}

/**
 * The circle that best fits some points: { centre, r, miss } (miss = the
 * worst distance of a point from it). An eye ring or an arc traced as a wobbly
 * stroke becomes a true circle: fitCircle(stroke.shape.sample()).
 */
export function fitCircle(points) {
  const n = points.length
  const [mx, my] = [points.reduce((sum, p) => sum + p[0], 0) / n, points.reduce((sum, p) => sum + p[1], 0) / n]
  let [suu, suv, svv, suuu, svvv, suvv, svuu] = [0, 0, 0, 0, 0, 0, 0]
  for (const p of points) {
    const [u, v] = [p[0] - mx, p[1] - my]
    suu += u * u; suv += u * v; svv += v * v
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9) throw new Error('fitCircle: the points lie on a straight line')
  const [bu, bv] = [(suuu + suvv) / 2, (svvv + svuu) / 2]
  const [cu, cv] = [(bu * svv - bv * suv) / det, (bv * suu - bu * suv) / det]
  const centre = [mx + cu, my + cv]
  const r = Math.sqrt(cu * cu + cv * cv + (suu + svv) / n)
  return { centre, r, miss: Math.max(...points.map(p => Math.abs(dist(p, centre) - r))) }
}

/** `count` points evenly spaced along a list of points. */
function evenly(points, count) {
  const lengths = [0]
  for (let i = 1; i < points.length; i += 1) lengths.push(lengths[i - 1] + dist(points[i], points[i - 1]))
  const total = lengths[lengths.length - 1]
  const out = []
  let at = 1
  for (let k = 0; k < count; k += 1) {
    const want = (total * k) / (count - 1)
    while (at < points.length - 1 && lengths[at] < want) at += 1
    const span = lengths[at] - lengths[at - 1] || 1
    out.push(lerp(points[at - 1], points[at], (want - lengths[at - 1]) / span))
  }
  return out
}

/**
 * A hand-drawn pair made exactly symmetrical: `left` and `right` are two
 * open strokes that mirror each other about the upright line at `x`. The
 * right one is flipped onto the left, the two are averaged point by point,
 * and the answer is that one clean stroke with its mirror image:
 * `{ left, right }`, each a smooth Shape.
 */
export function averageTwins(left, right, x) {
  const count = Math.max(8, Math.round(Math.max(left.sample(4).length, right.sample(4).length)))
  const a = evenly(left.sample(2), count)
  let b = evenly(right.sample(2).map(p => mirrorX(p, x)), count)
  // The two may have been drawn in opposite directions.
  if (dist(a[0], b[0]) + dist(a[count - 1], b[count - 1]) > dist(a[0], b[count - 1]) + dist(a[count - 1], b[0])) b = b.reverse()
  const mean = a.map((p, i) => mid(p, b[i]))
  const thinned = evenly(mean, Math.max(4, Math.round(count / 4)))
  const clean = smooth(thinned)
  return { left: clean, right: clean.mirrorX(x) }
}

/**
 * A dot texture clipped to a shape: halftone, stipple, a printed screen.
 * `gap` between dot centres, `r` the dot radius, `stagger` offsets every
 * other row by half a gap (the usual halftone), `angle` turns the grid, and
 * `inset` keeps dots off the edge. Only dots whose centre is inside are kept,
 * so the texture stops cleanly at the outline. Paint the result with a fill.
 */
export function dots(shape, { gap = 8, r = 2, stagger = true, angle = 0, inset = 0 } = {}) {
  const rings = shape.subpaths.filter(sub => sub.closed).map(sub => ringOf(sub, { value: 0 }))
  if (!rings.length) return new Shape([])
  const centre = shape.centre()
  const level = rings.map(ring => ring.map(p => rotate(p, -angle, centre)))
  const all = level.flat()
  const [x0, x1] = [Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0]))]
  const [y0, y1] = [Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[1]))]
  const isInside = p => level.reduce((odd, ring) => (insideRing(p, ring) ? !odd : odd), false)
  const clear = inset > 0 ? level.map(ring => clearanceTester(ring, inset)) : []
  const placed = []
  let row = 0
  for (let y = y0 + gap / 2; y < y1; y += gap, row += 1) {
    for (let x = x0 + (stagger && row % 2 ? gap : gap / 2); x < x1; x += gap) {
      const p = [x, y]
      if (isInside(p) && clear.every(test => test(p, inset))) placed.push(circle(rotate(p, angle, centre), r))
    }
  }
  return new Shape(placed.flatMap(dot => dot.subpaths))
}

/**
 * One half of an outline made whole: the points from the top of the axis down
 * one side to the bottom, mirrored across the upright line at `x` and joined,
 * as a closed flowing curve. `sharp` lists corner indexes in the half; their
 * mirror twins are added for you. A face, a vase, a moth body.
 */
export function symmetric(halfPoints, x, { sharp = [], tension = 1 } = {}) {
  // A first or last point within a unit of the axis was meant to be on it; off by a hair it leaves a nub at the join.
  const half = halfPoints.map((p, i) => ((i === 0 || i === halfPoints.length - 1) && Math.abs(p[0] - x) <= 1 ? [x, p[1]] : p))
  const onAxis = p => Math.abs(p[0] - x) < 1e-9
  const twin = [...half].reverse().filter(p => !onAxis(p)).map(p => mirrorX(p, x))
  const points = [...half, ...twin]
  const n = points.length
  const twinIndex = i => (onAxis(half[i]) ? null : n - 1 - (i - half.filter((p, k) => k < i && onAxis(p)).length))
  const corners = sharp.flatMap(i => [i, twinIndex(i)]).filter(i => i != null)
  return smooth(points, { closed: true, sharp: corners, tension })
}

// ── Path data and letterforms ──────────────────────────────────────────────

const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
const quadratic = (a, q, b) => ({ a, b, c1: lerp(a, q, 2 / 3), c2: lerp(b, q, 2 / 3) })
const mirrored = (handle, pen) => (handle ? [2 * pen[0] - handle[0], 2 * pen[1] - handle[1]] : pen)

/** An elliptical arc step of path data as cubic segments (the W3C endpoint recipe). */
function ellipticalArc(p0, rx0, ry0, tilt, large, sweep, p1) {
  if (!rx0 || !ry0 || dist(p0, p1) === 0) return rx0 && ry0 ? [] : [{ a: p0, b: p1 }]
  const [cos, sin] = [Math.cos(rad(tilt)), Math.sin(rad(tilt))]
  const [dx, dy] = [(p0[0] - p1[0]) / 2, (p0[1] - p1[1]) / 2]
  const [x1, y1] = [cos * dx + sin * dy, -sin * dx + cos * dy]
  let [rx, ry] = [Math.abs(rx0), Math.abs(ry0)]
  const grow = Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry))
  if (grow > 1) { rx *= grow; ry *= grow }
  const over = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const k = (Boolean(large) === Boolean(sweep) ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - over) / over))
  const [cxp, cyp] = [(k * rx * y1) / ry, (-k * ry * x1) / rx]
  const centre = [cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2, sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2]
  const angle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const start = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx)
  let turn = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
  if (!sweep && turn > 0) turn -= 2 * Math.PI
  if (sweep && turn < 0) turn += 2 * Math.PI
  const count = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9))
  const step = turn / count
  const handle = (4 / 3) * Math.tan(step / 4)
  const on = t => [centre[0] + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, centre[1] + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos]
  const slope = t => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos]
  return Array.from({ length: count }, (_, i) => {
    const [t0, t1] = [start + i * step, start + (i + 1) * step]
    const [a, b] = [i === 0 ? p0 : on(t0), i === count - 1 ? p1 : on(t1)]
    return { a, b, c1: add(a, times(slope(t0), handle)), c2: sub(b, times(slope(t1), handle)) }
  })
}

const PEN_STEPS = {
  L: (pen, v) => [{ a: pen.at, b: [v[0], v[1]] }],
  H: (pen, v) => [{ a: pen.at, b: [v[0], pen.at[1]] }],
  V: (pen, v) => [{ a: pen.at, b: [pen.at[0], v[0]] }],
  C: (pen, v) => { pen.cubic = [v[2], v[3]]; return [{ a: pen.at, c1: [v[0], v[1]], c2: [v[2], v[3]], b: [v[4], v[5]] }] },
  S: (pen, v) => { const c1 = mirrored(pen.lastCubic, pen.at); pen.cubic = [v[0], v[1]]; return [{ a: pen.at, c1, c2: [v[0], v[1]], b: [v[2], v[3]] }] },
  Q: (pen, v) => { pen.quad = [v[0], v[1]]; return [quadratic(pen.at, pen.quad, [v[2], v[3]])] },
  T: (pen, v) => { pen.quad = mirrored(pen.lastQuad, pen.at); return [quadratic(pen.at, pen.quad, [v[0], v[1]])] },
  A: (pen, v) => ellipticalArc(pen.at, v[0], v[1], v[2], v[3], v[4], [v[5], v[6]]),
}

function absoluteArgs(cmd, args, at) {
  const upper = cmd.toUpperCase()
  if (cmd === upper) return args
  if (upper === 'H') return [args[0] + at[0]]
  if (upper === 'V') return [args[0] + at[1]]
  if (upper === 'A') return [...args.slice(0, 5), args[5] + at[0], args[6] + at[1]]
  return args.map((value, i) => value + at[i % 2])
}

function pathSteps(d) {
  const tokens = String(d || '').match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || []
  const steps = []
  let cmd = null
  let i = 0
  while (i < tokens.length) {
    if (/[A-Za-z]/.test(tokens[i])) cmd = tokens[i++]
    if (!cmd) { i += 1; continue }
    const count = ARGS[cmd.toUpperCase()]
    const args = tokens.slice(i, i + count).map(Number)
    if (args.length < count || args.some(Number.isNaN)) break
    steps.push({ cmd, args })
    i += count
    if (count === 0) cmd = null
    else if (cmd === 'M') cmd = 'L'
    else if (cmd === 'm') cmd = 'l'
  }
  return steps
}

/** A Shape from SVG path data (an icon's `d`, a glyph): every command, absolute or relative. */
export function fromPath(d) {
  const subpaths = []
  const pen = { at: [0, 0], start: [0, 0], lastCubic: null, lastQuad: null }
  let open = null
  const begin = () => { open = { segs: [], closed: false }; subpaths.push(open); pen.start = pen.at }
  for (const { cmd, args } of pathSteps(d)) {
    const upper = cmd.toUpperCase()
    if (upper === 'Z') {
      if (open) open.closed = true
      pen.at = pen.start
      open = null
      continue
    }
    const v = absoluteArgs(cmd, args, pen.at)
    if (upper === 'M') { pen.at = [v[0], v[1]]; begin(); continue }
    if (!open) begin()
    pen.cubic = null
    pen.quad = null
    const segs = PEN_STEPS[upper](pen, v)
    open.segs.push(...segs)
    if (segs.length) pen.at = segs[segs.length - 1].b
    pen.lastCubic = pen.cubic
    pen.lastQuad = pen.quad
  }
  return new Shape(subpaths)
}

/**
 * A picture's trace as shapes: /canvases/_images/<image id>.trace.json.
 *
 *   const pic = traced('/canvases/_images/shape_abc.trace.json')
 *   pic.width, pic.height, pic.background
 *   pic.regions            // largest first: { name, colour, area, box: { x, y, w, h }, shape }
 *   pic.ofColour('#1A1A1A')  // those regions' shapes
 *   pic.at(x, y)           // the smallest region whose box holds that point
 *   pic.inBox({ x, y, w, h })  // the regions wholly inside a box
 *
 * Shapes are in the picture's pixels: make the drawing that size, or fit()
 * them. Use a traced shape where no construction describes the thing (ink
 * line work, a hand-cut silhouette); where a region is really a circle, a
 * letter or a mirror image, build that instead and use the trace to check.
 */
export function traced(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data.error) throw new Error(`traced: ${data.error}`)
  const regions = data.regions.map(region => ({ ...region, shape: fromPath(region.d) }))
  const holds = (box, x, y) => x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h
  return {
    width: data.width,
    height: data.height,
    background: data.background,
    regions,
    ofColour: colour => regions.filter(region => region.colour.toLowerCase() === String(colour).toLowerCase()).map(region => region.shape),
    at: (x, y) => regions.filter(region => holds(region.box, x, y)).sort((a, b) => a.area - b.area)[0] || null,
    /** The regions that lie wholly inside a box { x, y, w, h }: the marks of one face, one cat. */
    inBox: box => regions.filter(({ box: b }) => b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h),
  }
}

// ── Depth: round things seen at an angle, and lines that run back into space ──

/**
 * A circle seen at an angle: an ellipse. `tilt` is how far the disc is turned
 * away from facing the camera, in degrees (0 a full circle, 90 edge-on).
 * `lean` is the direction, in the picture, that the disc's axis points (the
 * way a knob sticks out): the ellipse is narrow along it. One tilt and one
 * lean for every round part of the same object, or they will not sit on it.
 */
export function disc(centre, r, { tilt = 0, lean = 90 } = {}) {
  return ellipse(centre, r, Math.max(0.01, r * Math.cos(rad(tilt)))).rotate(lean - 90, centre)
}

/**
 * A short cylinder seen at an angle: a knob, a dial, a cup, a lens barrel.
 * `centre` is the middle of its front face; `depth` is how far it sticks out
 * in its own units; `tilt` and `lean` as in disc(). `near` enlarges the front
 * face a little, as the nearer end of a thing looks (1.03 is plenty).
 * Answers { front, back, side, body }: `side` is the band of its wall that
 * shows, `body` the whole silhouette. Paint the body or the side, then the
 * front over it. What shows of the side follows from tilt alone: do not move
 * the front face by hand to change it.
 */
export function cylinder(centre, r, depth, { tilt = 30, lean = 90, near = 1 } = {}) {
  const along = polar([0, 0], depth * Math.sin(rad(tilt)), lean)
  const backCentre = sub(centre, along)
  const across = polar([0, 0], r, lean + 90)
  const front = disc(centre, r * near, { tilt, lean })
  const back = disc(backCentre, r, { tilt, lean })
  const wall = polygon([add(backCentre, across), add(centre, across), sub(centre, across), sub(backCentre, across)])
  // Face on, nothing of the wall shows: the back is hidden exactly behind the front.
  if (Math.hypot(along[0], along[1]) < 0.01) return { front, back, side: new Shape([]), body: front, axis: [0, 0] }
  const body = union(back, wall, front)
  return { front, back, side: subtract(body, front), body, axis: unit(along) }
}

/**
 * Lines that are parallel in space meet at one point in the picture: their
 * vanishing point. Give the edges of a box that run the same way, each as
 * [a, b]; get back that point, how far (in degrees) each edge is from aiming
 * at it, and the edge that is most off. `point` is null when the edges are
 * parallel in the picture too (seen square on), and then `off` is each edge's
 * angle from their common direction. Use it to check a drawn box, and
 * `line(corner, point)` to draw the next edge so it sits in the same space.
 */
export function vanishing(edges) {
  const lines = edges.map(([a, b]) => ({ a, b, dir: unit(sub(b, a)) }))
  const mean = unit(lines.reduce((sum, l) => add(sum, dot(l.dir, lines[0].dir) < 0 ? times(l.dir, -1) : l.dir), [0, 0]))
  const spreadFrom = dir => lines.map(l => (Math.asin(Math.min(1, Math.abs(l.dir[0] * dir[1] - l.dir[1] * dir[0]))) * 180) / Math.PI)
  // Least squares: the point nearest to all the lines.
  let [sxx, sxy, syy, bx, by] = [0, 0, 0, 0, 0]
  for (const l of lines) {
    const n = [-l.dir[1], l.dir[0]]
    const c = dot(n, l.a)
    sxx += n[0] * n[0]; sxy += n[0] * n[1]; syy += n[1] * n[1]; bx += n[0] * c; by += n[1] * c
  }
  const det = sxx * syy - sxy * sxy
  const parallel = Math.max(...spreadFrom(mean)) < 0.5 || Math.abs(det) < 1e-9
  const point = parallel ? null : [(bx * syy - by * sxy) / det, (by * sxx - bx * sxy) / det]
  const off = point ? lines.map(l => spreadFrom(unit(sub(point, mid(l.a, l.b))))[lines.indexOf(l)]) : spreadFrom(mean)
  const worst = off.indexOf(Math.max(...off))
  return { point, off: off.map(value => Math.round(value * 100) / 100), worst, worstOff: Math.round(off[worst] * 100) / 100 }
}

// ── Gestures: the lines a hand drew in one go, through the junctions on the way ──

/** Each stroke's two ends: where it is, and the direction it leaves in. */
function strokeEnds(strokes) {
  return strokes.flatMap((stroke, index) => {
    const points = stroke.shape.sample(2)
    if (stroke.closed || points.length < 2) return []
    const reach = Math.min(points.length - 1, 5)
    return [
      { index, start: true, at: points[0], heading: unit(sub(points[0], points[reach])) },
      { index, start: false, at: points[points.length - 1], heading: unit(sub(points[points.length - 1], points[points.length - 1 - reach])) },
    ]
  })
}

/**
 * At each junction, the two ends that run most nearly straight on into each
 * other are one line passing through; a third end stops there. Answers the
 * pairs as a map from end to end.
 */
function throughLines(ends, snap, turn, stops = []) {
  const partner = new Map()
  const candidates = []
  ends.forEach((a, i) => ends.forEach((b, j) => {
    if (j <= i || a.index === b.index || dist(a.at, b.at) > snap) return
    // A stop is a place the person or Em named where no line runs on: two things meet there.
    if (stops.some(stop => dist(stop, mid(a.at, b.at)) <= snap * 2)) return
    // Two ends continue each other when their outward headings point opposite ways.
    const bend = (Math.acos(Math.max(-1, Math.min(1, -dot(a.heading, b.heading)))) * 180) / Math.PI
    if (bend <= turn) candidates.push({ a, b, bend })
  }))
  for (const { a, b } of candidates.sort((p, q) => p.bend - q.bend)) {
    if (partner.has(a) || partner.has(b)) continue
    partner.set(a, b)
    partner.set(b, a)
  }
  return partner
}

/** Strokes linked end to end by their through-lines, each chain walked from a free end. */
function gestureChains(strokes, snap, turn, stops) {
  const ends = strokeEnds(strokes)
  const partner = throughLines(ends, snap, turn, stops)
  const endOf = (index, start) => ends.find(end => end.index === index && end.start === start)
  const used = new Set()
  const walk = (from) => {
    const chain = []
    for (let end = from; end && !used.has(end.index); end = partner.get(endOf(end.index, !end.start))) {
      used.add(end.index)
      chain.push({ stroke: strokes[end.index], reversed: !end.start })
    }
    return chain
  }
  const chains = []
  // Start from ends nothing runs into, so a chain is walked whole; then rings of strokes, then single closed strokes.
  for (const end of ends) if (!partner.has(end) && !used.has(end.index)) chains.push(walk(end))
  for (const end of ends) if (!used.has(end.index)) chains.push(walk(end))
  strokes.forEach((stroke, index) => { if (!used.has(index)) chains.push([{ stroke, reversed: false }]) })
  return chains
}

/** The middle value of a list of numbers. */
const median = (values) => { const sorted = [...values].sort((p, q) => p - q); return sorted[sorted.length >> 1] }

function gesturesOf(strokes, lineWidth, { turn = 40, snap = Math.max(3, lineWidth * 1.6), calm = 4, stops = [], corner = 55 } = {}) {
  return gestureChains(strokes, snap, turn, stops).map((chain) => {
    const points = chain.flatMap(({ stroke, reversed }) => { const run = stroke.shape.sample(2); return reversed ? run.reverse() : run })
      .filter((p, i, all) => !i || dist(p, all[i - 1]) > 0.5)
    const closed = chain.length === 1 ? Boolean(chain[0].stroke.closed) : dist(points[0], points[points.length - 1]) <= snap
    const width = median(chain.map(({ stroke }) => stroke.width))
    // One calm curve through a few of its points: the hand's sway stays, the pixel jitter and the bumps at junctions go.
    const gap = Math.max(2, Math.round((width * calm) / 2))
    const few = points.filter((p, i) => i % gap === 0 || (!closed && i === points.length - 1))
    const through = closed && few.length > 3 ? few.slice(0, dist(few[0], few[few.length - 1]) <= snap ? -1 : few.length) : few
    // Where the hand turned a real corner (a paper's corner, a shoe's heel) the curve keeps it.
    const turnAt = i => Math.abs(turnDeg(sub(through[i], through[i - 1]), sub(through[i + 1], through[i])))
    const sharp = through.map((p, i) => i).filter(i => i > 0 && i < through.length - 1 && turnAt(i) >= corner)
    const shape = through.length >= 2 ? smooth(through, { closed: closed && through.length > 2, sharp }) : polyline(points)
    return { strokes: chain.map(({ stroke }) => stroke), points, closed, width, length: chain.reduce((sum, { stroke }) => sum + stroke.length, 0), shape, box: shape.bounds() }
  }).sort((a, b) => b.length - a.length).map((gesture, i) => ({ name: `g${i + 1}`, ...gesture }))
}

// ── True lines: every line drawn as what it is ──

/** The ellipse a closed run of points follows, or null when they are not one: { centre, rx, ry, deg, off }. */
function fitEllipse(points) {
  const n = points.length
  if (n < 12) return null
  const centre = times(points.reduce(add), 1 / n)
  let [sxx, syy, sxy] = [0, 0, 0]
  for (const p of points) { const [x, y] = sub(p, centre); sxx += x * x; syy += y * y; sxy += x * y }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const [c, k] = [Math.cos(angle), Math.sin(angle)]
  const along = points.map((p) => { const [x, y] = sub(p, centre); return [x * c + y * k, -x * k + y * c] })
  // Points spread evenly round an ellipse have variance a²/2 along each axis.
  const rx = Math.sqrt((2 * along.reduce((sum, q) => sum + q[0] * q[0], 0)) / n)
  const ry = Math.sqrt((2 * along.reduce((sum, q) => sum + q[1] * q[1], 0)) / n)
  if (!(rx > 1) || !(ry > 1)) return null
  const off = Math.max(...along.map(q => Math.abs(Math.hypot(q[0] / rx, q[1] / ry) - 1))) * Math.min(rx, ry)
  return { centre, rx, ry, deg: (angle * 180) / Math.PI, off }
}

/**
 * One whole line cut where it turns a real corner, each piece drawn as what
 * it is: a straight edge as one straight line, a bend as one smooth curve
 * through a few of its points, a closed ring as a true circle or ellipse.
 * Pieces meet at one shared point.
 */
function trueLine(gesture, { tol, corner }) {
  const { points, closed, width } = gesture
  // A small mark (a screw head, an eyelash, a letter) is too short to cut up: it stays as it was drawn.
  const asDrawn = () => [{ kind: 'curve', shape: new Shape(gesture.strokes.flatMap(stroke => stroke.shape.subpaths)) }]
  if (closed) {
    const round = fitEllipse(points)
    if (round && round.off <= Math.max(tol * 1.5, Math.min(round.rx, round.ry) * 0.06)) {
      const same = Math.abs(round.rx - round.ry) <= Math.max(tol, round.rx * 0.04)
      const r = (round.rx + round.ry) / 2
      return [{ kind: 'round', shape: same ? circle(round.centre, r) : ellipse(round.centre, round.rx, round.ry).rotate(round.deg, round.centre) }]
    }
  }
  if (gesture.length < Math.max(24, width * 10)) return asDrawn()
  const run = closed ? [...points, points[0]] : points
  const few = fewestPoints(run, tol)
  // A corner is a real turn between two stretches that each go somewhere; a bend's many small turns are not.
  const far = Math.max(6, width * 3)
  const turnAt = i => Math.abs(turnDeg(sub(few[i], few[i - 1]), sub(few[i + 1], few[i])))
  const corners = few.map((p, i) => i).filter(i => i > 0 && i < few.length - 1 && turnAt(i) >= corner && dist(few[i], few[i - 1]) >= far && dist(few[i], few[i + 1]) >= far)
  const cuts = [0, ...corners, few.length - 1]
  const at = few.map(p => run.indexOf(p))
  const pieces = []
  for (let k = 0; k < cuts.length - 1; k += 1) {
    const [from, to] = [cuts[k], cuts[k + 1]]
    const stretch = run.slice(at[from], at[to] + 1)
    if (stretch.length < 2) continue
    const [a, b] = [stretch[0], stretch[stretch.length - 1]]
    const bow = Math.max(...stretch.map(p => (dist(a, b) < 1e-9 ? dist(p, a) : dist(p, foot(p, { a, b })))))
    if (to - from === 1 || bow <= Math.max(tol, dist(a, b) * 0.012)) { pieces.push({ kind: 'straight', points: [a, b] }); continue }
    // A bend: one calm curve through a few of its points, its two ends kept exactly.
    const gap = Math.max(3, Math.round(Math.max(width * 2, stretch.length / 12)))
    const through = stretch.filter((p, i) => i % gap === 0 && i < stretch.length - gap / 2)
    pieces.push({ kind: 'curve', points: [...through, b] })
  }
  return pieces
}

function trueLines(strokes, lineWidth, { tol = Math.max(1.2, lineWidth * 0.6), snap = Math.max(3, lineWidth * 1.6), corner = 38, stops = [] } = {}) {
  const gestures = gesturesOf(strokes, lineWidth, { snap, stops })
  const found = gestures.map(gesture => ({ gesture, pieces: trueLine(gesture, { tol, corner }) }))
  // Ends and corners that nearly coincide are one point; near-level and near-upright edges are made so.
  const open = found.flatMap(({ pieces }) => pieces.filter(piece => piece.points))
  const ends = sharedCorners(open.map(piece => [piece.points[0], piece.points[piece.points.length - 1]]), snap)
  open.forEach((piece, i) => { piece.points = [ends[i][0], ...piece.points.slice(1, -1), ends[i][1]] })
  const straight = open.filter(piece => piece.kind === 'straight')
  squaredUp(straight.map(piece => piece.points)).forEach((points, i) => { straight[i].points = points })
  const shapeOf = piece => piece.shape || (piece.kind === 'straight' || piece.points.length < 3 ? polyline(piece.points) : smooth(piece.points))
  const list = found.map(({ gesture, pieces }) => {
    const shapes = pieces.filter(piece => piece.shape || dist(piece.points[0], piece.points[piece.points.length - 1]) > 1e-6 || piece.points.length > 2).map(shapeOf)
    const kinds = [...new Set(pieces.map(piece => piece.kind))]
    return { name: gesture.name, kind: kinds.length === 1 ? kinds[0] : 'mixed', width: gesture.width, colour: gesture.strokes[0]?.colour, length: gesture.length, closed: gesture.closed, strokes: gesture.strokes, shape: new Shape(shapes.flatMap(shape => shape.subpaths)) }
  }).filter(line => line.shape.subpaths.length)
  return Object.assign(list, { shape: new Shape(list.flatMap(line => line.shape.subpaths)) })
}

// ── Straight-line art: strokes as straight runs that share their corners ──

/** The fewest points that follow a run of points within `tol` (Douglas–Peucker). */
function fewestPoints(points, tol) {
  if (points.length < 3) return points
  const [a, b] = [points[0], points[points.length - 1]]
  const off = p => (dist(a, b) < 1e-9 ? dist(p, a) : dist(p, foot(p, { a, b })))
  let worst = 0
  for (let i = 1; i < points.length - 1; i += 1) if (off(points[i]) > off(points[worst])) worst = i
  if (!worst || off(points[worst]) <= tol) return [a, b]
  return [...fewestPoints(points.slice(0, worst + 1), tol).slice(0, -1), ...fewestPoints(points.slice(worst), tol)]
}

/** Points nearer than `snap` to each other become one shared point: the mean of the group. */
function sharedCorners(runs, snap) {
  const groups = []
  for (const p of runs.flat()) {
    const home = groups.find(g => dist(g.at, p) <= snap)
    if (!home) { groups.push({ at: p, members: [p] }); continue }
    home.members.push(p)
    home.at = times(home.members.reduce(add), 1 / home.members.length)
  }
  const where = p => groups.find(g => g.members.includes(p)).at
  return runs.map(run => run.map(where))
}

/** The nearest point on any other run's straight pieces, if within `snap`. */
function onAnotherRun(point, runs, own, snap) {
  let best = null
  runs.forEach((run, r) => {
    if (r === own) return
    for (let i = 0; i < run.length - 1; i += 1) {
      const [a, b] = [run[i], run[i + 1]]
      const f = foot(point, { a, b })
      const between = dist(a, f) + dist(f, b) <= dist(a, b) + 1e-6
      if (between && dist(f, point) <= snap && (!best || dist(f, point) < dist(best, point))) best = f
    }
  })
  return best
}

/** A loose end that stops beside another run's line is moved onto that line: a T join with no gap and no overshoot. */
function endsOnLines(runs, snap) {
  const shared = p => runs.flat().filter(q => dist(p, q) < 1e-6).length > 1
  return runs.map((run, r) => run.map((p, i) => {
    const isEnd = i === 0 || i === run.length - 1
    return isEnd && !shared(p) ? onAnotherRun(p, runs, r, snap) || p : p
  }))
}

/** A piece within `deg` of upright or level is made exactly so: its two corners take their shared x or y, everywhere they are used. */
function squaredUp(runs, deg = 1.5) {
  const key = p => `${p[0]},${p[1]}`
  const corners = new Map(runs.flat().map(p => [key(p), p]))
  let placed = new Map(corners)
  for (const axis of [0, 1]) {
    // Corners joined by near-upright (or near-level) pieces form a group that shares one x (or y): its mean.
    const head = new Map([...corners.keys()].map(k => [k, k]))
    const find = (k) => { while (head.get(k) !== k) k = head.get(k); return k }
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i += 1) {
        const lean = Math.abs(angleOf(run[i], run[i + 1])) % 180
        const off = axis ? Math.min(lean, 180 - lean) : Math.abs(lean - 90)
        if (off <= deg) head.set(find(key(run[i])), find(key(run[i + 1])))
      }
    }
    const groups = new Map()
    for (const k of corners.keys()) groups.set(find(k), [...(groups.get(find(k)) || []), k])
    const next = new Map(placed)
    for (const members of groups.values()) {
      if (members.length < 2) continue
      const shared = members.reduce((sum, k) => sum + corners.get(k)[axis], 0) / members.length
      for (const k of members) { const p = placed.get(k); next.set(k, axis ? [p[0], shared] : [shared, p[1]]) }
    }
    placed = next
  }
  return runs.map(run => run.map(p => placed.get(key(p))))
}

function straighten(strokes, lineWidth, { tol = lineWidth * 0.8, snap = lineWidth * 1.6, axis = null } = {}) {
  // Corners beside the mirror line sit on it, so the two halves share them.
  const onAxis = runs => (axis === null ? runs : runs.map(run => run.map(p => (Math.abs(p[0] - axis) <= snap / 2 ? [axis, p[1]] : p))))
  const runs = strokes.map((stroke) => {
    const points = fewestPoints(stroke.shape.sample(2), tol)
    return stroke.closed && points.length > 2 ? [...points.slice(0, -1), points[0]] : points
  })
  const joined = endsOnLines(squaredUp(onAxis(sharedCorners(runs, snap))), snap).map(run => run.filter((p, i) => !i || dist(p, run[i - 1]) > 1e-6))
  const kept = joined.map((points, i) => ({ name: strokes[i].name, points, shape: polyline(points) })).filter(run => run.points.length > 1)
  return { runs: kept, corners: [...new Map(kept.flatMap(run => run.points).map(p => [p.map(v => v.toFixed(3)).join(), p])).values()], shape: new Shape(kept.flatMap(run => run.shape.subpaths)) }
}

/**
 * A line drawing's centre lines as shapes: /canvases/_images/<image id>.lines.json.
 *
 *   const art = lines('/canvases/_images/shape_abc.lines.json')
 *   art.width, art.height, art.lineWidth     // the width the strokes were drawn at
 *   art.strokes              // longest first: { name, colour, length, width, closed, box, shape }
 *   art.inks                 // the strokes by the colour they were drawn in, most ink first: { colour, strokes }
 *   art.inBox({ x, y, w, h })  // the strokes whose middle lies in a box: a list, with .shape and .width for the chunk
 *   art.assign({ eye: box, … })  // every stroke in exactly one named part, leftovers in .rest
 *   art.symmetrical(strokes, x)  // left and right strokes averaged and mirrored about x
 *   art.fills                // colour areas under the lines: { name, colour, area, box, shape }, edges on the middle of the ink
 *   art.solids               // filled areas of ink among the lines: { name, colour, area, box, shape }, painted with a fill
 *   art.dots                 // small round blobs of ink (a stipple's dots, an eye): { at, r, box }; art.dots.shape, or art.dotted(some), to paint with a fill
 *   art.gestures(strokes)    // strokes joined into the lines a hand drew in one go, longest (the primary lines) first
 *   art.true(strokes)        // true lines: whole lines cut at their corners, each piece one straight line, one smooth curve or a true circle or ellipse, ends shared
 *   art.pen(strokes)         // the same lines to draw with a stroke, by weight: [{ width, shape }], few and light to write
 *   art.brush(strokes)       // hand-drawn lines as filled ink, thick and thin as the picture drew them
 *   art.straight(strokes)    // geometric line art: straight runs meeting at shared corners
 *   art.only(box, …), art.except(box, …)  // the same study with only, or without, what lies in those boxes
 *   art.shape                // every stroke as one Shape
 *
 * Each stroke runs down the middle of an ink line, from junction to junction.
 * Paint them with a stroke, never a fill:
 *   d.part('eye', merge(art.inBox(eyeBox).map(s => s.shape)),
 *     { stroke: INK, strokeWidth: art.lineWidth, linecap: 'round', linejoin: 'round' })
 * That is the drawing redrawn clean at one even width. Filled areas of ink
 * have no centre line: take those from traced().
 */
export function lines(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data.error) throw new Error(`lines: ${data.error}`)
  firstVersionNote(file)
  return artOf(data)
}

/** A script that only studies a picture nothing has been drawn from yet is told to draw first. */
function firstVersionNote(file) {
  const found = /^(.*\/([^/]+?)(?:\.part)?)\.lines\.json$/.exec(String(file))
  if (!found || !fs.existsSync(`${found[1]}.first.mjs`) || /\bstage\(/.test(runningProgram() || 'stage(')) return
  if (standingRedraw(`<svg data-redraws="${found[2]}">`, { anyPart: true })) return
  console.log(`Nothing of this picture is on the board yet. Put the first version there before studying more: js-exec ${found[1]}.first.mjs, then canvas_bash_apply. Seeing it beside the picture shows what to fix faster than numbers do.`)
}

/** The study with only the things whose middle is (keep) or is not (drop) in one of the boxes. */
function studyWithin(data, boxes, keep) {
  const inside = (x, y) => boxes.some(box => x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h)
  const boxed = item => inside(item.box.x + item.box.w / 2, item.box.y + item.box.h / 2) === keep
  return { ...data, strokes: data.strokes.filter(boxed), solids: (data.solids || []).filter(boxed), fills: (data.fills || []).filter(boxed), dots: (data.dots || []).filter(dot => inside(dot[0], dot[1]) === keep) }
}

function artOf(data) {
  const strokes = data.strokes.map(stroke => ({ ...stroke, shape: fromPath(stroke.d) }))
  const middle = box => [box.x + box.w / 2, box.y + box.h / 2]
  const within = (stroke, box) => {
    const [x, y] = middle(stroke.box)
    return x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h
  }
  return {
    width: data.width,
    height: data.height,
    lineWidth: data.lineWidth,
    strokes,
    // The filled areas of ink among the lines (a solid eye, a nose): paint these with a fill.
    solids: (data.solids || []).map(solid => ({ ...solid, shape: fromPath(solid.d) })),
    /**
     * Strokes (or dots) sorted into the few line weights the picture uses,
     * heaviest first: [{ width, shape }]. Draw each with a stroke of its
     * width and round caps. This is how a drawing is written by hand: a bold
     * outline, a regular line, a fine detail line. A dot is a line of no
     * length with a round cap.
     */
    /**
     * These strokes as true lines: joined into the whole lines a hand drew
     * (gestures), each cut where it turns a real corner, and every piece drawn
     * as what it is. A straight edge is one straight line, a bend one smooth
     * curve through a few points, a closed ring a true circle or ellipse.
     * Ends and corners that nearly coincide share one point; an edge within
     * a degree or two of level or upright is made so. Nothing is moved
     * further than `tol` (about half a line width). Answers the lines,
     * longest first: { name, kind: 'straight' | 'curve' | 'round' | 'mixed',
     * width, colour, closed, strokes, shape }, with `.shape` for all of them.
     * Draw them with a stroke: `art.pen(art.true(strokes))` sorts them by
     * weight. `corner` is the turn, in degrees, that counts as a corner.
     */
    true: (list = strokes, options) => trueLines(list, data.lineWidth, options),
    pen: (list = strokes) => penOf(list, data.lineWidth),
    /** The same study with only what lies in these boxes: one sketch of three, the drawing without its page. */
    only: (...boxes) => artOf(studyWithin(data, boxes.flat(), true)),
    /** The same study without what lies in these boxes: a note, a label, a line of the page's text. */
    except: (...boxes) => artOf(studyWithin(data, boxes.flat(), false)),
    // The strokes by the colour they were drawn in, most ink first: black line work, then a blue pen's notes and arrows.
    inks: inksOf(strokes),
    // Small round blobs of ink (the dots of a stipple, an eye), each { at, r, box }. `.shape` is every dot as one Shape to paint with a fill; dotted(some) the same for a few.
    dots: dotList(data.dots || []),
    dotted: list => dotsShape(list),
    // The colour areas under the line work, each reaching to the middle of the lines around it: paint these first, then the lines.
    fills: (data.fills || []).map(area => ({ ...area, shape: fromPath(area.d) })),
    shape: new Shape(strokes.flatMap(stroke => stroke.shape.subpaths)),
    // The list itself, and for convenience the same chunk as { strokes, shape, width } like a part of assign().
    inBox: (box) => {
      const found = strokes.filter(stroke => within(stroke, box))
      return Object.assign(found, { strokes: found, shape: new Shape(found.flatMap(stroke => stroke.shape.subpaths)), width: found.length ? median(found.map(stroke => stroke.width)) : data.lineWidth })
    },
    /**
     * Every stroke given to exactly one named part: `boxes` is { name: box }
     * (or a list of boxes), tried in the order written, so list small things
     * before the big thing around them. Answers { parts: { name: { strokes,
     * shape, width } }, rest: strokes in no box }. `width` is the usual
     * width of that part's strokes: draw the part with it.
     */
    assign(boxes) {
      const taken = new Set()
      const parts = {}
      for (const [name, where] of Object.entries(boxes)) {
        const list = Array.isArray(where) ? where : [where]
        const mine = strokes.filter(stroke => !taken.has(stroke.name) && list.some(box => within(stroke, box)))
        for (const stroke of mine) taken.add(stroke.name)
        parts[name] = { strokes: mine, shape: new Shape(mine.flatMap(stroke => stroke.shape.subpaths)), width: mine.length ? median(mine.map(stroke => stroke.width ?? data.lineWidth)) : data.lineWidth }
      }
      return { parts, rest: strokes.filter(stroke => !taken.has(stroke.name)) }
    },
    /**
     * These strokes as straight runs for geometric line art: each stroke cut
     * down to its fewest straight pieces, corners that nearly coincide made
     * one shared point, and loose ends moved onto the line they stop beside.
     * Answers { shape, runs: [{ name, points, shape }], corners }. `tol` is
     * how far a line may wander and still be straight; `snap` how near two
     * corners must be to be one; `axis` (an x) puts corners beside a mirror
     * line exactly on it: straighten the left half, then `.shape.and(shape.mirrorX(axis))`.
     * Paint with linejoin 'miter', linecap 'round'.
     */
    straight: (list = strokes, options) => straighten(list, data.lineWidth, options),
    /**
     * These strokes joined into the lines a hand drew in one go. The study
     * cuts every line at every junction; a hat brim or a leg that passes a
     * table edge is still one line, and must be drawn as one. Strokes that run
     * straight on into each other at a junction (within `turn` degrees) are
     * linked; a stroke that only ends there stays its own gesture. Answers
     * gestures longest first: { name, strokes, points, closed, width, length,
     * box, shape }. `shape` is one calm curve through the whole gesture
     * (`calm`: higher is smoother, lower keeps more of the wobble; a turn of
     * `corner` degrees or more stays a corner). `stops` is a list of points
     * where no line runs on: put one where two different things touch and a
     * line wrongly continued from one into the other. The
     * longest gestures are the drawing's primary lines: draw those first, on
     * their own, then end the lesser lines on them with `nearest`.
     */
    gestures: (list = strokes, options) => gesturesOf(list, data.lineWidth, options),
    /**
     * These strokes as filled ink that keeps the hand: each stroke as thick
     * and thin along its length as the picture drew it (a gill line that
     * tapers to nothing, a leaf vein, a shading tick), even strokes at their
     * own width. One Shape to paint with a fill. `scale` makes all of it
     * heavier or lighter.
     */
    brush: (list = strokes, { scale = 1, cap = 'round' } = {}) => merge(list.map((stroke) => {
      // Few points and few steps between them: a picture has hundreds of strokes and the sandbox has seconds.
      const points = stroke.shape.sample(Math.max(6, stroke.length / 8))
      const widths = (stroke.widths || [stroke.width, stroke.width]).map(w => w * scale)
      // An end that meets another line keeps the stroke's weight, so the two read as joined; an end in the open may taper away.
      const [atStart, atEnd] = stroke.joined || [false, false]
      const full = stroke.width * scale
      if (atStart) { widths[0] = Math.max(widths[0], full); if (widths.length > 2) widths[1] = Math.max(widths[1], full * 0.85) }
      if (atEnd) { widths[widths.length - 1] = Math.max(widths[widths.length - 1], full); if (widths.length > 2) widths[widths.length - 2] = Math.max(widths[widths.length - 2], full * 0.85) }
      return points.length < 2 ? null : taper(points, widths, { cap, steps: 4 })
    }).filter(Boolean)),
    /**
     * These strokes made symmetrical about the upright line at `x`: each
     * stroke left of the axis is paired with the stroke that mirrors it and
     * the pair is averaged (averageTwins); a left stroke with no twin drawn
     * alike stands for both sides. Both sides come back as one Shape; strokes
     * on the axis are kept as they are.
     */
    symmetrical(list, x) {
      const side = stroke => middle(stroke.box)[0] - x
      const [lefts, rights] = [list.filter(stroke => side(stroke) < -1), list.filter(stroke => side(stroke) > 1)]
      const free = new Set(rights)
      const out = list.filter(stroke => Math.abs(side(stroke)) <= 1).map(stroke => stroke.shape)
      const ends = shape => { const points = shape.sample(3); return [points[0], points[points.length - 1]] }
      // A true twin is about as long and, flipped over, ends where this one ends.
      const twinMiss = (left, right) => {
        if (left.closed || right.closed || Math.abs(left.length - right.length) > Math.max(left.length, right.length) * 0.3) return Infinity
        const [a0, a1] = ends(left.shape)
        const [b0, b1] = ends(right.shape).map(p => mirrorX(p, x))
        return Math.min(Math.max(dist(a0, b0), dist(a1, b1)), Math.max(dist(a0, b1), dist(a1, b0)))
      }
      for (const left of lefts) {
        let [twin, miss] = [null, Infinity]
        for (const right of free) {
          const found = twinMiss(left, right)
          if (found < miss) [twin, miss] = [right, found]
        }
        if (twin && miss <= Math.max(8, left.length * 0.12)) {
          free.delete(twin)
          const pair = averageTwins(left.shape, twin.shape, x)
          out.push(pair.left, pair.right)
        } else {
          // No twin drawn alike on the other side: the left stroke stands for both.
          out.push(left.shape, left.shape.mirrorX(x))
        }
      }
      // What is left on the right was drawn differently there: the mirrored left strokes replace it
      // where they cover it, and anything with no counterpart at all is kept.
      const reach = Math.max(6, data.lineWidth * 2)
      const covered = (right) => {
        const at = right.shape.sample(4)
        const middlePoint = mirrorX(at[at.length >> 1], x)
        return lefts.some(left => dist(nearest(left.shape, middlePoint), middlePoint) <= reach)
      }
      for (const right of free) if (!covered(right)) out.push(right.shape)
      return new Shape(out.flatMap(shape => shape.subpaths))
    },
  }
}

const WEIGHT_STEP = 1.3 // two widths within this ratio are one line weight

function penOf(list, lineWidth) {
  const width = item => (item.r ? item.r * 2 : item.width ?? lineWidth)
  const sorted = [...list].sort((a, b) => width(b) - width(a))
  const groups = []
  for (const item of sorted) {
    const last = groups[groups.length - 1]
    if (last && width(last.items[0]) <= width(item) * WEIGHT_STEP) last.items.push(item)
    else groups.push({ items: [item] })
  }
  return groups.map(({ items }) => {
    const usual = width(items[items.length >> 1])
    const subpaths = items.flatMap(item => (item.r ? [{ segs: [{ a: item.at, b: [item.at[0] + 0.01, item.at[1]] }], closed: false }] : item.shape.subpaths))
    return { width: Math.round(usual * 10) / 10, shape: new Shape(subpaths) }
  })
}

function inksOf(strokes) {
  const by = new Map()
  for (const stroke of strokes) by.set(stroke.colour || INK, [...(by.get(stroke.colour || INK) || []), stroke])
  const reach = list => list.reduce((sum, stroke) => sum + stroke.length, 0)
  return [...by].map(([colour, list]) => ({ colour, strokes: list })).sort((a, b) => reach(b.strokes) - reach(a.strokes))
}

const dotsShape = list => new Shape(list.flatMap(dot => circle(dot.at, dot.r).subpaths))
function dotList(dots) {
  const list = dots.map(([x, y, r]) => ({ at: [x, y], r, box: { x: x - r, y: y - r, w: 2 * r, h: 2 * r } }))
  let all = null
  return Object.defineProperty(list, 'shape', { get: () => (all ??= dotsShape(list)) })
}

/** The typefaces lettering() can draw. Weight is in the name. */
export const FACES = ['inter-400', 'inter-700', 'inter-900', 'poppins-500', 'poppins-700', 'space-grotesk-700', 'playfair-700', 'playfair-900', 'source-serif-400', 'source-serif-700', 'jetbrains-mono-500', 'architect-hand-400']

const FONT_DIRS = ['/canvases/_lib/fonts', import.meta.url ? decodeURIComponent(new URL('./svgKitFonts', import.meta.url).pathname) : null].filter(Boolean)
const loadedFaces = {}

function loadFace(face) {
  if (loadedFaces[face]) return loadedFaces[face]
  if (!FACES.includes(face)) throw new Error(`lettering: no face "${face}". Faces: ${FACES.join(', ')}`)
  const file = FONT_DIRS.map(dir => `${dir}/${face}.json`).find(candidate => fs.existsSync(candidate))
  if (!file) throw new Error(`lettering: the outlines for "${face}" are not installed`)
  loadedFaces[face] = JSON.parse(fs.readFileSync(file, 'utf8'))
  return loadedFaces[face]
}

/**
 * Real letterforms as shapes, from a typeface's own outlines.
 *
 *   const word = lettering('A6', { face: 'inter-900', size: 200, at: [40, 240] })
 *   d.part('wordmark', word.shape)                    // every letter, one part
 *   d.part('A', word.glyphs[0].shape)                 // or letter by letter
 *
 * `size` is the font size, `at` the left end of the baseline (`anchor`:
 * 'middle' or 'end' to centre or right-align on it), `tracking` extra space
 * between letters. The answer also carries the measures to build on: width,
 * capHeight, xHeight, ascent, descent, and each glyph's x and advance.
 * Letters are shapes like any other: mirror, subtract, intersect, measure.
 */
export function lettering(string, { face = 'inter-700', size = 100, at = [0, 0], tracking = 0, anchor = 'start' } = {}) {
  const font = loadFace(face)
  const k = size / font.unitsPerEm
  const chars = [...String(string)]
  let pen = 0
  const placed = chars.map((char, i) => {
    const glyph = font.glyphs[char]
    if (!glyph) throw new Error(`lettering: "${face}" has no glyph for "${char}"`)
    const x = pen
    pen += glyph.w * k + tracking + (font.kern[char + (chars[i + 1] ?? '')] || 0) * k
    return { char, glyph, x }
  })
  const width = placed.length ? pen - tracking : 0
  const left = at[0] - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0)
  const glyphs = placed.map(({ char, glyph, x }) => ({
    char,
    x: left + x,
    advance: glyph.w * k,
    shape: fromPath(glyph.d).map(p => [left + x + p[0] * k, at[1] + p[1] * k]),
  }))
  return {
    shape: new Shape(glyphs.flatMap(g => g.shape.subpaths)),
    glyphs,
    width,
    x: left,
    baseline: at[1],
    capHeight: font.capHeight * k,
    xHeight: font.xHeight * k,
    ascent: font.ascender * k,
    descent: -font.descender * k,
  }
}

// ── Drawing ────────────────────────────────────────────────────────────────

const ATTR = {
  fill: 'fill', stroke: 'stroke', strokeWidth: 'stroke-width', linecap: 'stroke-linecap', linejoin: 'stroke-linejoin',
  dash: 'stroke-dasharray', opacity: 'opacity', fillRule: 'fill-rule', fillOpacity: 'fill-opacity',
}
/**
 * A fill that runs from one colour to another. `stops` is colours, evenly
 * spaced, or [offset 0–1, colour] pairs.
 *   linear([x1, y1], [x2, y2], ['#F2C9A0', '#B5532A'])
 *   radial([cx, cy], r, [[0, '#FFF'], [1, '#D9C3B0']], { focus: [fx, fy] })
 * Use it as a part's `fill`. For a lit, rounded thing (a button, a sphere),
 * a radial with its focus up and to the left of centre.
 */
export const linear = (from, to, stops) => ({ gradient: 'linear', from, to, stops })
export const radial = (centre, r, stops, { focus = null } = {}) => ({ gradient: 'radial', centre, r, stops, focus })

const stopTags = stops => stops.map((stop, i) => {
  const [at, colour] = Array.isArray(stop) ? stop : [stops.length > 1 ? i / (stops.length - 1) : 0, stop]
  return `<stop offset="${fix(at)}" stop-color="${escapeXml(colour)}"/>`
}).join('')

function gradientTag(id, fill) {
  if (fill.gradient === 'linear') return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${fix(fill.from[0])}" y1="${fix(fill.from[1])}" x2="${fix(fill.to[0])}" y2="${fix(fill.to[1])}">${stopTags(fill.stops)}</linearGradient>`
  const focus = fill.focus ? ` fx="${fix(fill.focus[0])}" fy="${fix(fill.focus[1])}"` : ''
  return `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${fix(fill.centre[0])}" cy="${fix(fill.centre[1])}" r="${fix(fill.r)}"${focus}>${stopTags(fill.stops)}</radialGradient>`
}

/** A soft shadow under a part: how far it falls, how soft, how dark. */
function shadowTag(id, { dx = 0, dy = 4, blur = 6, colour = '#000000', opacity = 0.25 } = {}) {
  return `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="${fix(dx)}" dy="${fix(dy)}" stdDeviation="${fix(blur / 2)}" flood-color="${escapeXml(colour)}" flood-opacity="${fix(opacity)}"/></filter>`
}

const escapeXml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const idOf = name => String(name).trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^(?=\d)/, 'p-')

/**
 * A part's paint as attributes: a stroke alone leaves the fill empty, nothing
 * at all fills with ink. A gradient fill and a soft shadow go into `defs`,
 * named after the part, and the part points at them. Its intent rides along.
 */
function partAttrs(id, paint, defs) {
  const full = { ...(paint.stroke && paint.fill == null ? { fill: 'none' } : {}), ...(paint.fill == null && !paint.stroke ? { fill: INK } : {}), ...paint }
  if (full.fill && typeof full.fill === 'object' && full.fill.gradient) { defs.push(gradientTag(`${id}-fill`, full.fill)); full.fill = `url(#${id}-fill)` }
  if (paint.shadow) defs.push(shadowTag(`${id}-shadow`, paint.shadow === true ? {} : paint.shadow))
  const shadow = paint.shadow ? ` filter="url(#${id}-shadow)"` : ''
  const meant = typeof paint.intent === 'string' && paint.intent.trim() ? ` data-intent="${escapeXml(paint.intent.trim())}"` : ''
  return `${paintAttrs(full)}${shadow}${meant}`
}

function paintAttrs(paint) {
  const out = []
  for (const [key, attr] of Object.entries(ATTR)) if (paint[key] != null) out.push(`${attr}="${escapeXml(paint[key])}"`)
  if (paint.blend) out.push(`style="mix-blend-mode:${escapeXml(paint.blend)}"`)
  return out.join(' ')
}

// The same recipe as withProgram() in shared/svgKitProgram.js, which reads it back (a test pins them equal).
function fingerprint(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function saveProgram(markup, program) {
  const at = markup.lastIndexOf('</svg>')
  const block = `<metadata id="a6-kit" data-drawn="${fingerprint(markup)}"><![CDATA[${String(program).split(']]>').join(']]]]><![CDATA[>')}]]></metadata>`
  return `${markup.slice(0, at)}${block}\n${markup.slice(at)}`
}

const TARGET_LINE = /^globalThis\.__A6_KIT_TARGET = .*\n/
// The runtime's note above a program whose graphic the person has since edited by hand.
const HAND_EDIT_NOTE = /^\/\/ The person edited this graphic's markup by hand[\s\S]*?into the program\.\n/

/** The script being run, so stage() can save it in the drawing. */
// The intended-design comment the mount writes above a saved program: it comes from the graphic, so it is not saved back.
const INTENT_NOTE = /^\/\/ Intended design\. Keep these true[^\n]*\n(?:\/\/ {3}[^\n]*\n)*/m

// The mount's notes about earlier versions: which files hold them, and that a file is one of them.
const UNDO_NOTE = /^\/\/ (?:To undo: this graphic's earlier programs|An earlier version of this graphic's program)[^\n]*\n/m

function runningProgram() {
  try {
    const file = (globalThis.process?.argv || []).find(arg => /\.m?js$/.test(String(arg)) && !/svgkit\.mjs$/.test(arg) && fs.existsSync(arg))
    return file ? fs.readFileSync(file, 'utf8').replace(TARGET_LINE, '').replace(HAND_EDIT_NOTE, '').replace(UNDO_NOTE, '').replace(INTENT_NOTE, '') : null
  } catch {
    return null
  }
}

/**
 * A drawing of named parts, painted in the order they are added.
 *
 *   const d = drawing({ width: 480, height: 300 })
 *   d.part('stem', polygon([...]), { fill: INK })
 *   d.part('wheel', circle([500, 300], 80), { fill: PAPER, stroke: INK, strokeWidth: 3 })
 *
 * A part with a fill hides what was painted before it: in line art, give a
 * body `fill: PAPER` and add it after the things behind it.
 *
 * `redraws: '<image id>'` says the drawing rebuilds that picture on the
 * board; each edit then answers with how close it is and where it misses.
 * With `crop: { x, y, w, h }` (picture pixels) it rebuilds only that part of
 * the picture: a study of the eyes, drawn large, checked on its own.
 */
export function drawing({ width, height, background = null, title = '', redraws = null, crop = null, intent = '' } = {}) {
  const items = []
  const defs = []
  const taken = new Set()
  const claim = (name) => {
    const id = idOf(name)
    if (!id || taken.has(id)) throw new Error(`part name "${name}" is ${id ? 'used twice' : 'empty'}: every part needs its own name`)
    taken.add(id)
    return id
  }
  const api = {
    width,
    height,
    /**
     * Add a part: a Shape, or several Shapes painted alike, under one name.
     * `intent` in the paint is the part's intended design in one line ("eyes:
     * peeking up to her right; pupils high and right in each lens"): what it
     * is and what must stay true. It is saved on the part, so a later edit
     * can see it.
     */
    part(name, shape, paint = {}) {
      const id = claim(name)
      const shapes = Array.isArray(shape) ? shape : [shape]
      if (!shapes.length || shapes.some(s => !(s instanceof Shape))) throw new Error(`part "${name}" needs a Shape (polygon, circle, smooth, …) or a list of them`)
      const attrs = partAttrs(id, paint, defs)
      items.push((digits, calm, compact) => `<path id="${id}" d="${shapes.map(s => (calm ? s.calmed(calm) : s).d(digits, { compact })).join(' ')}" ${attrs}/>`)
      return api
    },
    /** Add a label. `at` is its anchor point; `anchor` is start, middle or end. */
    text(name, string, { at, size = 12, family = "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif", anchor = 'start', baseline = 'alphabetic', weight = null, style = null, fill = INK } = {}) {
      const id = claim(name)
      const extra = [weight && `font-weight="${escapeXml(weight)}"`, style && `font-style="${escapeXml(style)}"`].filter(Boolean).join(' ')
      items.push(`<text id="${id}" x="${fix(at[0])}" y="${fix(at[1])}" font-family="${escapeXml(family)}" font-size="${fix(size)}" text-anchor="${anchor}" dominant-baseline="${baseline}" fill="${escapeXml(fill)}"${extra ? ` ${extra}` : ''}>${escapeXml(string)}</text>`)
      return api
    },
    /** The finished markup. `program` (a script's text) is saved inside it for later edits. */
    toSvg({ program = null } = {}) {
      if (!(width > 0) || !(height > 0)) throw new Error('drawing({ width, height }) needs both sizes')
      const { head, lead } = svgPrologue({ width, height, redraws, crop, intent, title, background })
      const defsLine = defs.length ? [`<defs>${defs.join('')}</defs>`] : []
      // A board item holds SOURCE_MAX characters. A heavy drawing is written with fewer decimals
      // until it fits; past that in the compact form, which loses nothing; and only past that
      // do its outlines go through fewer points (CALM_STEPS).
      const written = (digits, calm = 0, compact = false) => [head, ...lead, ...defsLine, ...renderItems(items, digits, calm, compact), '</svg>'].join('\n')
      const room = SOURCE_MAX - (program ? String(program).length + 200 : 0)
      const coarsest = Math.max(width, height) >= 300 ? 0 : 1
      const px = Math.max(width, height) / 1000
      const fits = ([n, c, short]) => written(n, c, short).length <= room
      // Fewer points saves about half at most: a drawing far past that is not tried.
      const calmable = () => written(coarsest, 0, true).length <= room * CALM_REACH
      const [digits, calm = 0, compact = false] = [[3], [2], [1], [1, 0, true], [coarsest, 0, true]].find(fits)
        || (calmable() && CALM_STEPS.map(step => [coarsest, step * px, true]).find(fits))
        || [coarsest, 0, true]
      const markup = written(digits, calm, compact)
      if (markup.length > room) throw svgTooLargeError(items, digits, markup.length, room)
      api.calmedBy = calm
      return program ? saveProgram(markup, program) : markup
    },
  }
  return api
}

// How far an outline may move, in thousandths of the drawing's longer side, to fit a heavy drawing on the board.
const CALM_STEPS = [1.5, 3, 5]
const CALM_REACH = 2

function renderItems(items, digits, calm = 0, compact = false) {
  return items.map(item => (typeof item === 'function' ? item(digits, calm, compact) : item))
}

function svgPrologue({ width, height, redraws, crop, intent, title, background }) {
  const cropped = redraws && crop ? ` data-redraws-crop="${[crop.x, crop.y, crop.w, crop.h].map(fix).join(' ')}"` : ''
  const naming = redraws ? ` data-redraws="${escapeXml(redraws)}"${cropped}` : ''
  const meant = typeof intent === 'string' && intent.trim() ? ` data-intent="${escapeXml(intent.trim())}"` : ''
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${fix(width)}" height="${fix(height)}" viewBox="0 0 ${fix(width)} ${fix(height)}"${naming}${meant}>`
  const lead = [
    title && `<title>${escapeXml(title)}</title>`,
    background && `<rect id="background" width="${fix(width)}" height="${fix(height)}" fill="${escapeXml(background)}"/>`,
  ].filter(Boolean)
  return { head, lead }
}

function svgTooLargeError(items, digits, length, room) {
  const heavy = renderItems(items, digits)
    .map(text => [/id="([^"]+)"/.exec(text)?.[1] || '?', text.length])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
  return new Error(`this drawing is ${length} characters and a board item holds ${room}. Heaviest parts: ${heavy.map(([name, size]) => `${name} ${size}`).join(', ')}. Draw lines as strokes (art.pen) instead of filled outlines (art.brush), leave out what is not the drawing, or draw a smaller part.`)
}

const CHANGES_FILE = '/canvases/_work/changes.json'

/**
 * Stage drawings for canvas_bash_apply, with this script saved inside each.
 * A script run from /canvases/_computed/<id>.kit.mjs updates that graphic;
 * any other script creates new ones. `place` adds change_board fields to a
 * create (beside, into, x, y, w, h).
 */
const COMPUTED_DIR = '/canvases/_computed'
const REDRAWS_ATTRS = /<svg[^>]*?\sdata-redraws="([^"]*)"(?:\sdata-redraws-crop="([^"]*)")?/

/** What a drawing says it redraws: "<image id>|<crop>", or '' when it redraws nothing. */
function redrawKey(markup) {
  const found = REDRAWS_ATTRS.exec(String(markup).slice(0, 2000))
  return found ? `${found[1]}|${found[2] || ''}` : ''
}

/** The kit-drawn graphic already on the board that redraws the same picture (and part), if any. */
function standingRedraw(source, { anyPart = false } = {}) {
  const sameAs = markup => (anyPart ? redrawKey(markup).split('|')[0] : redrawKey(markup))
  const key = sameAs(source)
  if (!key || !fs.existsSync(COMPUTED_DIR)) return null
  for (const name of fs.readdirSync(COMPUTED_DIR)) {
    if (!name.endsWith('.kit.mjs')) continue
    const stem = `${COMPUTED_DIR}/${name.slice(0, -'.kit.mjs'.length)}`
    if (!fs.existsSync(`${stem}.svg`) || sameAs(fs.readFileSync(`${stem}.svg`, 'utf8')) !== key) continue
    const id = /^globalThis\.__A6_KIT_TARGET = (".*?");/.exec(fs.readFileSync(`${stem}.kit.mjs`, 'utf8'))
    if (id) return JSON.parse(id[1])
  }
  return null
}

/**
 * Stage drawings for canvas_bash_apply, with this script saved inside each.
 * A script run from /canvases/_computed/<id>.kit.mjs updates that graphic.
 * So does a redraw of a picture (or part) that already has a redraw on the
 * board, wherever the script is run from: a second try replaces the first,
 * unless `another: true` asks for one more beside it. Any other script
 * creates new graphics. `place` adds change_board fields to a create
 * (beside, into, x, y, w, h).
 */
export function stage(drawings, { goal = 'Draw the SVG graphic', place = {}, another = false, file = CHANGES_FILE } = {}) {
  const list = Array.isArray(drawings) ? drawings : [drawings]
  const program = runningProgram()
  const target = globalThis.__A6_KIT_TARGET
  const changes = list.map((d, i) => {
    const source = d.toSvg({ program })
    const id = target && i === 0 ? target : another ? null : standingRedraw(source)
    if (id && id !== target) console.log(`This replaces the redraw already on the board (${id}), so there is still one.`)
    if (d.calmedBy) console.log(`This drawing was too heavy for the board as traced, so its outlines go through fewer points (moved at most ${Math.round(d.calmedBy * 10) / 10}). For finer detail in a face or a hand, draw that part on its own.`)
    return id ? { op: 'update', id, source } : { op: 'create', type: 'svg', source, ...place }
  })
  fs.writeFileSync(file, JSON.stringify({ goal, changes }))
  return changes.length
}
