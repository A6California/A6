/**
 * What goes together in a measured picture.
 *
 * measureImage() says where every region is. It does not say that two rings
 * are a pair of eyes, that twelve marks stand round a dial, or that five
 * blocks stand on one line. A model reading the regions one by one copies the
 * picture without knowing what it is copying. structureLines() reads the
 * regions together and says, in a few lines:
 *
 *   - which regions are wobbly rings, with the true circle or oval;
 *   - what sits inside what, and off its centre which way (a pupil up and
 *     left in its eye is where the eye looks: a thing to keep);
 *   - which regions are a pair, a row or a ring of marks, as they are, and
 *     (kept apart, for when the person asks to tidy all the way) the one
 *     size, line and even spacing they would share.
 *
 * Every line names regions by the r-numbers of measurementLines(), so what
 * the model sees in the picture and what was measured are one list.
 *
 * Pure: the measurement in, lines out.
 */

const round1 = value => Math.round(value * 10) / 10
const mean = list => list.reduce((sum, v) => sum + v, 0) / (list.length || 1)
const spread = list => Math.sqrt(mean(list.map(v => (v - mean(list)) ** 2)))
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
const range = list => `${Math.round(Math.min(...list))}–${Math.round(Math.max(...list))}`
const names = list => list.map(item => item.name).join(', ')

const NEAR_ROUND = 0.16 // a wobbly ring's edge strays this far from its best circle, as a share of the radius
const ALIKE = 0.3 // two things within this share of each other's size are alike
const ALIGNED = 0.15 // things whose edges or centres spread less than this share of their size stand on one line
const OFF_CENTRE = 0.1 // nearer the middle than this share of the way to the edge is "centred"
const MARK_SHARE = 0.14 // a mark is smaller than this share of the picture's longer side
const MIN_RING = 5
const OVAL = 0.05 // a round thing whose box is this much longer one way is an oval, not a circle
const TIDY_ONLY = 'Only when asked to tidy all the way:'

/** The circle that best fits some points (Kåsa fit): { centre, r, miss } with miss the worst stray, or null. */
function bestCircle(points) {
  const n = points.length
  if (n < 6) return null
  const [mx, my] = [mean(points.map(p => p[0])), mean(points.map(p => p[1]))]
  let [suu, suv, svv, suuu, svvv, suvv, svuu] = [0, 0, 0, 0, 0, 0, 0]
  for (const p of points) {
    const [u, v] = [p[0] - mx, p[1] - my]
    suu += u * u; suv += u * v; svv += v * v
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9) return null
  const [bu, bv] = [(suuu + suvv) / 2, (svvv + svuu) / 2]
  const [cu, cv] = [(bu * svv - bv * suv) / det, (bv * suu - bu * suv) / det]
  const centre = [mx + cu, my + cv]
  const r = Math.sqrt(cu * cu + cv * cv + (suu + svv) / n)
  return { centre, r, miss: Math.max(...points.map(p => Math.abs(Math.hypot(p[0] - centre[0], p[1] - centre[1]) - r))) }
}

/** Fit a wobbly round outline, or return null. */
function wobblyCircle(region, size) {
  const { box } = region
  const ratio = box.w / box.h
  if (!(ratio > 0.75 && ratio < 1.33) || (region.outline?.length || 0) < 6) return null
  const fit = bestCircle(region.outline)
  return fit && fit.miss / fit.r <= NEAR_ROUND && fit.r * 2 > size * 0.8 ? fit : null
}

/** A region with the few facts the grouping needs. */
function read(region, index, side) {
  const { box } = region
  const item = { name: `r${index + 1}`, region, box, cx: box.x + box.w / 2, cy: box.y + box.h / 2, size: Math.max(box.w, box.h), bottom: box.y + box.h, right: box.x + box.w }
  const fit = region.circle ? null : wobblyCircle(region, item.size)
  if (region.circle) Object.assign(item, { kind: 'round', circle: { centre: region.centre, r: region.circle.r }, wobbly: false })
  else if (fit) Object.assign(item, { kind: 'round', circle: { centre: fit.centre, r: fit.r }, wobbly: true })
  else if (item.size < side * MARK_SHARE) item.kind = 'mark'
  else if (region.fill >= 0.8) item.kind = 'block'
  else if (item.size >= side * MARK_SHARE) item.kind = 'frame'
  else item.kind = 'shape'
  item.length = Math.hypot(box.w, box.h)
  item.solid = item.kind === 'mark' || (region.circle ? !region.lineWidth : region.fill >= 0.6)
  return item
}

const contains = (outer, inner) => outer !== inner && outer.box.x <= inner.box.x + 1 && outer.box.y <= inner.box.y + 1 && outer.right >= inner.right - 1 && outer.bottom >= inner.bottom - 1 && outer.box.w * outer.box.h > inner.box.w * inner.box.h

