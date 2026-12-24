/**
 * SVG geometry lint: facts about one SVG graphic that the eye reads as "off"
 * and a picture of the whole graphic is too small to show.
 *
 *   passThrough   an open line runs through an outline shape and shows inside it
 *   offEdge       a corner sits a hair off another shape's straight edge
 *   nearMiss      two points of different shapes almost meet
 *   nearTouch     two separate shapes leave a sliver of a gap between their outlines
 *   nearClosed    a path stops a hair short of where it started
 *   kink          a curve join that is almost, but not, smooth (a soft corner between two curves)
 *   offAxis       a line that is almost, but not, level or upright
 *   strokeWeights two stroke widths that are almost the same
 *
 * Every finding carries the numbers that fix it, so Em repairs by number, not
 * by looking again. Distances are in the root <svg>'s units. "A hair" is
 * NEAR_RATIO of the drawing's diagonal, so a 24-unit icon and a 1200-unit plate
 * are judged alike. Pure, no DOM, no deps, deterministic.
 */
import { flattenSeg, readSvgGeometry } from './svgGeometry.js'

/** Most important first: this is the order findings are returned in. */
export const SVG_GEOMETRY_RULES = Object.freeze(['passThrough', 'pokesIn', 'offEdge', 'looseEnd', 'nearMiss', 'nearTouch', 'nearClosed', 'kink', 'offAxis', 'strokeWeights'])

const NEAR_RATIO = 0.0025 // of the diagonal: 1.4 units on a 480×300 graphic, 0.085 on a 24×24 icon
const SAME_RATIO = 0.05 // of "a hair": closer than this is the same point, so a fix typed from a finding's numbers clears it
const AXIS_MAX_DEG = 0.8
const KINK_MIN_DEG = 2 // under this a join reads as smooth (and scaled letterforms sit here)
const KINK_MAX_DEG = 7 // a line meeting a curve: past this it is a corner on purpose
const KINK_MAX_CURVES_DEG = 30 // two curves meeting: a soft corner reads as a dent, a real one is sharper
const WEIGHT_RATIO = 1.1
const MAX_POINTS = 1500 // segments; past this the graphic is texture or tracing, not construction
/** One of these rules finding this often is a deliberate rhythm (hatching, bars, a grid), not a slip. */
const RHYTHM_LIMIT = 12
const RHYTHM_RULES = new Set(['passThrough', 'offEdge', 'nearMiss', 'nearTouch', 'offAxis'])
// How lines meet and what is in front matter in a drawing of any size, a hand-drawn one included.
const MEETING_RULES = ['pokesIn', 'looseEnd']
const MAX_MEETING_POINTS = 8000
const POKE_MAX_WIDTHS = 8 // a line that runs further into a shape than this many of its widths is drawn on it, not poking in
const MAX_FINDINGS_PER_RULE = 12

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const round2 = value => Math.round(value * 100) / 100
const round3 = value => Math.round(value * 1000) / 1000
/** Small drawings (an icon) need a third decimal for a typed fix to land within "the same point". */
const at = point => `(${round3(point[0])}, ${round3(point[1])})`
const degrees = radians => (radians * 180) / Math.PI

// ── What the rules read ────────────────────────────────────────────────────

/** Segment end points of one subpath, each once. A round shape gives none: its quadrant points are not corners. */
function cornersOf(element, sub) {
  if (element.round) return []
  const points = [sub.segs[0].a, ...sub.segs.map(seg => seg.b)]
  if (sub.closed || dist(points[0], points[points.length - 1]) === 0) points.pop()
  return points
}

function boundsOf(points) {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y)
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

const apart = (a, b, pad) => a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxY + pad < b.minY || b.maxY + pad < a.minY

/** An id names the element; without one, say where it is, so nobody has to count tags. */
function refOf(element, sub) {
  if (element.name.includes('#')) return element.name
  return element.centre ? `${element.name} (centre ${at(element.centre)})` : `${element.name} (starts ${at(sub.segs[0].a)})`
}

/** Flat list of subpaths with what each rule needs worked out once. */
function prepare(geometry) {
  const parts = []
  for (const element of geometry.elements) {
    element.subpaths.forEach((sub, index) => {
      const outline = sub.segs.flatMap((seg, i) => (i === 0 ? flattenSeg(seg) : flattenSeg(seg).slice(1)))
      parts.push({
        element,
        // An id names the element; without one, say where it starts, so nobody counts tags.
        ref: refOf(element, sub),
        key: `${element.order}.${index}`,
        segs: sub.segs,
        closed: sub.closed,
        corners: cornersOf(element, sub),
        outline,
        bounds: boundsOf(outline),
        start: sub.segs[0].a,
        end: sub.segs[sub.segs.length - 1].b,
      })
    })
  }
  return parts
}

