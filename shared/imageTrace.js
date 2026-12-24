/**
 * Trace a flat picture into clean outlines: one smooth, closed path per patch
 * of colour, holes included.
 *
 * measureImage() tells Em what a picture is made of; this gives her the
 * shapes themselves for the parts no construction describes (an ink drawing,
 * a hand-cut silhouette). She loads them in the kit as shapes, names them,
 * and mirrors, offsets, recolours or rebuilds from there.
 *
 * Each patch's edge is walked along the cracks between pixels, so two patches
 * that touch share one edge exactly, then refitted (shared/curveFit.js) into
 * the few curves and corners a person would draw. Pure: pixels in, data out.
 */
import { blendShare, colourDistance, labelPicture } from './imageMeasure.js'
import { refitRing } from './curveFit.js'

const MIN_REGION_SHARE = 0.00002
const MIN_HOLE_AREA = 6
const MAX_REGIONS = 600
const FIT_TOLERANCE = 0.9 // px: a pixel staircase is at most half a pixel from the true edge
const CORNER_REACH = 4.5 // px looked along the edge on each side to judge a corner
const CORNER_DEG = 42

const fix = value => String(Math.round(value * 100) / 100)
const xy = point => `${fix(point[0])} ${fix(point[1])}`

const SPECK_SHARE = 0.003 // a patch smaller than this share of the picture may be noise
const SPECK_DISTANCE = 60 // …when its colour is this close to what surrounds it
const FRINGE_THICKNESS = 3.2 // px: a soft edge between two colours is a thin band

/** Every connected patch of one colour, background included, with the labels it borders. */
function allPatches(labels, width, height) {
  const seen = new Uint8Array(labels.length)
  const patches = []
  for (let start = 0; start < labels.length; start += 1) {
    if (seen[start]) continue
    const patch = { label: labels[start], pixels: [], border: 0, around: new Map() }
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const i = stack.pop()
      const [x, y] = [i % width, (i / width) | 0]
      patch.pixels.push(i)
      for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
        if (next < 0) continue
        if (labels[next] !== patch.label) { patch.border += 1; patch.around.set(labels[next], (patch.around.get(labels[next]) || 0) + 1); continue }
        if (!seen[next]) { seen[next] = 1; stack.push(next) }
      }
    }
    patches.push(patch)
  }
  return patches
}

/** The label a noise patch should become, or null when it is a real part of the picture. */
function absorbInto(patch, palette, pixelCount) {
  const around = [...patch.around.entries()].sort((a, b) => b[1] - a[1]).map(entry => entry[0])
  if (!around.length) return null
  const colour = palette[patch.label].rgb
  const [first, second] = around
  // A speck barely different from what surrounds it: compression noise.
  if (patch.pixels.length / pixelCount < SPECK_SHARE && colourDistance(colour, palette[first].rgb) < SPECK_DISTANCE) return first
  // A thin band whose colour is a mix of its two neighbours: the soft edge between them.
  const thickness = (2 * patch.pixels.length) / (patch.border || 1)
  if (second == null || thickness >= FRINGE_THICKNESS) return null
  const t = blendShare(colour, palette[first].rgb, palette[second].rgb)
  if (t == null || t < 0.1 || t > 0.9) return null
  return t < 0.5 ? first : second
}

/** Fold compression specks and soft-edge bands into the colours they belong to. Two passes settle nested noise. */
function cleanLabels(labels, palette, width, height) {
  for (let pass = 0; pass < 2; pass += 1) {
    let changed = 0
    for (const patch of allPatches(labels, width, height)) {
      const into = absorbInto(patch, palette, labels.length)
      if (into == null) continue
      for (const i of patch.pixels) labels[i] = into
      changed += 1
    }
    if (!changed) break
  }
}