function way(dx, dy) {
  const [h, v] = [Math.abs(dx) < OFF_CENTRE ? '' : dx < 0 ? 'left' : 'right', Math.abs(dy) < OFF_CENTRE ? '' : dy < 0 ? 'above' : 'below']
  if (!h && !v) return 'centred'
  return h && v ? `${v} and ${h} of` : h ? `${h} of` : v
}

/** What sits inside what, and which way off its centre. */
function nestingLines(items) {
  const nested = []
  for (const item of items) {
    const parent = items.filter(other => contains(other, item)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0]
    // A thing lost in a container forty times its size is just "in the picture".
    if (!parent || parent.box.w * parent.box.h > item.box.w * item.box.h * 40) continue
    const [dx, dy] = [(item.region.centre[0] - parent.cx) / (parent.box.w / 2), (item.region.centre[1] - parent.cy) / (parent.box.h / 2)]
    nested.push({ item, parent, dx, dy, way: way(dx, dy) })
  }
  const lines = nested.map(n => `${n.item.name} sits inside ${n.parent.name}, ${n.way === 'centred' ? 'centred' : `${n.way} its centre (${round1(n.dx)}, ${round1(n.dy)} of the way to its edge)`}`)
  return { lines, nested }
}

const near = (values, value) => Math.abs(median(values) - value) <= ALIKE * Math.max(median(values), value)

/** Is this thing like the ones in the group? Marks by length (they lean every way), blocks by width (bars differ in height), the rest by both. */
function belongs(group, item) {
  if (group[0].kind !== item.kind || group[0].solid !== item.solid || group.some(g => contains(g, item) || contains(item, g))) return false
  if (item.kind === 'mark') return near(group.map(g => g.length), item.length)
  return near(group.map(g => g.box.w), item.box.w) && (item.kind === 'block' || near(group.map(g => g.box.h), item.box.h))
}

const bearing = (c, p) => ((Math.atan2(p[0] - c[0], c[1] - p[1]) * 180) / Math.PI + 360) % 360
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180)

/** A line-like thing inside a round one (clock hands, a gauge needle): which way each arm points from the round thing's centre. */
function armLines(nested) {
  const lines = []
  for (const { item, parent } of nested) {
    if (parent.kind !== 'round' || item.kind === 'round' || item.kind === 'mark' || !item.region.outline || item.region.fill >= 0.5) continue
    const c = parent.circle.centre
    const reach = item.region.outline.map(p => ({ deg: bearing(c, p), far: Math.hypot(p[0] - c[0], p[1] - c[1]) })).sort((a, b) => b.far - a.far)
    const arms = []
    for (const end of reach) {
      if (end.far < reach[0].far * 0.3 || end.far < parent.circle.r * 0.15) break
      if (arms.every(arm => turn(arm.deg, end.deg) > 40)) arms.push(end)
    }
    if (arms.length && arms.length <= 4) lines.push(`${item.name} reaches out from the middle of ${parent.name}: ${arms.map(arm => `to ${Math.round(arm.deg)}° (${Math.round(arm.far)} long)`).join(', ')} (0° is up, clockwise). Where it points is what it says: keep each direction and which arm is longer`)
  }
  return lines
}

/** Groups of things alike in kind and size, each thing in one group. */
function alikeGroups(items) {
  const groups = []
  for (const item of [...items].sort((a, b) => b.size - a.size)) {
    const home = groups.find(group => belongs(group, item))
    if (home) home.push(item)
    else groups.push([item])
  }
  return groups.filter(group => group.length >= 2)
}

/** Alike things that sit the same way off-centre in their containers: a look, a lean. */
function directionLines(groups, nested) {
  const lines = []
  for (const group of groups) {
    const off = nested.filter(n => group.includes(n.item) && n.way !== 'centred')
    for (const direction of new Set(off.map(n => n.way))) {
      const same = off.filter(n => n.way === direction)
      if (same.length < 2) continue
      lines.push(`${names(same.map(n => n.item))} both sit ${direction} the centre of ${names(same.map(n => n.parent))}: that is a direction the picture means (where the eyes look, which way a thing leans). Keep it`)
    }
  }
  return lines
}

