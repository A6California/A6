/**
 * Measure a flat picture so it can be rebuilt as shapes, and score a rebuild
 * against it.
 *
 * A model sees that a mark is "four circles joined by necks", but reads their
 * coordinates off a picture ten percent wrong. measureImage() gives it the
 * numbers: the colours, and for every colour region its box, centre, a circle
 * fit when it is round, and its outline as a few points. compareImages() then
 * says how close a redraw is and where it misses, so the next round fixes the
 * right thing.
 *
 * Pure: pixels in (RGBA bytes, width, height), plain data out. No DOM, no
 * deps, so it runs in the runtime, in the window and under test alike.
 */

const BUCKET_BITS = 4 // 16 levels a channel when counting colours
const MERGE_DISTANCE = 24 // colours closer than this are one colour (antialiasing, JPEG noise)
const MIN_COLOUR_SHARE = 0.002
const ACCENT_SHARE = 0.0003 // a spot of colour this small is still kept when it is vivid and unlike the rest
const ACCENT_VIVID = 60 // its strongest and weakest channel are at least this far apart: a colour, not a grey
const ACCENT_APART = 70 // and it is at least this far from every commoner colour
const MAX_ACCENTS = 3
const ACCENT_NEAR = 40 // a pixel further than this from an accent is not that accent
const TINT_DISTANCE = 12 // two big flat areas this far apart are two tints (a white dog on cream paper), not noise in one
const TINT_SHARE = 0.012 // "big": each covers at least this much of the picture
const AREA_SHARE = 0.3 // a colour whose pixels mostly have their own colour around them is an area, not a soft edge
const MAX_COLOURS = 12
const FRINGE_MAX_SHARE = 0.04 // a soft-edge colour is never a big part of the picture
const FRINGE_OFF_LINE = 30 // how far from the straight mix of two colours still counts as their mix
const MIN_REGION_SHARE = 0.0003
const MAX_REGIONS = 40
const MAX_OUTLINE_POINTS = 40
const ROUND_SPREAD = 0.05 // a circle's edge stays within 5% of its mean radius
const INK_DISTANCE = 60 // further than this from the background is ink

const hex = ([r, g, b]) => `#${[r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`
export const colourDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const round1 = value => Math.round(value * 10) / 10

// ── Colours ────────────────────────────────────────────────────────────────

/** Pixel i's colour as it looks on white: transparent pixels read as paper. */
function pixelAt(data, i) {
  const alpha = data[i * 4 + 3] / 255
  return [0, 1, 2].map(c => data[i * 4 + c] * alpha + 255 * (1 - alpha))
}

function countBuckets(data, count) {
  const buckets = new Map()
  const shift = 8 - BUCKET_BITS
  for (let i = 0; i < count; i += 1) {
    const [r, g, b] = pixelAt(data, i)
    const key = ((r >> shift) << (2 * BUCKET_BITS)) | ((g >> shift) << BUCKET_BITS) | (b >> shift)
    const bucket = buckets.get(key) || { n: 0, sum: [0, 0, 0] }
    bucket.n += 1
    bucket.sum[0] += r; bucket.sum[1] += g; bucket.sum[2] += b
    buckets.set(key, bucket)
  }
  return [...buckets.values()].map(b => ({ n: b.n, rgb: b.sum.map(v => v / b.n) })).sort((a, b) => b.n - a.n)
}

/** The picture's few real colours, most used first: near-identical buckets merged into the commonest. */
function paletteOf(data, count, width, height) {
  const palette = []
  const bigTint = (colour, bucket) => bucket.n / count >= TINT_SHARE && colour.first / count >= TINT_SHARE && colourDistance(colour.rgb, bucket.rgb) >= TINT_DISTANCE
  for (const bucket of countBuckets(data, count)) {
    const home = palette.find(colour => colourDistance(colour.rgb, bucket.rgb) < MERGE_DISTANCE && !bigTint(colour, bucket))
    if (home) home.n += bucket.n
    else palette.push({ n: bucket.n, first: bucket.n, rgb: bucket.rgb })
  }
  const kept = palette.filter(colour => colour.n / count >= MIN_COLOUR_SHARE).sort((a, b) => b.n - a.n).slice(0, MAX_COLOURS)
  kept.push(...accentsOf(palette, kept, data, count, width, height))
  return kept.filter((colour) => {
    if (colour.accent || !isFringe(colour, kept, count)) return true
    // A mix of two commoner colours that still forms areas is a real tint, but its stray pixels along edges are not.
    colour.soft = standsAsArea(colour, data, width, height)
    return colour.soft
  })
}

/**
 * A small spot of a colour of its own (the red of a cheek, a button, a light)
 * is too little of the picture to count as one of its colours, and still one
 * the eye goes to. It is kept when it is vivid, unlike every commoner colour,
 * and lies in spots, not scattered as noise does. Never in a picture that
 * already has its fill of colours.
 */