/** Give every connected patch of one non-background colour its own id (1-based); 0 is background or a speck. */
/** Number every pixel of the patch of one colour that holds `start`, and measure it. */
function floodPatch(labels, ids, stack, start, id, width, height) {
  const patch = { id, label: labels[start], area: 0, minX: width, minY: height, maxX: 0, maxY: 0, pixels: [] }
  ids[start] = id
  stack.push(start)
  while (stack.length) {
    const i = stack.pop()
    const [x, y] = [i % width, (i / width) | 0]
    patch.area += 1
    patch.pixels.push(i)
    patch.minX = Math.min(patch.minX, x)
    patch.maxX = Math.max(patch.maxX, x)
    patch.minY = Math.min(patch.minY, y)
    patch.maxY = Math.max(patch.maxY, y)
    for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
      if (next >= 0 && !ids[next] && labels[next] === patch.label) { ids[next] = id; stack.push(next) }
    }
  }
  return patch
}

function numberPatches(labels, width, height, background, minArea) {
  const ids = new Int32Array(width * height)
  const patches = []
  const stack = []
  for (let start = 0; start < labels.length; start += 1) {
    if (ids[start] || labels[start] === background) continue
    patches.push(floodPatch(labels, ids, stack, start, patches.length + 1, width, height))
  }
  for (const patch of patches) if (patch.area < minArea) { for (const i of patch.pixels) ids[i] = 0; patch.dropped = true }
  return { ids, patches: patches.filter(patch => !patch.dropped) }
}

/**
 * The cracks around one patch as directed edges, the patch always on the
 * right-hand side of travel, keyed by the lattice vertex they leave.
 */
function cracksOf(patch, ids, width, height) {
  const stride = width + 1
  const from = new Map()
  const addEdge = (ax, ay, bx, by) => {
    const key = ay * stride + ax
    const list = from.get(key)
    if (list) list.push(by * stride + bx)
    else from.set(key, [by * stride + bx])
  }
  const inside = (x, y) => x >= 0 && y >= 0 && x < width && y < height && ids[y * width + x] === patch.id
  for (const i of patch.pixels) {
    const [x, y] = [i % width, (i / width) | 0]
    if (!inside(x, y - 1)) addEdge(x, y, x + 1, y)
    if (!inside(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1)
    if (!inside(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1)
    if (!inside(x - 1, y)) addEdge(x, y + 1, x, y)
  }
  return { from, stride }
}

/** Follow the cracks into closed loops. Where two loops touch at a vertex, turn right first, so each stays its own loop. */
function loopsOf({ from, stride }) {
  const loops = []
  const point = key => [key % stride, (key / stride) | 0]
  const takeNext = (at, cameFrom) => {
    const options = from.get(at)
    if (!options || !options.length) return null
    if (options.length === 1) return options.pop()
    const [a, b] = [point(cameFrom), point(at)]
    const heading = [b[0] - a[0], b[1] - a[1]]
    // Screen coordinates: a right turn has a positive cross product.
    const rank = (key) => {
      const [x, y] = point(key)
      const [dx, dy] = [x - b[0], y - b[1]]
      return heading[0] * dy - heading[1] * dx
    }
    let best = 0
    for (let k = 1; k < options.length; k += 1) if (rank(options[k]) > rank(options[best])) best = k
    return options.splice(best, 1)[0]
  }
  for (const [start, list] of from) {
    while (list.length) {
      const loop = [start]
      let [previous, at] = [start, list.pop()]
      while (at !== start && at != null) {
        loop.push(at)
        const next = takeNext(at, previous)
        previous = at
        at = next
      }
      if (at === start && loop.length >= 4) loops.push(loop.map(point))
    }
  }
  return loops
}

const areaOf = ring => ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0) / 2

/** The midpoints of a loop's cracks: a staircase becomes the slanted line it stands for. */
const midpoints = loop => loop.map((p, i) => {
  const q = loop[(i + 1) % loop.length]
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
})

function pathData(subpaths) {
  return subpaths.map((sub) => {
    const steps = sub.segs.map(seg => (seg.c1 ? `C${xy(seg.c1)} ${xy(seg.c2)} ${xy(seg.b)}` : `L${xy(seg.b)}`))
    // Z draws the last straight edge back to the start.
    if (!sub.segs[sub.segs.length - 1].c1) steps.pop()
    return `M${xy(sub.segs[0].a)} ${steps.join(' ')} Z`
  }).join(' ')
}

function traceLoop(loop) {
  // A box of pixels is its four corners exactly; anything else is fitted through the crack midpoints.
  if (loop.length === 4 || isAxisBox(loop)) return { closed: true, segs: cornersOnly(loop) }
  return refitRing(midpoints(loop), { tol: FIT_TOLERANCE, reach: CORNER_REACH, cornerDeg: CORNER_DEG })
}

function cornersOnly(loop) {
  const corners = loop.filter((p, i) => {
    const [a, b] = [loop[(i + loop.length - 1) % loop.length], loop[(i + 1) % loop.length]]
    return (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]) !== 0
  })
  return corners.map((p, i) => ({ a: p, b: corners[(i + 1) % corners.length] }))
}