function diagonalOf(geometry, parts) {
  if (geometry.size) return Math.hypot(geometry.size.w, geometry.size.h)
  const all = boundsOf(parts.flatMap(part => part.outline))
  return Math.hypot(all.maxX - all.minX, all.maxY - all.minY)
}

// ── Rules ──────────────────────────────────────────────────────────────────

/** Even-odd test of a point against a closed outline. */
function inside(point, outline) {
  let odd = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i, i += 1) {
    const [a, b] = [outline[i], outline[j]]
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd
  }
  return odd
}

/** A filled shape painted after `order` that covers the point: what is under it does not show. */
const coveredAfter = (parts, point, order) => parts.some(part => part.closed && part.element.filled
  && part.element.order > order && inside(point, part.outline))

/** Where segment p→q properly crosses r→s, or null. Half-open, so a shared vertex counts once. */
function crossing(p, q, r, s) {
  const [dx1, dy1, dx2, dy2] = [q[0] - p[0], q[1] - p[1], s[0] - r[0], s[1] - r[1]]
  const cross = dx1 * dy2 - dy1 * dx2
  if (cross === 0) return null
  const t = ((r[0] - p[0]) * dy2 - (r[1] - p[1]) * dx2) / cross
  const u = ((r[0] - p[0]) * dy1 - (r[1] - p[1]) * dx1) / cross
  if (t < 0 || t >= 1 || u < 0 || u >= 1) return null
  return [p[0] + t * dx1, p[1] + t * dy1]
}

/** Points where an open line crosses a closed outline, away from the line's own ends. */
function crossingsOf(line, shape, near) {
  const hits = []
  const ring = shape.closed ? [...shape.outline, shape.outline[0]] : shape.outline
  for (let i = 1; i < line.outline.length; i += 1) {
    for (let j = 1; j < ring.length; j += 1) {
      const hit = crossing(line.outline[i - 1], line.outline[i], ring[j - 1], ring[j])
      // A line that ends on the outline touches it; it does not run through.
      if (hit && dist(hit, line.start) > 2 * near && dist(hit, line.end) > 2 * near) hits.push(hit)
    }
  }
  return hits
}

/**
 * An open stroked line that enters and leaves an unfilled closed shape: both
 * show, so the line reads as running through the thing (a table edge through a
 * wheel). A filled shape hides or carries the line on purpose and is left alone.
 */
function passThrough(parts, { near }) {
  const lines = parts.filter(part => !part.closed && part.element.stroked)
  const outlines = parts.filter(part => part.closed && !part.element.filled && part.element.stroked
    && Math.hypot(part.bounds.maxX - part.bounds.minX, part.bounds.maxY - part.bounds.minY) > 8 * near)
  const out = []
  for (const line of lines) {
    for (const shape of outlines) {
      if (line.element === shape.element || apart(line.bounds, shape.bounds, 0)) continue
      const hits = crossingsOf(line, shape, near)
      if (hits.length < 2) continue
      // A paper-filled shape drawn over the stretch inside hides it: that is how line art occludes.
      const middle = [(hits[0][0] + hits[1][0]) / 2, (hits[0][1] + hits[1][1]) / 2]
      if (coveredAfter(parts, middle, line.element.order)) continue
      out.push({
        rule: 'passThrough',
        at: hits[0],
        message: `${line.ref} runs through ${shape.ref} (crosses its outline at ${at(hits[0])} and ${at(hits[1])}) and shows inside it: end the line at the outline, or give ${shape.element.name} a fill and draw it after the line`,
      })
    }
  }
  return out
}

/**
 * Two parts whose strokes are wide enough to cover the gap between them: the
 * eye sees them touch, so the gap is not a slip (a whisker laid over an outline).
 */
const inkCovers = (a, b, gap) => gap <= Math.max(a.element.stroked ? a.element.strokeWidth : 0, b.element.stroked ? b.element.strokeWidth : 0) / 2

/** The nearest point to p on segment a→b, with how far along it lies (0 to 1). */
function footOn(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const length2 = dx * dx + dy * dy
  if (!length2) return null
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2
  return { t, point: [a[0] + t * dx, a[1] + t * dy] }
}

