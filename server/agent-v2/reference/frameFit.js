/**
 * Cut every placed hunt picture to its frame's shape at store time, so a tray
 * cell never has to crop it: the same box for every source, nothing chopped.
 *
 *   window     the 1440×900 first screen under a plain browser bar
 *   section    the whole section: a tall one is padded at the sides (never cut),
 *              a short band above and below, with the page's own edge colour
 *   subject    the default section: the whole crop, padded to the section shape
 *   image      a product on a plain backdrop: a square centred on it, at one zoom for all;
 *              else the centre square; a very wide or tall image is padded on white
 *   full-page  the strip from fullPageStrip
 */

import jpeg from 'jpeg-js'
import { shrinkOntoWhite } from '../tools/visionImage.js'
import { BROWSER_BAR_H, FRAME_ASPECT, fullPageStrip } from './frames.js'

const MAX_SIDE = Object.freeze({ window: 1440, section: 1440, subject: 1440, image: 1000 })
// Past this long÷short ratio a centre square would cut away too much of the image.
const IMAGE_CROP_LIMIT = 1.5
// A tray cell is drawn at most about 400px wide at 100% zoom. A picture is
// padded to at least half that, so a small graphic is never shown past 2×.
export const TRAY_CELL_PX = 400
export const MAX_UPSCALE = 2
const SMALL_FRAMES = new Set(['image', 'subject'])
const WHITE = Object.freeze([255, 255, 255])
const BAR_FILL = Object.freeze([233, 233, 236])
const BAR_RULE = Object.freeze([212, 212, 216])
const BAR_DOTS = Object.freeze([[255, 95, 87], [254, 188, 46], [40, 200, 64]])

function blank(width, height, rgb) {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0]
    data[i + 1] = rgb[1]
    data[i + 2] = rgb[2]
    data[i + 3] = 255
  }
  return { width, height, data }
}

/** Copy `w`×`h` from src at (sx, sy) into dst at (dx, dy). */
function blit(src, dst, { sx = 0, sy = 0, dx = 0, dy = 0, w = src.width, h = src.height }) {
  for (let row = 0; row < h; row += 1) {
    const from = ((sy + row) * src.width + sx) * 4
    const to = ((dy + row) * dst.width + dx) * 4
    Buffer.from(src.data.buffer, src.data.byteOffset + from, w * 4).copy(dst.data, to)
  }
}

export function crop(src, { x = 0, y = 0, width, height }) {
  const out = blank(width, height, WHITE)
  blit(src, out, { sx: x, sy: y, w: width, h: height })
  return out
}

/** Mean colour of one row: the page's edge colour above or below a section. */
export function rowColour(src, y) {
  let r = 0
  let g = 0
  let b = 0
  for (let x = 0; x < src.width; x += 1) {
    const i = (y * src.width + x) * 4
    r += src.data[i]
    g += src.data[i + 1]
    b += src.data[i + 2]
  }
  const n = Math.max(1, src.width)
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
}

// The edge colour is read a few rows in, past a hairline border on the section's edge.
const EDGE_INSET = 6

/** Full width at `aspect`: a taller picture keeps its top, a shorter one sits centred on its edge colours. */
export function fitSection(src, aspect) {
  const height = Math.round(src.width * aspect)
  if (src.height >= height) return crop(src, { width: src.width, height })
  const out = blank(src.width, height, rowColour(src, Math.max(0, src.height - 1 - EDGE_INSET)))
  const top = Math.floor((height - src.height) / 2)
  const above = blank(src.width, top, rowColour(src, Math.min(src.height - 1, EDGE_INSET)))
  blit(above, out, {})
  blit(src, out, { dy: top })
  return out
}

/** Border colour: the mean of the picture's outer rows and columns. */
function borderColour(src) {
  const top = rowColour(src, 0)
  const bottom = rowColour(src, src.height - 1)
  return top.map((value, index) => Math.round((value + bottom[index]) / 2))
}

/** The whole picture at `aspect`, centred, padded with its border colour. Nothing is cut. */
export function fitWhole(src, aspect) {
  if (src.height / src.width < aspect) return fitSection(src, aspect)
  const width = Math.round(src.height / aspect)
  const out = blank(width, src.height, borderColour(src))
  blit(src, out, { dx: Math.floor((width - src.width) / 2) })
  return out
}