function accentsOf(palette, kept, data, count, width, height) {
  const room = Math.min(MAX_ACCENTS, MAX_COLOURS - 1 - kept.length)
  if (room <= 0) return []
  const vivid = rgb => Math.max(...rgb) - Math.min(...rgb) >= ACCENT_VIVID
  return palette
    .filter(colour => colour.n / count < MIN_COLOUR_SHARE && colour.n / count >= ACCENT_SHARE && vivid(colour.rgb))
    .filter(colour => kept.every(other => colourDistance(other.rgb, colour.rgb) >= ACCENT_APART))
    .sort((a, b) => b.n - a.n)
    .slice(0, room)
    .filter(colour => standsAsArea(colour, data, width, height))
    .map(colour => Object.assign(colour, { accent: true }))
}

/**
 * A soft colour's pixels count only where they form an area: one that has
 * another colour two pixels away is a soft edge, and goes to the nearest of
 * the other colours.
 */
function settleSoftColours(labels, palette, data, width, height) {
  const soft = new Set(palette.map((colour, i) => (colour.soft ? i : -1)).filter(i => i >= 0))
  if (!soft.size) return
  const firm = palette.map((colour, i) => ({ colour, i })).filter(entry => !entry.colour.soft)
  const before = Uint8Array.from(labels)
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? -1 : before[y * width + x])
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const label = before[y * width + x]
      if (!soft.has(label)) continue
      if (at(x - 2, y) === label && at(x + 2, y) === label && at(x, y - 2) === label && at(x, y + 2) === label) continue
      const rgb = pixelAt(data, y * width + x)
      labels[y * width + x] = firm.reduce((best, entry) => (colourDistance(entry.colour.rgb, rgb) < colourDistance(best.colour.rgb, rgb) ? entry : best)).i
    }
  }
}

/**
 * A soft edge is a band a pixel or two wide; a pale tint (a pigeon's blue, a
 * streak of light on a slat) is an area. True when most of this colour's
 * pixels have the same colour two pixels away on every side.
 */
function standsAsArea(colour, data, width, height) {
  if (!(width > 4) || !(height > 4)) return false
  const near = i => colourDistance(pixelAt(data, i), colour.rgb) < MERGE_DISTANCE / 2
  let [mine, deep] = [0, 0]
  for (let y = 2; y < height - 2; y += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      const i = y * width + x
      if (!near(i)) continue
      mine += 1
      if (near(i - 2) && near(i + 2) && near(i - 2 * width) && near(i + 2 * width)) deep += 1
    }
  }
  return mine > 0 && deep / mine >= AREA_SHARE
}

/** Where `rgb` sits between a and b (0 to 1) when it lies on the line between them, else null. */
export function blendShare(rgb, a, b) {
  const span = [0, 1, 2].map(c => b[c] - a[c])
  const length2 = span.reduce((sum, v) => sum + v * v, 0)
  if (length2 < MERGE_DISTANCE * MERGE_DISTANCE) return null
  const t = [0, 1, 2].reduce((sum, c) => sum + (rgb[c] - a[c]) * span[c], 0) / length2
  const onLine = [0, 1, 2].map(c => a[c] + span[c] * t)
  return colourDistance(rgb, onLine) < FRINGE_OFF_LINE ? t : null
}

/**
 * A rare colour that is a mix of two much commoner ones is the soft edge
 * between them, not a colour of the picture. Its pixels go to whichever of
 * the two is nearer, which puts the edge where the eye sees it.
 */
function isFringe(colour, palette, count) {
  if (colour.n / count > FRINGE_MAX_SHARE) return false
  const bigger = palette.filter(other => other !== colour && other.n > colour.n * 3)
  return bigger.some((a, i) => bigger.slice(i + 1).some((b) => {
    const t = blendShare(colour.rgb, a.rgb, b.rgb)
    return t != null && t > 0.12 && t < 0.88
  }))
}

function nearestColour(palette, rgb) {
  let [best, bestDistance] = [0, Infinity]
  palette.forEach((colour, index) => {
    const distance = colourDistance(colour.rgb, rgb)
    // Only its own pixels are an accent's: a grey line is no nearer a cheek's red than it is anything else.
    if (colour.accent && distance > ACCENT_NEAR) return
    if (distance < bestDistance) [best, bestDistance] = [index, distance]
  })
  return best
}

const DARK_INK = 70 // a colour no lighter than this is drawing ink

const DARK_AREA_APART = 45 // RGB distance from the ink colour at which a dark colour is its own colour, not ink

/**
 * Which colours are the line work. In a drawing with coloured fills under a
 * dark line, only the dark line is: the fills are areas. With no dark colour
 * among several, or one colour only, all of it is ink.
 * @returns {(label: number) => boolean}
 */