function offEdgeOf(corner, owner, edgePart, { near, same }) {
  for (const seg of edgePart.segs) {
    if (seg.c1) continue
    const foot = footOn(corner, seg.a, seg.b)
    if (!foot || foot.t <= 0 || foot.t >= 1) continue
    // Next to the edge's own end is a point-to-point miss: nearMiss names it.
    if (dist(foot.point, seg.a) <= near || dist(foot.point, seg.b) <= near) continue
    const gap = dist(corner, foot.point)
    if (gap <= same || gap > near || inkCovers(owner, edgePart, gap)) continue
    return {
      rule: 'offEdge',
      at: corner,
      message: `${owner.ref} corner ${at(corner)} is ${round2(gap)} off the edge of ${edgePart.ref} from ${at(seg.a)} to ${at(seg.b)}: move it onto that edge at ${at(foot.point)}`,
    }
  }
  return null
}

/**
 * A corner just inside a filled shape that hides it: the other shape is painted
 * later, or both are one flat colour, so the slip changes no pixel.
 */
function tuckedUnder(corner, owner, edgePart) {
  const [mine, theirs] = [owner.element, edgePart.element]
  if (!edgePart.closed || !theirs.filled || !inside(corner, edgePart.outline)) return false
  return theirs.order > mine.order || (mine.filled && !mine.stroked && !theirs.stroked && mine.fill === theirs.fill)
}

/** A corner that sits a hair off another shape's straight edge (a crossbar end that misses the stem). */
function offEdge(parts, limits) {
  const out = []
  for (const owner of parts) {
    for (const edgePart of parts) {
      if (owner === edgePart || edgePart.element.round || apart(owner.bounds, edgePart.bounds, limits.near)) continue
      for (const corner of owner.corners) {
        const found = offEdgeOf(corner, owner, edgePart, limits)
        if (found && !tuckedUnder(corner, owner, edgePart)) out.push(found)
      }
    }
  }
  return out
}

/** Every point two shapes could mean to share: corners, plus the centre of a circle or ellipse. */
function meetingPoints(parts) {
  const points = []
  const centred = new Set()
  for (const part of parts) {
    for (const corner of part.corners) points.push({ point: corner, part })
    if (part.element.centre && !centred.has(part.element)) {
      centred.add(part.element)
      points.push({ point: part.element.centre, part, centre: true })
    }
  }
  return points
}

/** Two points of different shapes that almost meet: one of them was meant to be the other. */
function nearMiss(parts, { near, same }) {
  const points = meetingPoints(parts)
  const out = []
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const [a, b] = [points[i], points[j]]
      // A centre is only meant to meet another centre; a stroke that ends near one is a coincidence.
      if (a.part === b.part || Boolean(a.centre) !== Boolean(b.centre)) continue
      const gap = dist(a.point, b.point)
      if (gap <= same || gap > near || inkCovers(a.part, b.part, gap)) continue
      const word = side => (side.centre ? 'centre' : 'point')
      const name = side => (side.centre ? side.part.element.name : side.part.ref)
      out.push({
        rule: 'nearMiss',
        at: a.point,
        message: `${name(a)} ${word(a)} ${at(a.point)} and ${name(b)} ${word(b)} ${at(b.point)} are ${round2(gap)} apart: make them one point`,
      })
    }
  }
  return out
}

function segmentGap(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
  return { gap: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), on: [a[0] + t * dx, a[1] + t * dy] }
}

/** The closest approach of one outline's points to another outline, and where. */
function closestApproach(from, to) {
  let best = { gap: Infinity }
  const ring = to.closed ? [...to.outline, to.outline[0]] : to.outline
  for (const p of from.outline) {
    for (let i = 1; i < ring.length; i += 1) {
      const found = segmentGap(p, ring[i - 1], ring[i])
      if (found.gap < best.gap) best = { gap: found.gap, at: p, on: found.on }
    }
  }
  return best
}

/** True when two points of `from`, well apart from each other, both sit within a few `gap`s of `to`: the outlines run side by side (the seam may widen, as between slices of a ring). */
function runsAlongside(from, to, gap) {
  const ring = to.closed ? [...to.outline, to.outline[0]] : to.outline
  const close = from.outline.filter((p) => {
    for (let i = 1; i < ring.length; i += 1) if (segmentGap(p, ring[i - 1], ring[i]).gap <= gap * 2.5) return true
    return false
  })
  return close.some(p => close.some(q => dist(p, q) > gap * 3))
}

