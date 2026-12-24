/**
 * The centre lines of a line drawing: one path down the middle of every
 * stroke, cut at each junction, with the width the strokes were drawn at.
 *
 * traceImage() gives the outline of the ink, which for a drawing made of
 * lines is one connected shape with two wobbly edges per stroke. That is
 * faithful, but it cannot be taken apart or cleaned up. The centre lines can:
 * the strokes inside a box are a chunk (an eye, a talon), and drawn again at
 * one even width they are the clean version of the drawing.
 *
 * The ink is thinned to a one-pixel skeleton (Zhang and Suen's method), the
 * skeleton is walked from junction to junction, short spurs left by the
 * thinning are dropped, and each run is fitted with smooth curves
 * (shared/curveFit.js). Pure: pixels in, data out.
 */
import { inkLabels, labelPicture } from './imageMeasure.js'
import { scaleTrace, traceImage } from './imageTrace.js'
import { fitRun, refitRing } from './curveFit.js'

const FIT_TOLERANCE = 1.1 // px
const TANGENT_HOP = 4 // skeleton pixels looked along for a direction
const MAX_STROKES = 600
const SOLID_WIDTH_RATIO = 3.5 // ink this many line widths thick is a filled area, not a line

const fix = value => String(Math.round(value * 100) / 100)
const xy = point => `${fix(point[0])} ${fix(point[1])}`

// The eight neighbours, clockwise from north: N NE E SE S SW W NW.
const NEAR_X = [0, 1, 1, 1, 0, -1, -1, -1]
const NEAR_Y = [-1, -1, 0, 1, 1, 1, 0, -1]

/** One pass of Zhang-Suen thinning; returns how many pixels it removed. */
function thinPass(mask, width, height, odd) {
  const gone = []
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x
      if (!mask[i]) continue
      const p = NEAR_X.map((dx, k) => mask[(y + NEAR_Y[k]) * width + x + dx])
      const count = p.reduce((sum, v) => sum + v, 0)
      if (count < 2 || count > 6) continue
      let turns = 0
      for (let k = 0; k < 8; k += 1) if (!p[k] && p[(k + 1) % 8]) turns += 1
      if (turns !== 1) continue
      const [n, e, s, w] = [p[0], p[2], p[4], p[6]]
      if (odd ? n * e * w === 0 && n * s * w === 0 : n * e * s === 0 && e * s * w === 0) gone.push(i)
    }
  }
  for (const i of gone) mask[i] = 0
  return gone.length
}

function thin(mask, width, height) {
  const skeleton = Uint8Array.from(mask)
  for (let guard = 0; guard < 200; guard += 1) {
    if (thinPass(skeleton, width, height, false) + thinPass(skeleton, width, height, true) === 0) break
  }
  squareOff(skeleton, width, height)
  return skeleton
}

/**
 * Thinning leaves a diagonal line as a staircase, two pixels thick at every
 * step. The inner corner of each step is not needed to keep the line whole,
 * and left in it reads as a junction and chops the line into crumbs. Remove
 * a pixel that has two neighbours at right angles when nothing lies beyond it.
 */
/** The inner corner of a step: two neighbours at right angles, nothing on the other two sides or diagonally beyond. */
function isStairCorner(skeleton, width, x, y) {
  const at = (dx, dy) => skeleton[(y + dy) * width + x + dx]
  const [n, e, s, w] = [at(0, -1), at(1, 0), at(0, 1), at(-1, 0)]
  const corner = (a, b, beyond, c, d) => Boolean(a && b && !beyond && !c && !d)
  return corner(n, e, at(-1, 1), s, w) || corner(e, s, at(-1, -1), n, w) || corner(s, w, at(1, -1), n, e) || corner(w, n, at(1, 1), s, e)
}

function squareOff(skeleton, width, height) {
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x
      if (!skeleton[i]) continue
      if (isStairCorner(skeleton, width, x, y)) skeleton[i] = 0
    }
  }
}

/**
 * How far each ink pixel is from the nearest paper, roughly (a two-pass
 * chamfer). Read along the skeleton it is half the stroke's width there.
 */