/** A square: the centre of the image, or the whole image padded on white when it is far from square. */
export function fitSquare(src) {
  const long = Math.max(src.width, src.height)
  const short = Math.min(src.width, src.height)
  if (long / short <= IMAGE_CROP_LIMIT) {
    return crop(src, {
      x: Math.floor((src.width - short) / 2),
      y: Math.floor((src.height - short) / 2),
      width: short,
      height: short,
    })
  }
  const out = blank(long, long, WHITE)
  blit(src, out, { dx: Math.floor((long - src.width) / 2), dy: Math.floor((long - src.height) / 2) })
  return out
}

// Edge strips within this much of each other in every channel read as one plain backdrop.
const PLAIN_SPREAD = 24
// A pixel this far from the backdrop in any channel is part of the subject.
const INK_STEP = 36
// The subject fills about this share of the square's side, the same in every picture.
export const SUBJECT_FILL = 0.78

// Each edge strip is this share of the short side deep.
const EDGE_SHARE = 0.03
// A row or column needs this share of subject pixels to count, so a stray watermark does not stretch the box.
const MIN_INK_SHARE = 0.01
// A subject box past this share of the picture is not a product on a backdrop: use the centre square.
const MAX_SUBJECT_SHARE = 0.85

/** Mean colour of a rectangle, sampled every `step` pixels. */
function meanColour(src, { x0, y0, x1, y1 }, step) {
  const sum = [0, 0, 0]
  let n = 0
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const i = (y * src.width + x) * 4
      sum[0] += src.data[i]
      sum[1] += src.data[i + 1]
      sum[2] += src.data[i + 2]
      n += 1
    }
  }
  return sum.map((value) => Math.round(value / Math.max(1, n)))
}

const colourGap = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))

/** The plain backdrop colour when the four edge strips agree in colour, else null (a full-bleed photo). */
export function plainBackdrop(src) {
  const deep = Math.max(1, Math.round(Math.min(src.width, src.height) * EDGE_SHARE))
  const step = Math.max(1, Math.floor(Math.min(src.width, src.height) / 100))
  const strips = [
    { x0: 0, y0: 0, x1: src.width, y1: deep },
    { x0: 0, y0: src.height - deep, x1: src.width, y1: src.height },
    { x0: 0, y0: 0, x1: deep, y1: src.height },
    { x0: src.width - deep, y0: 0, x1: src.width, y1: src.height },
  ].map((box) => meanColour(src, box, step))
  for (const a of strips) for (const b of strips) if (colourGap(a, b) > PLAIN_SPREAD) return null
  return strips[0].map((_, k) => Math.round(strips.reduce((sum, rgb) => sum + rgb[k], 0) / 4))
}

/** First and last index whose count reaches `min`. */
function span(counts, min) {
  const first = counts.findIndex((count) => count >= min)
  if (first < 0) return null
  let last = counts.length - 1
  while (counts[last] < min) last -= 1
  return [first, last]
}

/** The box of pixels that stand off the backdrop in colour, sampled on a grid; sparse rows and columns are ignored. */
export function subjectBox(src, backdrop) {
  const step = Math.max(1, Math.floor(Math.min(src.width, src.height) / 240))
  const cols = new Array(Math.ceil(src.width / step)).fill(0)
  const rows = new Array(Math.ceil(src.height / step)).fill(0)
  for (let y = 0; y < src.height; y += step) {
    for (let x = 0; x < src.width; x += step) {
      const i = (y * src.width + x) * 4
      if (colourGap([src.data[i], src.data[i + 1], src.data[i + 2]], backdrop) <= INK_STEP) continue
      cols[x / step] += 1
      rows[y / step] += 1
    }
  }
  const across = span(cols, Math.max(1, rows.length * MIN_INK_SHARE))
  const down = span(rows, Math.max(1, cols.length * MIN_INK_SHARE))
  if (!across || !down) return null
  return { left: across[0] * step, right: across[1] * step, top: down[0] * step, bottom: down[1] * step }
}

/**
 * A product shot on a plain backdrop, cut to a square centred on the
 * product, at the same zoom as every other: the product fills SUBJECT_FILL of
 * the side. Past the picture's edge the backdrop colour fills in. Null when
 * the picture has no plain backdrop or no clear subject.
 */