export function inkLabels(palette, background) {
  const light = rgb => (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000
  const others = palette.map((entry, i) => i).filter(i => i !== background && !palette[i].background)
  const dark = others.filter(i => light(palette[i].rgb) <= DARK_INK)
  // A lighter colour that is only ever thin (a pencil line, the soft edge of a pen line) is line work too, not an area.
  // It must be well on the way from the paper to the ink: a pale tint between a stipple's dots is paper showing.
  const paper = light(palette[background].rgb)
  const inkLight = Math.min(...dark.map(i => light(palette[i].rgb)))
  const isPencil = i => palette[i].thin && light(palette[i].rgb) <= paper - (paper - inkLight) * 0.3
  // A dark colour that is not the ink's own, and lies in areas rather than lines, is a dark filled shape
  // (a navy dress, a charcoal jacket) with the ink's lines drawn on it: an area, so those lines stay lines.
  const inkAt = dark.find(i => light(palette[i].rgb) === inkLight)
  const apart = i => Math.hypot(...palette[i].rgb.map((v, k) => v - palette[inkAt].rgb[k])) > DARK_AREA_APART
  const isDarkArea = i => i !== inkAt && !palette[i].thin && apart(i)
  const drawn = dark.length ? others.filter(i => (dark.includes(i) && !isDarkArea(i)) || isPencil(i)) : others
  const ink = new Set(drawn.length < others.length ? drawn : others)
  // A small spot of colour of its own (a cheek, a button) is a thing in the picture, never the pen it was drawn with.
  if (ink.size > 1) for (const i of others) if (palette[i].accent) ink.delete(i)
  return label => ink.has(label)
}

/** The colour most of the picture's border is: the paper. */
function backgroundIndex(labels, width, height, paletteSize) {
  const counts = new Array(paletteSize).fill(0)
  for (let x = 0; x < width; x += 1) { counts[labels[x]] += 1; counts[labels[(height - 1) * width + x]] += 1 }
  for (let y = 0; y < height; y += 1) { counts[labels[y * width]] += 1; counts[labels[y * width + width - 1]] += 1 }
  return counts.indexOf(Math.max(...counts))
}

// ── Regions ────────────────────────────────────────────────────────────────

/** Flood one connected patch of a colour; returns its pixels' stats and marks them seen. */
function floodRegion(labels, seen, width, height, start) {
  const label = labels[start]
  const stack = [start]
  seen[start] = 1
  const region = { label, area: 0, edgePixels: 0, minX: width, minY: height, maxX: 0, maxY: 0, sumX: 0, sumY: 0, start }
  while (stack.length) {
    const i = stack.pop()
    const [x, y] = [i % width, Math.floor(i / width)]
    region.area += 1
    region.sumX += x; region.sumY += y
    region.minX = Math.min(region.minX, x); region.maxX = Math.max(region.maxX, x)
    region.minY = Math.min(region.minY, y); region.maxY = Math.max(region.maxY, y)
    let onEdge = false
    for (const next of [x > 0 && i - 1, x < width - 1 && i + 1, y > 0 && i - width, y < height - 1 && i + width]) {
      if (next === false || labels[next] !== label) { onEdge = true; continue }
      if (!seen[next]) { seen[next] = 1; stack.push(next) }
    }
    // Edge pixels count both sides of a line and the rim of every hole.
    if (onEdge) region.edgePixels += 1
  }
  return region
}

const STEP_X = [1, 1, 0, -1, -1, -1, 0, 1]
const STEP_Y = [0, 1, 1, 1, 0, -1, -1, -1]

/** Walk the outer edge of the patch that contains `start` (its top-left pixel), clockwise. */
function traceOutline(inRegion, width, height, start) {
  const points = []
  let [x, y] = [start % width, Math.floor(start / width)]
  const [x0, y0] = [x, y]
  let from = 4 // we arrived moving right, so look back to the left first
  const limit = width * height * 4
  for (let guard = 0; guard < limit; guard += 1) {
    points.push([x, y])
    let moved = false
    for (let turn = 1; turn <= 8; turn += 1) {
      const dir = (from + turn) % 8
      const [nx, ny] = [x + STEP_X[dir], y + STEP_Y[dir]]
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || !inRegion(ny * width + nx)) continue
      x = nx; y = ny
      from = (dir + 4) % 8
      moved = true
      break
    }
    if (!moved || (x === x0 && y === y0)) break
  }
  return points
}

function farthestFromChord(points, from, to) {
  const [a, b] = [points[from], points[to]]
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const length = Math.hypot(dx, dy) || 1
  let [worst, at] = [0, -1]
  for (let i = from + 1; i < to; i += 1) {
    const off = Math.abs((points[i][0] - a[0]) * dy - (points[i][1] - a[1]) * dx) / length
    if (off > worst) [worst, at] = [off, i]
  }
  return { worst, at }
}

/** Douglas-Peucker: the fewest points that stay within `tolerance` of the walk. */
function simplify(points, tolerance) {
  const keep = new Set([0, points.length - 1])
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [from, to] = stack.pop()
    const { worst, at } = farthestFromChord(points, from, to)
    if (at < 0 || worst <= tolerance) continue
    keep.add(at)
    stack.push([from, at], [at, to])
  }
  return [...keep].sort((a, b) => a - b).map(i => points[i])
}