const outlinesCross = (a, b) => {
  const [ra, rb] = [a.closed ? [...a.outline, a.outline[0]] : a.outline, b.closed ? [...b.outline, b.outline[0]] : b.outline]
  for (let i = 1; i < ra.length; i += 1) for (let j = 1; j < rb.length; j += 1) if (crossing(ra[i - 1], ra[i], rb[j - 1], rb[j])) return true
  return false
}

/**
 * Two filled shapes of different parts whose outlines come within a hair of
 * each other without touching or overlapping: a sliver of background shows
 * between them, which reads as a mistake (a tail a few units above a hill).
 * Corners that miss an edge are offEdge's; this is for everything else, curves
 * included. One finding per pair.
 */
function nearTouch(parts, { near, same }) {
  const solid = parts.filter(part => part.closed && part.element.filled)
  const out = []
  for (let i = 0; i < solid.length; i += 1) {
    for (let j = i + 1; j < solid.length; j += 1) {
      const [a, b] = [solid[i], solid[j]]
      if (a.element === b.element || apart(a.bounds, b.bounds, near * 2)) continue
      const [ab, ba] = [closestApproach(a, b), closestApproach(b, a)]
      const closest = ab.gap <= ba.gap ? ab : ba
      if (closest.gap <= same * 4 || closest.gap > near * 2 || inkCovers(a, b, closest.gap)) continue
      // An even gap along a stretch is a seam drawn on purpose (donut slices, bars); a sliver is at one spot.
      if (runsAlongside(a, b, closest.gap) || runsAlongside(b, a, closest.gap)) continue
      // Overlapping shapes are layered on purpose; so is one that sits inside the other.
      if (outlinesCross(a, b) || inside(a.outline[0], b.outline) || inside(b.outline[0], a.outline)) continue
      out.push({
        rule: 'nearTouch',
        at: closest.at,
        message: `${a.ref} and ${b.ref} are ${round2(closest.gap)} apart near ${at(closest.at)}: let them touch or overlap, or give them a gap that reads as one`,
      })
    }
  }
  return out
}

/** An open path whose end stops a hair short of its start. */
function nearClosed(parts, { near, same }) {
  const out = []
  for (const part of parts) {
    if (part.closed || part.segs.length < 2) continue
    const gap = dist(part.start, part.end)
    if (gap <= same || gap > near) continue
    out.push({
      rule: 'nearClosed',
      at: part.end,
      message: `${part.ref} ends at ${at(part.end)}, ${round2(gap)} short of its start: end it on the start point and close it with Z`,
    })
  }
  return out
}

const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]]
const isZero = v => v[0] === 0 && v[1] === 0
/** The direction a segment leaves in, and arrives in. A handle on its point falls back to the next one. */
const leaving = seg => [seg.c1 && sub2(seg.c1, seg.a), seg.c2 && sub2(seg.c2, seg.a), sub2(seg.b, seg.a)].find(v => v && !isZero(v))
const arriving = seg => [seg.c2 && sub2(seg.b, seg.c2), seg.c1 && sub2(seg.b, seg.c1), sub2(seg.b, seg.a)].find(v => v && !isZero(v))

function turnBetween(before, after) {
  const [u, v] = [arriving(before), leaving(after)]
  if (!u || !v) return 0
  return Math.abs(degrees(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])))
}

/** A join with a curve on at least one side that turns by a degree or a few: meant smooth, drawn with a bump. */
function kink(parts, { near }) {
  const out = []
  for (const part of parts) {
    if (part.element.round) continue
    const joins = part.segs.map((seg, i) => [seg, part.segs[i + 1]]).slice(0, -1)
    if (part.closed && dist(part.end, part.start) === 0) joins.push([part.segs[part.segs.length - 1], part.segs[0]])
    for (const [before, after] of joins) {
      if (!before.c1 && !after.c1) continue
      if (dist(before.a, before.b) < 2 * near || dist(after.a, after.b) < 2 * near) continue
      const turn = turnBetween(before, after)
      if (turn < KINK_MIN_DEG || turn > (before.c1 && after.c1 ? KINK_MAX_CURVES_DEG : KINK_MAX_DEG)) continue
      out.push({
        rule: 'kink',
        at: before.b,
        message: `${part.ref} turns ${round2(turn)}° at ${at(before.b)} where the curve should run smooth: put the handle before it, the point and the handle after it on one straight line`,
      })
    }
  }
  return out
}