const isAxisBox = (loop) => cornersOnly(loop).length === 4

/**
 * @param {{ data: ArrayLike<number>, width: number, height: number }} image RGBA bytes
 * @returns {{ width, height, background: string, regions: { name, colour, area, box, d }[], moreRegions: number }}
 *   regions largest first. `d` is path data in picture pixels (y down): the
 *   patch's outline, then its holes wound the other way, so it fills as drawn.
 */
export function traceImage(image) {
  const { width, height } = image
  const { labels, palette, background, hex } = labelPicture(image)
  cleanLabels(labels, palette, width, height)
  const minArea = Math.max(5, Math.round(width * height * MIN_REGION_SHARE))
  const { ids, patches } = numberPatches(labels, width, height, background, minArea)
  patches.sort((a, b) => b.area - a.area)
  const regions = []
  for (const patch of patches.slice(0, MAX_REGIONS)) {
    const loops = loopsOf(cracksOf(patch, ids, width, height))
    if (!loops.length) continue
    // The outline is the loop with the largest area; smaller loops are holes, kept when big enough to see.
    const sized = loops.map(loop => ({ loop, area: Math.abs(areaOf(loop)) })).sort((a, b) => b.area - a.area)
    const subpaths = sized.filter((entry, i) => i === 0 || entry.area >= MIN_HOLE_AREA).map(entry => traceLoop(entry.loop)).filter(Boolean)
    if (!subpaths.length) continue
    regions.push({
      name: `r${regions.length + 1}`,
      colour: hex(palette[patch.label].rgb),
      area: patch.area,
      box: { x: patch.minX, y: patch.minY, w: patch.maxX - patch.minX + 1, h: patch.maxY - patch.minY + 1 },
      d: pathData(subpaths),
    })
  }
  return { width, height, background: hex(palette[background].rgb), regions, moreRegions: Math.max(0, patches.length - MAX_REGIONS) }
}

/** A trace taken on a shrunk copy, in the full picture's pixels (k = full width / studied width). */
export function scaleTrace(traced, k = 1) {
  if (!(k > 0) || Math.abs(k - 1) < 1e-9) return traced
  const n = value => Math.round(value * k)
  return {
    ...traced,
    width: n(traced.width),
    height: n(traced.height),
    regions: traced.regions.map(region => ({
      ...region,
      area: Math.round(region.area * k * k),
      box: { x: n(region.box.x), y: n(region.box.y), w: n(region.box.w), h: n(region.box.h) },
      d: region.d.replace(/-?\d+(?:\.\d+)?/g, value => fix(Number(value) * k)),
    })),
  }
}

/** The trace as one SVG, a path per patch, largest first so small patches paint on top. */
export function traceToSvg(traced) {
  const paths = traced.regions.map(region => `<path id="${region.name}" d="${region.d}" fill="${region.colour}"/>`)
  return [`<svg xmlns="http://www.w3.org/2000/svg" width="${traced.width}" height="${traced.height}" viewBox="0 0 ${traced.width} ${traced.height}">`, ...paths, '</svg>'].join('\n')
}