function outlineOf(edge, diagonal) {
  // Split the closed walk at its farthest point so the simplifier has two open runs.
  let far = 0
  edge.forEach((p, i) => { if (Math.hypot(p[0] - edge[0][0], p[1] - edge[0][1]) > Math.hypot(edge[far][0] - edge[0][0], edge[far][1] - edge[0][1])) far = i })
  for (let tolerance = Math.max(1, diagonal * 0.004); ; tolerance *= 1.5) {
    const outline = [...simplify(edge.slice(0, far + 1), tolerance), ...simplify(edge.slice(far), tolerance).slice(1, -1)]
    if (outline.length <= MAX_OUTLINE_POINTS) return outline
  }
}

/** A circle when the edge keeps one distance from the centre and the patch fills it. */
function circleFit(region, edge) {
  const [cx, cy] = [region.sumX / region.area, region.sumY / region.area]
  const radii = edge.map(p => Math.hypot(p[0] - cx, p[1] - cy))
  const mean = radii.reduce((sum, r) => sum + r, 0) / radii.length
  const spread = Math.sqrt(radii.reduce((sum, r) => sum + (r - mean) ** 2, 0) / radii.length) / (mean || 1)
  const filled = region.area / (Math.PI * mean * mean)
  return spread <= ROUND_SPREAD && filled > 0.9 && filled < 1.1 ? { r: round1(mean + 0.5) } : null
}

function describeRegion(region, labels, width, height, palette, diagonal) {
  const edge = traceOutline(i => labels[i] === region.label, width, height, region.start)
  const [w, h] = [region.maxX - region.minX + 1, region.maxY - region.minY + 1]
  const circle = edge.length >= 12 ? circleFit(region, edge) : null
  return {
    colour: hex(palette[region.label].rgb),
    area: region.area,
    box: { x: region.minX, y: region.minY, w, h },
    centre: [round1(region.sumX / region.area + 0.5), round1(region.sumY / region.area + 0.5)],
    // How much of its box the patch covers: low means line work or a ring, not a solid.
    fill: Math.round((region.area / (w * h)) * 100) / 100,
    // Line work: its ink area over half its edge length is how wide the line is.
    ...(region.area / (w * h) < 0.45 && region.edgePixels > 20 ? { lineWidth: round1((2 * region.area) / region.edgePixels) } : {}),
    ...(circle ? { circle } : { outline: outlineOf(edge, diagonal) }),
  }
}

// ── A photograph of ink on paper ───────────────────────────────────────────

const GREY_CHROMA = 28 // a pixel whose channels differ by less than this has no colour to speak of
const GREY_SHARE = 0.97
const PHOTO_COLOURS = 5 // flat artwork has a few greys; paper grain and shading make many
const MIN_INK_CONTRAST = 14
const FAINT_SHARE = 0.35 // ink this fraction as strong still counts where it joins stronger ink

function isGreyPicture(data, count) {
  let grey = 0
  for (let i = 0; i < count; i += 1) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]
    if (Math.max(r, g, b) - Math.min(r, g, b) < GREY_CHROMA) grey += 1
  }
  return grey / count >= GREY_SHARE
}

/** Flat artwork is the same from one pixel to the next almost everywhere; a photographed surface never is. */
function hasGrain(data, width, height) {
  const steps = new Array(256).fill(0)
  let total = 0
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x + 1 < width; x += 2) {
      const i = (y * width + x) * 4
      steps[Math.abs(data[i + 1] - data[i + 5])] += 1
      total += 1
    }
  }
  let [seen, median] = [0, 0]
  while (median < 255 && seen + steps[median] < total / 2) { seen += steps[median]; median += 1 }
  return median >= 2
}

/** The mean of each pixel's square neighbourhood of the given radius, by summed-area table. */
function boxMean(values, width, height, radius) {
  const stride = width + 1
  const sums = new Float64Array(stride * (height + 1))
  for (let y = 0; y < height; y += 1) {
    let row = 0
    for (let x = 0; x < width; x += 1) {
      row += values[y * width + x]
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row
    }
  }
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const [y0, y1] = [Math.max(0, y - radius), Math.min(height, y + radius + 1)]
    for (let x = 0; x < width; x += 1) {
      const [x0, x1] = [Math.max(0, x - radius), Math.min(width, x + radius + 1)]
      out[y * width + x] = (sums[y1 * stride + x1] - sums[y0 * stride + x1] - sums[y1 * stride + x0] + sums[y0 * stride + x0]) / ((y1 - y0) * (x1 - x0))
    }
  }
  return out
}