/** Marks standing round one centre at one distance: the ring, or null. */
function ringOf(group) {
  if (group.length < MIN_RING) return null
  const fit = bestCircle(group.map(item => [item.cx, item.cy]))
  if (!fit || fit.miss / fit.r > 0.12) return null
  const at = group.map(item => ({ item, deg: ((Math.atan2(item.cx - fit.centre[0], fit.centre[1] - item.cy) * 180) / Math.PI + 360) % 360 })).sort((a, b) => a.deg - b.deg)
  const gaps = at.map((a, i) => (at[(i + 1) % at.length].deg - a.deg + 360) % 360)
  // A ring has things all the way round, not an arc of them.
  if (Math.max(...gaps) > (360 / group.length) * 2.2) return null
  const step = 360 / group.length
  const start = mean(at.map((a, i) => ((a.deg - i * step + 540) % 360) - 180))
  // The start is only known to within one step; a start within a few degrees of the top is the top.
  const first = ((start % step) + step * 1.5) % step - step / 2
  return { fit, at, step, start: Math.abs(first) < 5 ? 0 : first }
}

function ringLine(group, ring) {
  const lengths = group.map(item => item.length)
  return `${group.length} marks (${names(ring.at.map(a => a.item))}, clockwise from the top) stand round ${Math.round(ring.fit.centre[0])},${Math.round(ring.fit.centre[1])} at radius about ${Math.round(ring.fit.r)}, at ${ring.at.map(a => `${Math.round(a.deg)}°`).join(' ')} (0° is up); lengths ${range(lengths)}. Only when asked to tidy all the way: every ${round1(ring.step)}° from ${ring.start ? `${round1(ring.start)}°` : '0° (the top)'}, one length ${Math.round(mean(lengths))}`
}

/** Things standing in a row or a column: which edge they share, their sizes and the gaps between. */
function rowLine(group) {
  const across = Math.max(...group.map(g => g.cx)) - Math.min(...group.map(g => g.cx)) >= Math.max(...group.map(g => g.cy)) - Math.min(...group.map(g => g.cy))
  const sorted = [...group].sort((a, b) => (across ? a.cx - b.cx : a.cy - b.cy))
  const extent = median(group.map(g => (across ? g.box.h : g.box.w)))
  const edges = across
    ? [['bottoms', g => g.bottom, 'y'], ['centres', g => g.cy, 'y'], ['tops', g => g.box.y, 'y']]
    : [['left edges', g => g.box.x, 'x'], ['centres', g => g.cx, 'x'], ['right edges', g => g.right, 'x']]
  const tried = edges.map(([what, of, axis]) => ({ what, axis, values: group.map(of) }))
  // Centres first: things of unlike height in a row share a centre line, not an edge. Bars share a base.
  const best = tried.find(edge => edge.what === 'centres' && spread(edge.values) <= ALIGNED * extent) || tried.sort((a, b) => spread(a.values) - spread(b.values))[0]
  if (spread(best.values) > ALIGNED * extent) return null
  const gaps = sorted.slice(1).map((g, i) => (across ? g.box.x - sorted[i].right : g.box.y - sorted[i].bottom))
  const [widths, heights] = [group.map(g => g.box.w), group.map(g => g.box.h)]
  const size = (label, values) => (spread(values) <= ALIKE * mean(values) ? `${label} ${range(values)} (mean ${Math.round(mean(values))})` : `${label} ${sorted.map(g => (label === 'widths' ? g.box.w : g.box.h)).join(', ')}`)
  const parts = [
    `${names(sorted)} (${across ? 'left to right' : 'top to bottom'}) stand in a ${across ? 'row' : 'column'}: ${best.what} ${best.axis} ${range(best.values)} (mean ${Math.round(mean(best.values))})`,
    size('widths', widths),
    size('heights', heights),
    ...(gaps.length > 1 && gaps.every(g => g > 0) ? [`gaps ${gaps.map(Math.round).join(', ')} (mean ${Math.round(mean(gaps))})`] : []),
  ]
  return `${parts.join('; ')}. Only when asked to tidy all the way: one line for the ${best.what}, one value where a range is given, equal gaps`
}

function pairLine(group) {
  const [a, b] = [...group].sort((p, q) => p.cx - q.cx)
  const level = Math.abs(a.cy - b.cy) <= Math.abs(a.cx - b.cx)
  const size = a.kind === 'round' ? `radius ${round1(a.circle.r)} and ${round1(b.circle.r)}` : `${a.box.w}×${a.box.h} and ${b.box.w}×${b.box.h}`
  const one = a.kind === 'round' ? `one radius ${round1((a.circle.r + b.circle.r) / 2)}` : `one size ${Math.round((a.box.w + b.box.w) / 2)}×${Math.round((a.box.h + b.box.h) / 2)}`
  const [where, tidy] = level
    ? [`centres y ${Math.round(a.cy)} and ${Math.round(b.cy)}`, `one line y ${Math.round((a.cy + b.cy) / 2)}, mirrored about x ${round1((a.cx + b.cx) / 2)}`]
    : [`centres x ${Math.round(a.cx)} and ${Math.round(b.cx)}`, `one line x ${Math.round((a.cx + b.cx) / 2)}`]
  return `${a.name} and ${b.name} are a pair: ${size}; ${where}. ${TIDY_ONLY} ${one}, ${tidy}`
}