/** A straight line a fraction of a degree off level or upright. */
function offAxis(parts, { near, same }) {
  const out = []
  for (const part of parts) {
    for (const seg of part.segs) {
      if (seg.c1 || dist(seg.a, seg.b) < 8 * near) continue
      const [dx, dy] = [Math.abs(seg.b[0] - seg.a[0]), Math.abs(seg.b[1] - seg.a[1])]
      const slip = Math.min(dx, dy)
      const tilt = degrees(Math.atan2(slip, Math.max(dx, dy)))
      if (slip <= same || tilt > AXIS_MAX_DEG) continue
      const level = dy < dx
      out.push({
        rule: 'offAxis',
        at: seg.a,
        message: `${part.element.name} from ${at(seg.a)} to ${at(seg.b)} is ${round2(tilt)}° off ${level ? 'level' : 'upright'}: give both ends the same ${level ? 'y' : 'x'}`,
      })
    }
  }
  return out
}

/** Two stroke widths within a tenth of each other: one weight, written twice. */
function strokeWeights(parts) {
  const widths = [...new Set(parts.filter(part => part.element.stroked).map(part => round2(part.element.strokeWidth)))].sort((a, b) => a - b)
  const out = []
  for (let i = 1; i < widths.length; i += 1) {
    if (widths[i] / widths[i - 1] >= WEIGHT_RATIO) continue
    out.push({ rule: 'strokeWeights', message: `stroke widths ${widths[i - 1]} and ${widths[i]} are almost the same: use one` })
  }
  return out
}

/** The worst first: when only a few fit in an answer, they are the ones that show most. */
const biggestFirst = found => found.sort((a, b) => b.size - a.size).map(({ size: _size, ...check }) => check)

const isLine = part => !part.closed && part.element.stroked
const widthOf = part => Number(part.element.strokeWidth) || 1
const endsOf = part => [{ at: part.start, rest: part.outline }, { at: part.end, rest: [...part.outline].reverse() }]

/** The nearest point on a line's middle to `point`, and whether that is at one of the line's own ends. */
function nearestOnMiddle(point, line) {
  let best = null
  for (let i = 1; i < line.outline.length; i += 1) {
    const foot = footOn(point, line.outline[i - 1], line.outline[i])
    if (!foot) continue
    const t = Math.max(0, Math.min(1, foot.t))
    const on = [line.outline[i - 1][0] + t * (line.outline[i][0] - line.outline[i - 1][0]), line.outline[i - 1][1] + t * (line.outline[i][1] - line.outline[i - 1][1])]
    if (!best || dist(on, point) < best.gap) best = { on, gap: dist(on, point) }
  }
  return best
}

/**
 * A stroked line whose end stops inside another line's ink but not on its
 * middle: short of it, past it, or on its edge. Lines that meet read as one
 * drawing when the end sits on the middle of the line it meets.
 */
function looseEnd(parts, { near, same }) {
  const out = []
  const lines = parts.filter(isLine)
  const strokes = parts.filter(part => part.element.stroked)
  for (const owner of lines) {
    for (const end of endsOf(owner)) {
      for (const other of strokes) {
        const reach = widthOf(other) / 2 + widthOf(owner) / 2 + near
        if (other === owner || other.element === owner.element || apart(owner.bounds, other.bounds, reach)) continue
        const found = nearestOnMiddle(end.at, other)
        if (!found || found.gap <= Math.max(same, 0.05) || found.gap > reach) continue
        // A tick that starts on the line and is no longer than its ink is a mark on it, not a line meeting it.
        const otherEnd = endsOf(owner).find(candidate => candidate !== end && candidate.at !== end.at) || { at: end.rest[end.rest.length - 1] }
        if (nearestOnMiddle(otherEnd.at, other).gap <= Math.max(same, 0.05)) continue
        // Beside the other line's own end the two are a point-to-point meeting: nearMiss names that.
        if (!other.closed && (dist(found.on, other.start) <= reach || dist(found.on, other.end) <= reach)) continue
        out.push({ rule: 'looseEnd', at: end.at, size: found.gap, message: `${owner.ref} ends at ${at(end.at)}, ${round2(found.gap)} off the middle of ${other.ref}: end it on that line's middle at ${at(found.on)}` })
        break
      }
    }
  }
  return biggestFirst(out)
}