/** Otsu's threshold: the level that best splits a 0..255 histogram into two groups. */
function splitLevel(histogram, total) {
  let sumAll = 0
  for (let i = 0; i < 256; i += 1) sumAll += i * histogram[i]
  let [sumBelow, below, best, level] = [0, 0, -1, 128]
  for (let i = 0; i < 256; i += 1) {
    below += histogram[i]
    if (!below || below === total) continue
    sumBelow += i * histogram[i]
    const [meanBelow, meanAbove] = [sumBelow / below, (sumAll - sumBelow) / (total - below)]
    const spread = below * (total - below) * (meanBelow - meanAbove) ** 2
    if (spread > best) [best, level] = [spread, i]
  }
  return level
}

/** Grow the ink outward through pixels that pass the fainter test, starting from every pixel already ink. */
function followFaintInk(labels, isFaint, width, height) {
  const stack = []
  for (let i = 0; i < labels.length; i += 1) if (labels[i]) stack.push(i)
  while (stack.length) {
    const i = stack.pop()
    const [x, y] = [i % width, (i / width) | 0]
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const [nx, ny] = [x + dx, y + dy]
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const next = ny * width + nx
        if (!labels[next] && isFaint(next)) { labels[next] = 1; stack.push(next) }
      }
    }
  }
}

/**
 * Ink and paper told apart in a photograph: a stamp on textured stock, a pen
 * drawing under uneven light. Colour clustering shatters such a picture into
 * a dozen greys. Here each pixel is judged against the paper around it (a
 * wide local mean), so shading and grain drop out and a line stays whole.
 * Pixels that are simply very dark count too, so a solid black area wider
 * than the neighbourhood does not come out hollow.
 */
function inkOnPaper({ data, width, height }) {
  const count = width * height
  const grey = new Float32Array(count)
  for (let i = 0; i < count; i += 1) { const [r, g, b] = pixelAt(data, i); grey[i] = 0.299 * r + 0.587 * g + 0.114 * b }
  const soft = boxMean(grey, width, height, 1)
  const paper = boxMean(grey, width, height, Math.max(6, Math.round(Math.max(width, height) / 28)))
  const contrastHistogram = new Array(256).fill(0)
  const greyHistogram = new Array(256).fill(0)
  for (let i = 0; i < count; i += 1) {
    contrastHistogram[Math.max(0, Math.min(255, Math.round(paper[i] - soft[i])))] += 1
    greyHistogram[Math.round(soft[i])] += 1
  }
  // Most pixels are paper with no contrast at all: split only among the ones that have some.
  for (let i = 0; i < MIN_INK_CONTRAST; i += 1) contrastHistogram[i] = 0
  const withContrast = contrastHistogram.reduce((sum, n) => sum + n, 0)
  const lineLevel = Math.max(MIN_INK_CONTRAST, splitLevel(contrastHistogram, withContrast) * 0.8)
  const darkLevel = splitLevel(greyHistogram, count) * 0.7
  const labels = new Uint8Array(count)
  for (let i = 0; i < count; i += 1) labels[i] = paper[i] - soft[i] > lineLevel || soft[i] < darkLevel ? 1 : 0
  // A line that catches the light photographs pale. Follow fainter ink for as long as it joins ink already found.
  followFaintInk(labels, i => paper[i] - soft[i] > Math.max(MIN_INK_CONTRAST * 0.6, lineLevel * FAINT_SHARE), width, height)
  const sums = [[0, 0, 0, 0], [0, 0, 0, 0]]
  for (let i = 0; i < count; i += 1) {
    const ink = labels[i]
    const rgb = pixelAt(data, i)
    sums[ink][0] += rgb[0]; sums[ink][1] += rgb[1]; sums[ink][2] += rgb[2]; sums[ink][3] += 1
  }
  const palette = sums.map(sum => ({ n: sum[3], rgb: sum[3] ? [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]] : [0, 0, 0] }))
  // Ink photographs grey; it was black. Say so, so a redraw starts from the right colour.
  palette[1].rgb = palette[1].rgb.map(v => Math.min(v, 40))
  return { palette, labels, background: 0, hex, inkOnPaper: true }
}

/**
 * Every pixel given the picture colour it belongs to.
 * @returns {{ palette: {n, rgb}[], labels: Uint8Array, background: number, hex: Function }}
 *   labels index into palette; background is the paper's index.
 */
export function labelPicture({ data, width, height }) {
  const count = width * height
  const palette = paletteOf(data, count, width, height)
  // No colour, and many greys or a grainy surface: a photograph of ink on paper, which clustering would shatter.
  if (isGreyPicture(data, count) && (palette.length > PHOTO_COLOURS || hasGrain(data, width, height))) return inkOnPaper({ data, width, height })
  const labels = new Uint8Array(count)
  for (let i = 0; i < count; i += 1) labels[i] = nearestColour(palette, pixelAt(data, i))
  settleSoftColours(labels, palette, data, width, height)
  const background = backgroundIndex(labels, width, height, palette.length)
  // A grey-and-white checkerboard behind the art is a picture of "transparent", not part of the drawing.
  const tile = checkerColour(labels, palette, background, width, height)
  if (tile >= 0) {
    for (let i = 0; i < count; i += 1) if (labels[i] === tile) labels[i] = background
    palette[tile].background = true
  }
  markThinColours(labels, palette, background, width, height)
  return { palette, labels, background, hex }
}