function depthOf(mask, width, height) {
  const depth = new Float32Array(mask.length)
  const far = width + height
  for (let i = 0; i < mask.length; i += 1) depth[i] = mask[i] ? far : 0
  const relax = (i, j, cost) => { if (depth[j] + cost < depth[i]) depth[i] = depth[j] + cost }
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x
      if (!depth[i]) continue
      relax(i, i - 1, 1); relax(i, i - width, 1); relax(i, i - width - 1, 1.414); relax(i, i - width + 1, 1.414)
    }
  }
  for (let y = height - 2; y > 0; y -= 1) {
    for (let x = width - 2; x > 0; x -= 1) {
      const i = y * width + x
      if (!depth[i]) continue
      relax(i, i + 1, 1); relax(i, i + width, 1); relax(i, i + width + 1, 1.414); relax(i, i + width - 1, 1.414)
    }
  }
  return depth
}

const neighboursOf = (skeleton, width, i) => {
  const [x, y] = [i % width, (i / width) | 0]
  const out = []
  for (let k = 0; k < 8; k += 1) {
    const j = (y + NEAR_Y[k]) * width + x + NEAR_X[k]
    if (skeleton[j]) out.push(j)
  }
  return out
}

/**
 * The skeleton as chains of pixels: from each end or junction along pixels
 * with exactly two neighbours to the next end or junction, then any rings
 * with no junction at all.
 */