export function subjectSquare(src) {
  const backdrop = plainBackdrop(src)
  if (!backdrop) return null
  const box = subjectBox(src, backdrop)
  if (!box) return null
  const w = box.right - box.left + 1
  const h = box.bottom - box.top + 1
  if (Math.max(w, h) < Math.min(src.width, src.height) * 0.1) return null
  if (w * h > src.width * src.height * MAX_SUBJECT_SHARE) return null
  // A small product is not blown up: the square is at least a tray cell (or the picture's short side) wide.
  const side = Math.round(Math.max(Math.max(w, h) / SUBJECT_FILL, Math.min(TRAY_CELL_PX, src.width, src.height)))
  const out = blank(side, side, backdrop)
  const sx = Math.round(box.left + w / 2 - side / 2)
  const sy = Math.round(box.top + h / 2 - side / 2)
  const x0 = Math.max(0, sx)
  const y0 = Math.max(0, sy)
  const x1 = Math.min(src.width, sx + side)
  const y1 = Math.min(src.height, sy + side)
  blit(src, out, { sx: x0, sy: y0, dx: x0 - sx, dy: y0 - sy, w: x1 - x0, h: y1 - y0 })
  return out
}

function disc(dst, cx, cy, radius, rgb) {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue
      const i = (y * dst.width + x) * 4
      dst.data[i] = rgb[0]
      dst.data[i + 1] = rgb[1]
      dst.data[i + 2] = rgb[2]
    }
  }
}

/** The first screen under a thin light-grey browser bar with three dots, scaled to the shot's width. */
export function withBrowserBar(src) {
  const bar = Math.round(BROWSER_BAR_H * (src.width / 1440))
  const screen = Math.round(src.width * (900 / 1440))
  const out = blank(src.width, bar + screen, BAR_FILL)
  blit(blank(src.width, 1, BAR_RULE), out, { dy: bar - 1 })
  blit(src, out, { dy: bar, h: Math.min(src.height, screen) })
  const k = src.width / 1440
  const radius = Math.max(2, Math.round(6 * k))
  BAR_DOTS.forEach((rgb, index) => disc(out, Math.round((22 + index * 20) * k), Math.round(bar / 2), radius, rgb))
  return out
}

/**
 * A small graphic (a 150px crest) padded around with its border colour, in
 * the same shape, so the tray draws it at most MAX_UPSCALE times its size.
 * A picture already big enough comes back as is.
 */
export function padSmall(src, minShort = TRAY_CELL_PX / MAX_UPSCALE) {
  const short = Math.min(src.width, src.height)
  if (short >= minShort) return src
  const k = minShort / short
  const width = Math.round(src.width * k)
  const height = Math.round(src.height * k)
  const out = blank(width, height, borderColour(src))
  blit(src, out, { dx: Math.floor((width - src.width) / 2), dy: Math.floor((height - src.height) / 2) })
  return out
}

function encode(image, max) {
  const small = Math.max(image.width, image.height) > max ? shrinkOntoWhite(image, max) : image
  try {
    return Buffer.from(jpeg.encode(small, 82).data)
  } catch {
    return null
  }
}

const FITTERS = Object.freeze({
  // Only a real first screen gets the browser bar; a fallback keeps the box without it.
  window: (image, held) => (held ? withBrowserBar(fitSection(image, 900 / 1440)) : fitSection(image, FRAME_ASPECT.window)),
  // A tall section (a long pricing table) is shown whole, scaled down with side padding, never cut.
  section: (image) => fitWhole(image, FRAME_ASPECT.section),
  subject: (image) => fitWhole(image, FRAME_ASPECT.section),
  // A product on a plain backdrop is centred at one zoom; a full-bleed photo takes the centre square.
  image: (image) => subjectSquare(image) || fitSquare(image),
})

/**
 * JPEG bytes of the picture in `frame`'s shape (a frameKey), or null when it cannot be
 * read. `image` is the decoded RGBA; full-page uses the original `bytes`.
 * `held` false (a fallback picture) skips the window's browser bar.
 */
export function fitToFrame({ frame, image, bytes, held = true }) {
  if (frame === 'full-page') return fullPageStrip(bytes)
  if (!image) return null
  const fit = FITTERS[frame] || FITTERS.section
  const fitted = fit(image, held)
  return encode(SMALL_FRAMES.has(frame) ? padSmall(fitted) : fitted, MAX_SIDE[frame] || 1440)
}