const THIN_RUN = 7 // px: a run of one colour shorter than this, across or down, is a line's width
const THIN_SHARE = 0.85 // a colour this much made of such runs is line work

/**
 * Marks the colours that are thin wherever they are (`thin: true`): nearly
 * every pixel sits in a short run across or down. A grey pencil line is such
 * a colour; a grey shadow is not.
 */
function markThinColours(labels, palette, background, width, height) {
  const [thin, all] = [new Float64Array(palette.length), new Float64Array(palette.length)]
  const run = (i, step, limit) => {
    let n = 1
    for (let j = i - step, k = 0; k < limit && j >= 0 && labels[j] === labels[i]; j -= step, k += 1) n += 1
    for (let j = i + step, k = 0; k < limit && j < labels.length && labels[j] === labels[i]; j += step, k += 1) n += 1
    return n
  }
  // Every third pixel is plenty to judge a colour by.
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1 + (y % 3); x < width - 1; x += 3) {
      const i = y * width + x
      if (labels[i] === background) continue
      all[labels[i]] += 1
      if (run(i, 1, THIN_RUN) < THIN_RUN || run(i, width, THIN_RUN) < THIN_RUN) thin[labels[i]] += 1
    }
  }
  palette.forEach((entry, i) => { if (i !== background && all[i] >= 12 && thin[i] >= all[i] * THIN_SHARE) entry.thin = true })
}

const CHECKER_LIGHT = 185 // both tile colours are light neutrals
const CHECKER_RUNS = 2 // this many equal runs in a row, across and down, make a checkerboard
const CHECKER_SHARE = 0.08 // and the tile colour covers at least this much of the picture

const isLightNeutral = rgb => Math.min(...rgb) >= CHECKER_LIGHT && Math.max(...rgb) - Math.min(...rgb) <= 12

/** The longest streak of equal-length runs alternating between two labels along one line of pixels. */
function evenRuns(labelAt, length, a, b) {
  let [best, streak, runLabel, runLength, last] = [0, 0, -1, 0, 0]
  const close = () => {
    const alike = last && Math.abs(runLength - last) <= Math.max(2, last * 0.12)
    streak = (runLabel === a || runLabel === b) && runLength >= 6 ? (alike ? streak + 1 : 1) : 0
    last = streak ? runLength : 0
    best = Math.max(best, streak)
  }
  for (let i = 0; i < length; i += 1) {
    const label = labelAt(i)
    if (label === runLabel) { runLength += 1; continue }
    if (runLabel >= 0) close()
    runLabel = label
    runLength = 1
  }
  return best
}

/** The palette index of the checkerboard's other tile colour, or -1 when the background is not a checkerboard. */
function checkerColour(labels, palette, background, width, height) {
  if (!isLightNeutral(palette[background].rgb)) return -1
  for (let c = 0; c < palette.length; c += 1) {
    if (c === background || !isLightNeutral(palette[c].rgb) || palette[c].n / (width * height) < CHECKER_SHARE) continue
    let [across, down] = [0, 0]
    for (let k = 0; k <= 16; k += 1) {
      const [y, x] = [Math.min(height - 1, Math.floor((height * k) / 16)), Math.min(width - 1, Math.floor((width * k) / 16))]
      across = Math.max(across, evenRuns(i => labels[y * width + i], width, background, c))
      down = Math.max(down, evenRuns(i => labels[i * width + x], height, background, c))
    }
    if (across >= CHECKER_RUNS && down >= CHECKER_RUNS) return c
  }
  return -1
}

/**
 * @param {{ data: ArrayLike<number>, width: number, height: number }} image RGBA bytes
 * @returns {{ width, height, background: string, colours: {colour, share}[], regions: object[], moreRegions: number }}
 *   regions are every connected patch of one non-background colour, largest first.
 */
export function measureImage({ data, width, height }) {
  const count = width * height
  const { palette, labels, background } = labelPicture({ data, width, height })
  const seen = new Uint8Array(count)
  const found = []
  for (let i = 0; i < count; i += 1) {
    if (seen[i] || labels[i] === background) continue
    const region = floodRegion(labels, seen, width, height, i)
    if (region.area / count >= MIN_REGION_SHARE) found.push(region)
  }
  found.sort((a, b) => b.area - a.area)
  const diagonal = Math.hypot(width, height)
  return {
    width,
    height,
    background: hex(palette[background].rgb),
    colours: palette.map((colour, index) => ({ colour: hex(colour.rgb), share: Math.round((colour.n / count) * 1000) / 10, ...(index === background || colour.background ? { background: true } : {}) })),
    regions: found.slice(0, MAX_REGIONS).map(region => describeRegion(region, labels, width, height, palette, diagonal)),
    moreRegions: Math.max(0, found.length - MAX_REGIONS),
  }
}