/** How far a line runs inside a shape from one end before it leaves, or null when that end is outside or it never leaves. */
function runInside(rest, shape) {
  if (!inside(rest[0], shape.outline)) return null
  const ring = [...shape.outline, shape.outline[0]]
  let length = 0
  for (let i = 1; i < rest.length; i += 1) {
    if (inside(rest[i], shape.outline)) { length += dist(rest[i - 1], rest[i]); continue }
    // It leaves on this piece: measure to where it crosses the shape's edge.
    for (let j = 1; j < ring.length; j += 1) {
      const exit = crossing(rest[i - 1], rest[i], ring[j - 1], ring[j])
      if (exit) return { length: length + dist(rest[i - 1], exit), exit }
    }
    return { length: length + dist(rest[i - 1], rest[i]), exit: rest[i] }
  }
  return null
}

/**
 * A line painted over a filled shape that comes in across its edge and stops
 * a little way inside: a thing behind breaking into the thing in front (a
 * spectacle rim over the newspaper that hides it). What is behind is drawn
 * whole and painted first, so the shape in front hides it.
 */
function pokesIn(parts, { near }) {
  const out = []
  const fronts = parts.filter(part => part.closed && part.element.filled)
  for (const line of parts.filter(isLine)) {
    for (const shape of fronts) {
      if (shape.element === line.element || shape.element.order > line.element.order || apart(line.bounds, shape.bounds, near)) continue
      const runs = endsOf(line).map(end => ({ end, run: runInside(end.rest, shape) }))
      // One end inside, the other outside: the line crosses the edge once and stops.
      const [poke, ...more] = runs.filter(entry => entry.run)
      if (!poke || more.length || inside(runs.find(entry => entry !== poke).end.at, shape.outline)) continue
      const width = widthOf(line)
      if (poke.run.length <= width / 2 + near || poke.run.length > width * POKE_MAX_WIDTHS) continue
      out.push({ rule: 'pokesIn', at: poke.end.at, size: poke.run.length, message: `${line.ref} crosses into ${shape.ref} and stops ${round2(poke.run.length)} inside it at ${at(poke.end.at)}: if it is behind ${shape.ref}, draw it whole and paint it before ${shape.ref} so that hides it; if it stops at the edge, end it near ${at(poke.run.exit)}` })
    }
  }
  return biggestFirst(out)
}

const RULES = { passThrough, pokesIn, offEdge, looseEnd, nearMiss, nearTouch, nearClosed, kink, offAxis, strokeWeights }

// ── Entry ──────────────────────────────────────────────────────────────────

/**
 * @param {string} markup  one <svg>…</svg>
 * @param {{ rules?: string[] }} [options]
 * @returns {{ checks: {rule, message, at?}[], metrics: object, skipped?: string }}
 *   checks come most important rule first. `skipped` says why nothing was judged.
 */
export function lintSvgGeometry(markup, { rules = SVG_GEOMETRY_RULES } = {}) {
  const geometry = readSvgGeometry(markup)
  if (!geometry) return { checks: [], metrics: {}, skipped: 'no <svg> element' }
  const parts = prepare(geometry)
  // Counted in segments, so a letterform's many curves do not read as a traced picture.
  const points = parts.reduce((sum, part) => sum + part.segs.length, 0)
  const diagonal = diagonalOf(geometry, parts)
  const metrics = { elements: geometry.elements.length, points, near: round2(diagonal * NEAR_RATIO) }
  if (!parts.length || !(diagonal > 0)) return { checks: [], metrics, skipped: 'nothing drawn' }
  const limits = { near: diagonal * NEAR_RATIO, same: diagonal * NEAR_RATIO * SAME_RATIO }
  if (points > MAX_POINTS) {
    const skipped = 'too many points to judge as construction'
    if (points > MAX_MEETING_POINTS) return { checks: [], metrics, skipped }
    const checks = MEETING_RULES.filter(rule => rules.includes(rule)).flatMap((rule) => {
      const found = RULES[rule](parts, limits)
      metrics[rule] = found.length
      return found.slice(0, MAX_FINDINGS_PER_RULE)
    })
    return { checks, metrics, skipped }
  }
  const checks = []
  for (const rule of SVG_GEOMETRY_RULES) {
    if (!rules.includes(rule)) continue
    const found = RULES[rule](parts, limits)
    metrics[rule] = found.length
    if (RHYTHM_RULES.has(rule) && found.length > RHYTHM_LIMIT) continue
    checks.push(...found.slice(0, MAX_FINDINGS_PER_RULE))
  }
  return { checks, metrics }
}