function chainsOf(skeleton, width) {
  const degree = new Uint8Array(skeleton.length)
  for (let i = 0; i < skeleton.length; i += 1) if (skeleton[i]) degree[i] = neighboursOf(skeleton, width, i).length
  const isNode = i => degree[i] !== 2
  const used = new Set()
  const edgeKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`)
  const chains = []
  const walk = (from, first) => {
    const chain = [from, first]
    used.add(edgeKey(from, first))
    let [previous, at] = [from, first]
    while (!isNode(at)) {
      const next = neighboursOf(skeleton, width, at).find(j => j !== previous && !used.has(edgeKey(at, j)))
      if (next == null) break
      used.add(edgeKey(at, next))
      chain.push(next)
      previous = at
      at = next
    }
    return chain
  }
  for (let i = 0; i < skeleton.length; i += 1) {
    if (!skeleton[i] || !isNode(i)) continue
    for (const j of neighboursOf(skeleton, width, i)) if (!used.has(edgeKey(i, j))) chains.push(walk(i, j))
  }
  for (let i = 0; i < skeleton.length; i += 1) {
    if (!skeleton[i] || isNode(i)) continue
    const j = neighboursOf(skeleton, width, i).find(k => !used.has(edgeKey(i, k)))
    if (j != null) chains.push(walk(i, j))
  }
  return { chains, degree }
}

/**
 * Thinning leaves a junction as a knot of two or three pixels, each of which
 * reads as its own junction with crumbs of chain between them. Group touching
 * junction pixels into one junction, drop the crumbs inside a knot, and join
 * two chains that meet at a place where nothing else does: that is one stroke
 * passing through, not two ending.
 */
function joinChains(chains, degree, width) {
  const knot = new Map()
  const knotOf = (pixel) => {
    if (degree[pixel] === 2) return `p${pixel}`
    if (knot.has(pixel)) return knot.get(pixel)
    const id = `k${pixel}`
    const stack = [pixel]
    knot.set(pixel, id)
    while (stack.length) {
      const i = stack.pop()
      const [x, y] = [i % width, (i / width) | 0]
      for (let k = 0; k < 8; k += 1) {
        const j = (y + NEAR_Y[k]) * width + x + NEAR_X[k]
        if (degree[j] > 2 && !knot.has(j)) { knot.set(j, id); stack.push(j) }
      }
    }
    return id
  }
  let live = chains
    .map(pixels => ({ pixels, from: knotOf(pixels[0]), to: knotOf(pixels[pixels.length - 1]) }))
    .filter(chain => !(chain.from === chain.to && chain.from[0] === 'k' && chain.pixels.length < 6))
  for (let guard = 0; guard < 50; guard += 1) {
    const ends = new Map()
    live.forEach((chain, index) => {
      for (const end of [chain.from, chain.to]) ends.set(end, [...(ends.get(end) || []), index])
    })
    const merged = new Set()
    const next = []
    let joined = false
    for (const [place, at] of ends) {
      if (at.length !== 2 || at[0] === at[1] || merged.has(at[0]) || merged.has(at[1])) continue
      const [a, b] = [live[at[0]], live[at[1]]]
      // Turn both so that a ends at the meeting place and b starts there.
      const first = a.to === place ? a.pixels : [...a.pixels].reverse()
      const second = b.from === place ? b.pixels : [...b.pixels].reverse()
      next.push({ pixels: [...first, ...second], from: a.to === place ? a.from : a.to, to: b.from === place ? b.to : b.from })
      merged.add(at[0]); merged.add(at[1])
      joined = true
    }
    live = [...live.filter((chain, index) => !merged.has(index)), ...next]
    if (!joined) break
  }
  return live.map(chain => chain.pixels)
}

const unit = (v) => {
  const length = Math.hypot(v[0], v[1])
  return length ? [v[0] / length, v[1] / length] : [0, 0]
}

function fitChain(points, closed) {
  if (closed && points.length >= 8) return refitRing(points, { tol: FIT_TOLERANCE, reach: TANGENT_HOP, cornerDeg: 50 })?.segs || []
  if (points.length < 3) return [{ a: points[0], b: points[points.length - 1] }]
  const hop = Math.min(TANGENT_HOP, points.length - 1)
  const leave = unit([points[hop][0] - points[0][0], points[hop][1] - points[0][1]])
  const last = points.length - 1
  const arrive = unit([points[last - hop][0] - points[last][0], points[last - hop][1] - points[last][1]])
  return fitRun(points, leave, arrive, FIT_TOLERANCE, hop).map(seg => (isStraight(seg) ? { a: seg.a, b: seg.b } : seg))
}

function isStraight(seg) {
  const [dx, dy] = [seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]]
  const length = Math.hypot(dx, dy) || 1
  const off = p => Math.abs((p[0] - seg.a[0]) * dy - (p[1] - seg.a[1]) * dx) / length
  return off(seg.c1) < 0.3 && off(seg.c2) < 0.3
}

function pathData(segs, closed) {
  const steps = segs.map(seg => (seg.c1 ? `C${xy(seg.c1)} ${xy(seg.c2)} ${xy(seg.b)}` : `L${xy(seg.b)}`))
  return `M${xy(segs[0].a)} ${steps.join(' ')}${closed ? ' Z' : ''}`
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[sorted.length >> 1] : 0
}

/**
 * A drawn line has a soft edge: the pixels beside it are part ink, part
 * paper, and are not counted as ink. How much ink they carry, both sides
 * together, in pixels: added to every measured width, or lines redrawn at the
 * measured width come out thinner than the picture's. 0 for a hard-edged picture.
 */
function softEdgeOf({ data }, mask, labels, palette, background, isInk, width) {
  const light = rgb => (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000
  const paper = light(palette[background].rgb)
  const inks = palette.filter((entry, i) => isInk(i)).map(entry => light(entry.rgb))
  const ink = inks.length ? Math.min(...inks) : 0
  if (!(paper - ink > 40)) return 0
  let [sum, count] = [0, 0]
  for (let i = width + 1; i < mask.length - width - 1; i += 3) {
    // Paper beside a line, or a colour that only ever lies thin along lines: the line's soft edge.
    if (mask[i] || (labels[i] !== background && !palette[labels[i]].thin)) continue
    if (!(mask[i - 1] || mask[i + 1] || mask[i - width] || mask[i + width])) continue
    const here = light([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]])
    sum += Math.max(0, Math.min(1, (paper - here) / (paper - ink)))
    count += 1
  }
  return count > 20 ? Math.round((2 * sum / count) * 10) / 10 : 0
}

const SWELL_STEPS = 7
const SWELL_MIN = 0.3 // the widths must differ by this share of the usual one to count as a swell

/** { widths } at SWELL_STEPS even steps along a chain when the ink clearly swells or thins, else nothing. */
function swellOf(chain, depth, soft = 0) {
  if (chain.length < SWELL_STEPS * 2) return {}
  const around = Math.max(1, Math.round(chain.length / (SWELL_STEPS * 4)))
  const widths = Array.from({ length: SWELL_STEPS }, (_, k) => {
    const at = Math.round((k / (SWELL_STEPS - 1)) * (chain.length - 1))
    const near = chain.slice(Math.max(0, at - around), at + around + 1).map(i => 2 * depth[i] - 0.5 + soft)
    return Math.max(1, Math.round(median(near) * 10) / 10)
  })
  const usual = median(widths)
  return Math.max(...widths) - Math.min(...widths) >= usual * SWELL_MIN ? { widths } : {}
}

/** Area pixels with line or solid ink right next to them (left, right, above, below). */
function besideInk(owner, width, isInk) {
  const inky = j => j >= 0 && j < owner.length && (owner[j] === -1 || isInk(owner[j]))
  const out = []
  for (let i = 0; i < owner.length; i += 1) {
    if (owner[i] < 0 || isInk(owner[i])) continue
    const x = i % width
    if ((x > 0 && inky(i - 1)) || (x < width - 1 && inky(i + 1)) || inky(i - width) || inky(i + width)) out.push(i)
  }
  return out
}

/** The four neighbours of pixel i that lie on the picture. */
const neighboursIn = (i, width, count) => {
  const x = i % width
  return [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width].filter(j => j >= 0 && j < count)
}

/** Every unowned pixel (-1) taken by the nearest owned one, growing out a step at a time. False when there is nothing to grow, or nothing to grow into. */
function growAreas(owner, width) {
  let front = []
  for (let i = 0; i < owner.length; i += 1) if (owner[i] >= 0) front.push(i)
  if (!front.length || front.length === owner.length) return false
  while (front.length) {
    const next = []
    for (const i of front) {
      for (const j of neighboursIn(i, width, owner.length)) {
        if (owner[j] !== -1) continue
        owner[j] = owner[i]
        next.push(j)
      }
    }
    front = next
  }
  return true
}

/**
 * The colour areas as they lie under the line work: every pixel of line ink
 * given to the nearest area, so two areas meet on the middle of the line
 * between them and an area's edge is where a line meeting it should end.
 * Solid ink areas stay ink. Empty when the picture has no areas under its lines.
 */
function fillsUnderInk({ labels, palette, background, isInk, solidInside, width, height, lineWidth }) {
  const owner = Int16Array.from(labels, (label, i) => (isInk(label) && !(solidInside && solidInside[i]) ? -1 : label))
  // The pixels right beside a line are its soft edge, read as whatever colour the blend resembles:
  // they own nothing. The area behind them grows across them and under the line.
  for (let pass = 0; pass < 2; pass += 1) for (const i of besideInk(owner, width, isInk)) owner[i] = -1
  if (!growAreas(owner, width)) return []
  // A small spot of colour of its own (a cheek, a button) is no fleck in a wash: it stays as it is.
  looseAreas(owner, palette.length, width, height, Math.max(2, Math.round(lineWidth * 2)), label => isInk(label) || Boolean(palette[label].accent))
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let i = 0; i < owner.length; i += 1) {
    // Ink that stayed ink (the solids) is painted as paper here: it is reported on its own.
    const label = owner[i] < 0 || isInk(owner[i]) ? background : owner[i]
    data.set(palette[label].rgb.map(Math.round), i * 4)
  }
  // A scrap smaller than a few line widths across is the gap between two strokes, not an area to paint.
  const smallest = (lineWidth * 3) ** 2
  const accents = palette.filter(entry => entry.accent).map(entry => entry.rgb)
  const rgbOf = colour => [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16))
  // A spot of colour with no line round it has no seam to hide: it says so, and is painted at its own size.
  const isAccent = colour => accents.some(rgb => Math.hypot(...rgbOf(colour).map((v, c) => v - rgb[c])) < 8)
  return traceImage({ data, width, height }).regions.filter(region => region.area >= smallest || isAccent(region.colour)).map((region, i) => ({ name: `a${i + 1}`, colour: region.colour, d: region.d, area: region.area, box: region.box, ...(isAccent(region.colour) ? { accent: true } : {}) }))
}

/**
 * Colour laid in behind line work is loose: a wash over the whole shape, not
 * a careful fill of each gap between lines. Each pixel takes the colour most
 * common within `r` of it, so flecks of a second tint inside a shape, and the
 * ragged bits where two tints mix, become one calm area. Ink that stayed ink
 * (the solids) is left as it is.
 */
function looseAreas(owner, labelCount, width, height, r, isInk) {
  const present = [...new Set(owner)].filter(label => label >= 0 && !isInk(label))
  if (present.length < 2) return
  const stride = width + 1
  const sums = present.map((label) => {
    const sum = new Int32Array(stride * (height + 1))
    for (let y = 0; y < height; y += 1) {
      let row = 0
      for (let x = 0; x < width; x += 1) {
        if (owner[y * width + x] === label) row += 1
        sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row
      }
    }
    return sum
  })
  const next = Int16Array.from(owner)
  for (let y = 0; y < height; y += 1) {
    const [y0, y1] = [Math.max(0, y - r), Math.min(height, y + r + 1)]
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x
      if (owner[i] < 0 || isInk(owner[i])) continue
      const [x0, x1] = [Math.max(0, x - r), Math.min(width, x + r + 1)]
      const [nx0, nx1, ny0, ny1] = [Math.max(0, x - 2), Math.min(width, x + 3), Math.max(0, y - 2), Math.min(height, y + 3)]
      let [best, most] = [owner[i], -1]
      present.forEach((label, k) => {
        const sum = sums[k]
        // Only a colour that touches this pixel may take it: a thin seam of white through black keeps its white.
        if (label !== owner[i] && sum[ny1 * stride + nx1] - sum[ny0 * stride + nx1] - sum[ny1 * stride + nx0] + sum[ny0 * stride + nx0] === 0) return
        const n = sum[y1 * stride + x1] - sum[y0 * stride + x1] - sum[y1 * stride + x0] + sum[y0 * stride + x0]
        if (n > most) [best, most] = [label, n]
      })
      next[i] = best
    }
  }
  owner.set(next)
}

/**
 * The filled areas of ink among the lines (a solid eye, a nose): ink deeper
 * than a line could be, grown back out to its own edge and outlined.
 */
function solidsOf(mask, depth, width, height, lineWidth) {
  const reach = lineWidth * 0.9
  const away = deepInk(depth, width, reach, lineWidth * 1.4)
  if (!away) return { regions: [], inside: null }
  const fromCore = depthOf(away, width, height)
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const inside = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i += 1) if (mask[i] && fromCore[i] <= reach + 1) { data.set([0, 0, 0], i * 4); inside[i] = 1 }
  const smallest = (lineWidth * 2) ** 2
  const regions = traceImage({ data, width, height }).regions.filter(region => region.area >= smallest)
    .map((region, i) => ({ name: `f${i + 1}`, d: region.d, area: region.area, box: region.box }))
  return { regions, inside }
}

const MAX_DOTS = 4000

/** Flood-fill one 8-connected ink blob starting at `start`. */
function collectBlob(mask, seen, width, start) {
  const patch = [start]
  seen[start] = 1
  for (let at = 0; at < patch.length; at += 1) {
    const i = patch[at]
    for (const j of [i - 1, i + 1, i - width, i + width, i - width - 1, i - width + 1, i + width - 1, i + width + 1]) {
      if (mask[j] && !seen[j]) { seen[j] = 1; patch.push(j) }
    }
  }
  return patch
}

/** Compactness check and `[x, y, r]` for one blob, or null when it is a stroke rather than a dot. */
function blobDot(patch, width, side, soft) {
  if (patch.length > side * side) return null
  let [x0, x1, y0, y1, sx, sy] = [Infinity, -Infinity, Infinity, -Infinity, 0, 0]
  for (const i of patch) {
    const [x, y] = [i % width, (i / width) | 0]
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    sx += x; sy += y
  }
  const [w, h] = [x1 - x0 + 1, y1 - y0 + 1]
  // Compact: about as wide as tall, and mostly ink inside its box. A tick or a dash is a stroke.
  if (w > side || h > side || Math.max(w, h) > Math.min(w, h) * 2.4 + 1 || patch.length < w * h * 0.5) return null
  return [sx / patch.length + 0.5, sy / patch.length + 0.5, Math.sqrt(patch.length / Math.PI) + soft / 2]
}

/**
 * Dots: small, compact blobs of ink that touch nothing (the dots of a
 * stipple, an eye, a full stop). Each is [x, y, r], a circle of the blob's
 * area. As strokes they are crumbs too short to keep, and a stipple of a few
 * hundred would use up the strokes. `inside` marks their pixels.
 */
function dotsOf(mask, width, lineWidth, soft) {
  const side = Math.max(4, lineWidth * 3.2 + 2)
  const seen = new Uint8Array(mask.length)
  const found = []
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue
    const patch = collectBlob(mask, seen, width, start)
    const dot = blobDot(patch, width, side, soft)
    if (dot) found.push({ patch, dot })
  }
  if (!found.length) return { dots: [], inside: null }
  const inside = new Uint8Array(mask.length)
  for (const { patch } of found) for (const i of patch) inside[i] = 1
  return { dots: found.slice(0, MAX_DOTS).map(({ dot }) => dot.map(v => Math.round(v * 10) / 10)), inside }
}

/**
 * 0 where ink is deeper than `reach` in a patch that somewhere gets deeper
 * than `deep`, 1 elsewhere. Where lines cross at a narrow angle the ink is a
 * little deeper than a line too; only a real filled area gets `deep`.
 * Null when there is none.
 */
function deepInk(depth, width, reach, deep) {
  const away = new Uint8Array(depth.length).fill(1)
  const seen = new Uint8Array(depth.length)
  let any = false
  for (let start = 0; start < depth.length; start += 1) {
    if (seen[start] || depth[start] <= reach) continue
    const patch = [start]
    seen[start] = 1
    let deepest = 0
    for (let at = 0; at < patch.length; at += 1) {
      const i = patch[at]
      deepest = Math.max(deepest, depth[i])
      for (const j of [i - 1, i + 1, i - width, i + width]) if (depth[j] > reach && !seen[j]) { seen[j] = 1; patch.push(j) }
    }
    if (deepest <= deep) continue
    any = true
    for (const i of patch) away[i] = 0
  }
  return any ? away : null
}

/**
 * @param {{ data: ArrayLike<number>, width: number, height: number }} image RGBA bytes
 * @returns {{ width, height, lineWidth: number, strokes: { name, d, closed, length, width, box }[], moreStrokes: number }}
 *   strokes longest first, in picture pixels. `d` is an open path (closed for
 *   a ring) along the middle of the stroke: draw it with a stroke, not a fill.
 *   Filled areas of ink have no centre line: they are in `solids`, each
 *   { name, d, area, box }, an outline to paint with a fill. `fills` are the
 *   colour areas under the line work, { name, colour, d, area, box }, each
 *   reaching to the middle of the lines around it. `dots` are small
 *   round blobs of ink (a stipple's dots, an eye), each [x, y, r].
 */
/** One chain of skeleton pixels as a stroke, or null when it is a crumb, a solid, or fits to nothing. */
/**
 * The colour a line of each palette colour was drawn in. The soft greys of a
 * black line are black; the pale edge of a blue line is that blue. Every ink
 * colour is given the strongest ink colour of its own hue.
 */
function inkColours(palette, isInk, hex) {
  const tone = (rgb) => {
    const [max, min] = [Math.max(...rgb), Math.min(...rgb)]
    const grey = max - min < 36
    const [r, g, b] = rgb
    const hue = grey ? 0 : max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4
    return { grey, hue: hue * 60, strength: grey ? 255 - max : max - min }
  }
  const inks = palette.map((entry, i) => (isInk(i) ? { i, ...tone(entry.rgb) } : null)).filter(Boolean)
  const alike = (a, b) => a.grey === b.grey && (a.grey || Math.min(Math.abs(a.hue - b.hue), 360 - Math.abs(a.hue - b.hue)) <= 40)
  const out = new Map()
  for (const ink of inks) {
    const best = inks.filter(other => alike(ink, other)).sort((a, b) => b.strength - a.strength)[0]
    out.set(ink.i, hex(palette[best.i].rgb))
  }
  return out
}

function strokeOf(chain, { width, lineWidth, widthOf, drawn, depth, soft, degree, colourOf }) {
  const [first, last] = [chain[0], chain[chain.length - 1]]
  const closed = first === last && chain.length > 3
  if (chain.length < 2 || (!closed && chain.length < lineWidth)) return null
  if (widthOf(chain) > lineWidth * SOLID_WIDTH_RATIO) return null
  const points = (closed ? chain.slice(0, -1) : chain).map(i => [(i % width) + 0.5, ((i / width) | 0) + 0.5])
  const segs = fitChain(points, closed)
  if (!segs.length) return null
  const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])]
  const [x0, y0] = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys))]
  return {
    d: pathData(segs, closed),
    closed,
    colour: colourOf(chain),
    length: chain.length,
    // Its own width: a fine symbol inside a bold outline is drawn finer.
    width: Math.max(1, Math.round((widthOf(chain) + drawn) * 10) / 10),
    // Where the ink swells and thins along the stroke (a brush line, a tapering tick): its width at even steps.
    ...swellOf(chain, depth, soft),
    // Which ends meet another line (true) and which stop in the open (false): a joined end keeps its weight.
    joined: closed ? [true, true] : [degree[first] !== 1, degree[last] !== 1],
    box: { x: x0, y: y0, w: Math.ceil(Math.max(...xs)) - x0, h: Math.ceil(Math.max(...ys)) - y0 },
  }
}

export function traceCentrelines(image) {
  const { width, height } = image
  const { labels, background, palette, hex } = labelPicture(image)
  const isInk = inkLabels(palette, background)
  const mask = new Uint8Array(width * height)
  for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) mask[y * width + x] = isInk(labels[y * width + x]) ? 1 : 0
  const depth = depthOf(mask, width, height)
  const skeleton = thin(mask, width, height)
  // A stroke's width is twice the depth at its middle (less half a pixel: a line an even number of pixels wide
  // has its middle on one of two pixels); the drawing's line width is the usual one.
  const soft = softEdgeOf(image, mask, labels, palette, background, isInk, width)
  // The hard core of a stroke decides what it is (a line, a crumb, a solid); the width it is drawn at adds the
  // soft edge and the half pixel.
  const widthOf = chain => 2 * median(chain.map(i => depth[i])) - 1
  const drawn = 0.5 + soft
  let degree = null
  const strokesIn = (bones) => {
    const walked = chainsOf(bones, width)
    degree = walked.degree
    // Spurs go first, so a stroke that passes a spur's stub is joined across it.
    // A stub is the skeleton reaching into a corner: no longer than the ink is wide there. A short stroke that is
    // longer than that (a toe, an eyelash) is drawn, and is kept.
    const isStub = chain => (degree[chain[0]] === 1) !== (degree[chain[chain.length - 1]] === 1) && chain.length < 1.3 * widthOf(chain) + 1
    return joinChains(walked.chains.filter(chain => !isStub(chain)), degree, width)
  }
  const widthAmong = found => Math.max(1, median(found.filter(chain => chain.length >= 8).map(widthOf)))
  let chains = strokesIn(skeleton)
  let lineWidth = widthAmong(chains)
  // A line that runs into a filled area stops at its edge: the area is a solid, not a fat stretch of line.
  const solid = solidsOf(mask, depth, width, height, lineWidth)
  if (solid.inside) {
    for (let i = 0; i < skeleton.length; i += 1) if (solid.inside[i]) skeleton[i] = 0
    chains = strokesIn(skeleton)
    lineWidth = widthAmong(chains)
  }
  // The dots of a stipple are one texture: kept as dots, and out of the strokes' way.
  const dotted = dotsOf(mask, width, lineWidth, soft)
  if (dotted.inside) {
    for (let i = 0; i < skeleton.length; i += 1) if (dotted.inside[i]) skeleton[i] = 0
    chains = strokesIn(skeleton)
    lineWidth = widthAmong(chains)
  }
  const drawnIn = inkColours(palette, isInk, hex)
  // A stroke's colour is the one most of its middle is.
  const colourOf = (chain) => {
    const counts = new Map()
    for (const i of chain) { const c = drawnIn.get(labels[i]); if (c) counts.set(c, (counts.get(c) || 0) + 1) }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || drawnIn.values().next().value || '#1A1A1A'
  }
  // A solid's colour is the one most of it is: a navy dress stays navy beside lines drawn in black.
  const solidColour = (box) => {
    const counts = new Map()
    for (let y = box.y; y < box.y + box.h; y += 1) {
      for (let x = box.x; x < box.x + box.w; x += 1) {
        const c = solid.inside[y * width + x] ? drawnIn.get(labels[y * width + x]) : null
        if (c) counts.set(c, (counts.get(c) || 0) + 1)
      }
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || drawnIn.values().next().value || '#1A1A1A'
  }
  const strokes = chains.map(chain => strokeOf(chain, { width, lineWidth, widthOf, drawn, depth, soft, degree, colourOf })).filter(Boolean)
  strokes.sort((a, b) => b.length - a.length)
  return {
    width,
    height,
    lineWidth: Math.round((lineWidth + drawn) * 10) / 10,
    strokes: strokes.slice(0, MAX_STROKES).map((stroke, i) => ({ name: `s${i + 1}`, ...stroke })),
    moreStrokes: Math.max(0, strokes.length - MAX_STROKES),
    solids: solid.regions.map(region => ({ ...region, colour: solidColour(region.box) })),
    dots: dotted.dots,
    fills: hasAreas(palette, background, isInk) ? fillsUnderInk({ labels, palette, background, isInk, solidInside: solid.inside, width, height, lineWidth }) : [],
  }
}

/** True when the picture has colour areas besides its paper and its ink. */
const hasAreas = (palette, background, isInk) => palette.some((entry, i) => i !== background && !entry.background && !isInk(i))

/** Centre lines taken on a shrunk copy, in the full picture's pixels (k = full width / studied width). */
export function scaleCentrelines(traced, k = 1) {
  if (!(k > 0) || Math.abs(k - 1) < 1e-9) return traced
  const n = value => Math.round(value * k)
  return {
    ...traced,
    width: n(traced.width),
    height: n(traced.height),
    lineWidth: Math.round(traced.lineWidth * k * 10) / 10,
    solids: scaleTrace({ width: traced.width, height: traced.height, regions: traced.solids || [] }, k).regions,
    dots: (traced.dots || []).map(dot => dot.map(v => Math.round(v * k * 10) / 10)),
    fills: scaleTrace({ width: traced.width, height: traced.height, regions: traced.fills || [] }, k).regions,
    strokes: traced.strokes.map(stroke => ({
      ...stroke,
      length: n(stroke.length),
      width: Math.round(stroke.width * k * 10) / 10,
      ...(stroke.widths ? { widths: stroke.widths.map(w => Math.round(w * k * 10) / 10) } : {}),
      box: { x: n(stroke.box.x), y: n(stroke.box.y), w: n(stroke.box.w), h: n(stroke.box.h) },
      d: stroke.d.replace(/-?\d+(?:\.\d+)?/g, value => fix(Number(value) * k)),
    })),
  }
}

/** The centre lines as one SVG, drawn at the measured width with round ends. */
export function centrelinesToSvg(traced, { colour = '#1A1A1A', strokeWidth = traced.lineWidth } = {}) {
  const paths = traced.strokes.map(stroke => `<path id="${stroke.name}" d="${stroke.d}"/>`)
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${traced.width}" height="${traced.height}" viewBox="0 0 ${traced.width} ${traced.height}" fill="none" stroke="${colour}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">`,
    ...paths,
    '</svg>',
  ].join('\n')
}