/** A measurement taken on a shrunk copy, in the full picture's pixels (k = full width / studied width). */
export function scaleMeasurement(measured, k = 1) {
  if (!(k > 0) || Math.abs(k - 1) < 1e-9) return measured
  const n = value => Math.round(value * k)
  return {
    ...measured,
    width: n(measured.width),
    height: n(measured.height),
    regions: measured.regions.map(region => ({
      ...region,
      area: Math.round(region.area * k * k),
      box: { x: n(region.box.x), y: n(region.box.y), w: n(region.box.w), h: n(region.box.h) },
      centre: region.centre.map(v => round1(v * k)),
      ...(region.circle ? { circle: { r: round1(region.circle.r * k) } } : { outline: region.outline.map(p => p.map(n)) }),
      ...(region.lineWidth ? { lineWidth: round1(region.lineWidth * k) } : {}),
    })),
  }
}

/** The measurement as short lines a model reads cheaply. Coordinates are picture pixels, y down. */
/**
 * A picture whose colours fill the whole palette is a photograph or a painting:
 * light and brushwork, with no lines of its own to redraw.
 */
export function hasNoLines(measured) {
  return (measured.colours || []).length >= MAX_COLOURS
}

const PLAIN_PAPER_SHARE = 50 // percent of a drawing that is bare paper, below which it is crowded
const LIGHT_PAPER = 190 // a background darker than this is a filled scene, not paper

/**
 * Why a drawing is too full to redraw well as SVG, or null. An SVG redraw
 * carries a subject on plain paper; a filled scene swallows the small things
 * (a face) that make it a likeness.
 */
export function crowding(measured) {
  const paper = 100 - (measured.colours || []).filter(c => !c.background).reduce((sum, c) => sum + c.share, 0)
  const rgb = /^#([0-9a-f]{6})$/i.exec(measured.background || '')
  const light = rgb ? [0, 2, 4].reduce((sum, i) => sum + parseInt(rgb[1].slice(i, i + 2), 16), 0) / 3 : 255
  if (light < LIGHT_PAPER) return `its background is a filled colour (${measured.background}), not plain paper`
  if (paper < PLAIN_PAPER_SHARE) return `only ${Math.round(paper)}% of it is plain paper`
  return null
}

export function measurementLines(measured) {
  const lines = [
    `picture ${measured.width}×${measured.height}, background ${measured.background}`,
    ...(measured.colours.filter(c => c.background).length > 1 ? ['the background is a grey-and-white checkerboard (a picture of "transparent"): it is not part of the drawing'] : []),
    `colours: ${measured.colours.filter(c => !c.background).map(c => `${c.colour} ${c.share}%`).join(', ') || 'none but the background'}`,
  ]
  measured.regions.forEach((region, i) => {
    const head = `r${i + 1} ${region.colour} box ${region.box.x},${region.box.y} ${region.box.w}×${region.box.h} centre ${region.centre.join(',')}`
    if (region.circle) lines.push(`${head} circle r ${region.circle.r}`)
    else lines.push(`${head} fill ${region.fill}${region.lineWidth ? ` line about ${region.lineWidth} wide` : ''} outline ${region.outline.map(p => p.join(',')).join(' ')}`)
  })
  if (measured.moreRegions) lines.push(`+${measured.moreRegions} smaller regions`)
  return lines
}

// ── Comparing ──────────────────────────────────────────────────────────────

function cornerColour(data, width, height) {
  const corners = [0, width - 1, (height - 1) * width, height * width - 1].map(i => pixelAt(data, i))
  return [0, 1, 2].map(c => corners.reduce((sum, rgb) => sum + rgb[c], 0) / 4)
}

/**
 * How close a redraw is to its reference, both as RGBA of one size.
 * @returns {{ score: number, shape: number, colour: number, missing: number, extra: number, diff: Uint8ClampedArray }}
 *   shape: overlap of the two pictures' ink, 0–100 (100 = the same silhouette).
 *   colour: how alike the pixels are where either has ink, 0–100.
 *   score: the lower-weighted blend Em steers by. missing/extra: share of the
 *   reference's ink the redraw lacks, and of the redraw's ink the reference lacks.
 *   diff: a picture of the misses (red = missing, blue = extra, grey = matched ink).
 *   `tolerance` (pixels): ink this close to the other picture's ink counts as matched.
 */
/** A mask grown by `radius` pixels in every direction (two passes of a box). */
function grow(mask, width, height, radius) {
  if (!radius) return mask
  const pass = (src, stepX, stepY) => {
    const out = new Uint8Array(src.length)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let hit = 0
        for (let k = -radius; k <= radius && !hit; k += 1) {
          const [nx, ny] = [x + k * stepX, y + k * stepY]
          if (nx >= 0 && ny >= 0 && nx < width && ny < height && src[ny * width + nx]) hit = 1
        }
        out[y * width + x] = hit
      }
    }
    return out
  }
  return pass(pass(mask, 1, 0), 0, 1)
}