/** A wobbly ring as the true curve it was drawn as: a circle, or an oval when its box is clearly longer one way. Its own place and size, not a neighbour's. */
function trueRound(item) {
  const { box } = item
  if (Math.abs(box.w - box.h) / Math.max(box.w, box.h) > OVAL) return `${item.name} is a wobbly oval: true oval centre ${round1(item.cx)},${round1(item.cy)} rx ${round1(box.w / 2)} ry ${round1(box.h / 2)}`
  return `${item.name} is a wobbly circle: true circle centre ${round1(item.circle.centre[0])},${round1(item.circle.centre[1])} r ${round1(item.circle.r)}`
}

/**
 * @param {{ width: number, height: number, regions: object[] }} measured  measureImage()'s answer (or scaleMeasurement()'s)
 * @returns {string[]} lines to read after measurementLines(); empty when nothing goes together
 */
const THINGS_MAX = 6

/**
 * The picture's ink sorted into things that hang together: regions whose
 * boxes touch or nearly touch are one thing. A drawing and the notes beside
 * it, an illustration and its page's text, three sketches on one sheet come
 * apart here, each with its box, so one can be kept or left out whole.
 */
export function thingLines(measured) {
  const regions = measured.regions.filter(region => region.box)
  const gap = Math.max(6, Math.max(measured.width, measured.height) * 0.02)
  const near = (a, b) => a.x - gap <= b.x + b.w && b.x - gap <= a.x + a.w && a.y - gap <= b.y + b.h && b.y - gap <= a.y + a.h
  const home = regions.map((_, i) => i)
  const find = (i) => { while (home[i] !== i) { home[i] = home[home[i]]; i = home[i] } return i }
  for (let i = 0; i < regions.length; i += 1) for (let j = i + 1; j < regions.length; j += 1) if (near(regions[i].box, regions[j].box)) home[find(i)] = find(j)
  const things = new Map()
  regions.forEach((region, i) => {
    const key = find(i)
    const { x, y, w, h } = region.box
    const thing = things.get(key) || { x0: x, y0: y, x1: x + w, y1: y + h, ink: 0, count: 0 }
    things.set(key, { x0: Math.min(thing.x0, x), y0: Math.min(thing.y0, y), x1: Math.max(thing.x1, x + w), y1: Math.max(thing.y1, y + h), ink: thing.ink + (region.area || w * h * (region.fill || 1)), count: thing.count + 1 })
  })
  if (things.size < 2) return []
  const all = [...things.values()].sort((a, b) => b.ink - a.ink)
  const total = all.reduce((sum, thing) => sum + thing.ink, 0) || 1
  const said = all.slice(0, THINGS_MAX).map((thing, i) => `t${i + 1} box { x: ${Math.round(thing.x0)}, y: ${Math.round(thing.y0)}, w: ${Math.round(thing.x1 - thing.x0)}, h: ${Math.round(thing.y1 - thing.y0)} } ${Math.max(1, Math.round((thing.ink / total) * 100))}% of the ink, ${thing.count} region${thing.count === 1 ? '' : 's'}`)
  return [
    '',
    'things (ink that hangs together, most ink first). One may be the drawing and the others notes, labels, a page\'s text or another sketch: glance at the picture to tell which. In a program, lines(file).only(box) keeps one and .except(box) leaves one out.',
    ...said,
    ...(all.length > THINGS_MAX ? [`+${all.length - THINGS_MAX} smaller things`] : []),
  ]
}

export function structureLines(measured) {
  const side = Math.max(measured.width, measured.height)
  const items = measured.regions.map((region, index) => read(region, index, side))
  const lines = []
  for (const item of items) {
    if (item.kind === 'round' && item.wobbly) lines.push(trueRound(item))
  }
  const { lines: nestLines, nested } = nestingLines(items)
  const groups = alikeGroups(items)
  lines.push(...nestLines, ...directionLines(groups, nested), ...armLines(nested))
  for (const group of groups) {
    const ring = group[0].kind === 'mark' ? ringOf(group) : null
    if (ring) lines.push(ringLine(group, ring))
    else if (group.length === 2) lines.push(pairLine(group))
    else { const row = rowLine(group); if (row) lines.push(row) }
  }
  if (!lines.length) return []
  return [
    '',
    'what goes together (worked out from the regions above). Draw every thing where it is and the size it is, with true lines. The values after "Only when asked to tidy all the way" move or resize things: leave them unless the person asks for that.',
    ...lines,
  ]
}