/**
 * Where the reference picture has ink. A photo of ink on paper has grain and
 * creases darker than the paper's corner: its ink is what the study found by
 * local contrast, not everything that differs from the corner.
 */
function referenceInk(reference, paper) {
  const studied = labelPicture(reference)
  const mask = new Uint8Array(reference.width * reference.height)
  for (let i = 0; i < mask.length; i += 1) {
    mask[i] = (studied.inkOnPaper ? studied.labels[i] !== studied.background : colourDistance(pixelAt(reference.data, i), paper) > INK_DISTANCE) ? 1 : 0
  }
  return mask
}

const DIFF_PAINT = { both: [150, 150, 150, 255], onlyA: [225, 40, 40, 255], onlyB: [40, 90, 225, 255], none: [255, 255, 255, 255] }

/** One pixel of a comparison: counted, and painted grey (matched), red (missing), blue (extra) or white. */
function tallyPixel(tally, diff, i, { reference, candidate, maskA, maskB, nearA, nearB }) {
  const matched = (maskA[i] && nearB[i]) || (maskB[i] && nearA[i])
  const inkA = matched || Boolean(maskA[i] && !nearB[i])
  const inkB = matched || Boolean(maskB[i] && !nearA[i])
  const kind = inkA && inkB ? 'both' : inkA ? 'onlyA' : inkB ? 'onlyB' : 'none'
  diff.set(DIFF_PAINT[kind], i * 4)
  if (kind === 'none') return
  tally[kind] += 1
  tally.inkPixels += 1
  tally.colourSum += Math.min(1, colourDistance(pixelAt(reference.data, i), pixelAt(candidate.data, i)) / 255)
}

export function compareImages(reference, candidate, { tolerance = 0 } = {}) {
  const { width, height } = reference
  if (candidate.width !== width || candidate.height !== height) throw new Error('compareImages needs two pictures of one size')
  const [paperA, paperB] = [cornerColour(reference.data, width, height), cornerColour(candidate.data, width, height)]
  const count = width * height
  const diff = new Uint8ClampedArray(count * 4)
  const [maskA, maskB] = [referenceInk(reference, paperA), new Uint8Array(count)]
  for (let i = 0; i < count; i += 1) maskB[i] = colourDistance(pixelAt(candidate.data, i), paperB) > INK_DISTANCE ? 1 : 0
  // With a tolerance, ink within that many pixels of the other picture's ink counts as matched:
  // a thin line a pixel off is the same line, not one missing and one extra.
  const [nearA, nearB] = [grow(maskA, width, height, tolerance), grow(maskB, width, height, tolerance)]
  const tally = { both: 0, onlyA: 0, onlyB: 0, colourSum: 0, inkPixels: 0 }
  for (let i = 0; i < count; i += 1) tallyPixel(tally, diff, i, { reference, candidate, maskA, maskB, nearA, nearB })
  const { both, onlyA, onlyB, colourSum, inkPixels } = tally
  const union = both + onlyA + onlyB
  const shape = union ? (both / union) * 100 : 100
  const colour = inkPixels ? (1 - colourSum / inkPixels) * 100 : 100
  return {
    score: Math.round((shape * 0.6 + colour * 0.4) * 10) / 10,
    shape: round1(shape),
    colour: round1(colour),
    missing: round1(both + onlyA ? (onlyA / (both + onlyA)) * 100 : 0),
    extra: round1(both + onlyB ? (onlyB / (both + onlyB)) * 100 : 0),
    diff,
  }
}

const AREA_NAMES = [['the top left', 'the top', 'the top right'], ['the left', 'the centre', 'the right'], ['the bottom left', 'the bottom', 'the bottom right']]

/**
 * Where a comparison's misses are: the third of the picture (a 3×3 grid) that
 * holds the most missing ink, and the one with the most extra ink, by name.
 * Null when there is next to none, or when it is spread evenly.
 * @param {Uint8ClampedArray} diff  compareImages().diff
 */
export function worstAreas(diff, width, height) {
  const missing = new Array(9).fill(0)
  const extra = new Array(9).fill(0)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      const cell = Math.min(2, Math.floor((y * 3) / height)) * 3 + Math.min(2, Math.floor((x * 3) / width))
      if (diff[i] === 225 && diff[i + 2] === 40) missing[cell] += 1
      else if (diff[i] === 40 && diff[i + 2] === 225) extra[cell] += 1
    }
  }
  const name = (counts) => {
    const total = counts.reduce((sum, n) => sum + n, 0)
    const top = counts.indexOf(Math.max(...counts))
    // Named only when that third holds clearly more than its even share.
    return total >= 12 && counts[top] / total >= 0.3 ? AREA_NAMES[Math.floor(top / 3)][top % 3] : null
  }
  return { missing: name(missing), extra: name(extra) }
}
