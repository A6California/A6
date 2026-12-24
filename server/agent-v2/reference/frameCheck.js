/**
 * Pixel truth for a hunt frame: a keeper picture holds the frame only when it
 * is that frame AND it reads as a real picture of it. Pure: bytes in, verdict out.
 *
 * Checks, in order: the picture is the requested frame; the page is not a
 * password, bot or checkpoint page; the page was not flagged blank; a named
 * section was really found (not a fallback crop); the bytes decode; the picture
 * is not near-blank; its short side is at least MIN_SHORT_SIDE after the crop
 * to the frame; its shape is within the frame's tolerance.
 */

import { isNearBlank, sectionQuery } from '../fetchers/captureSection.js'
import { sniffImageMime } from '../fetchers/rasterImage.js'
import { decodeRgba } from '../tools/visionImage.js'
import { DEFAULT_SECTION, FRAME_ASPECT } from './frames.js'

export const MIN_SHORT_SIDE = 300
// An image or the main subject can be a small graphic: a crest, a logo, a
// product shot shown at 200px. From 150px it holds; the fit pads it so the
// tray never shows it at more than twice its size (frameFit.js).
export const SMALL_MIN_SHORT_SIDE = 150
const SMALL_FRAMES = new Set(['subject', 'image'])

/**
 * The key the check and the fit use: the frame, or 'subject' for the default
 * section, which is padded whole rather than cut to its top.
 */
export function frameKey({ frame, section } = {}) {
  if (frame === 'section' && (!section || section === DEFAULT_SECTION)) return 'subject'
  return frame
}

const aspectOf = (key) => FRAME_ASPECT[key === 'subject' ? 'section' : key] || 1

/**
 * How far a picture's own shape (height ÷ width) may sit from the frame's,
 * as a factor either way. A window is a screen; a section can be a short band
 * or a tall block; a product image can be landscape or portrait.
 */
export const ASPECT_TOLERANCE = Object.freeze({
  window: 1.25,
  section: 2.6,
  subject: 3,
  image: 2.5,
  'full-page': 4,
})

// A wall says so in a phrase: "Store – Password", "Just a moment…". A product
// named for the word ("Pricing | 1Password", "hCaptcha pricing") is not a wall.
const WALL_TITLE = /(^|[|–—·:-]\s*)password\s*($|[|–—·:-])|password (required|protected)|enter (the )?(store )?password|access denied|just a moment|attention required|\bcaptcha\s*($|required|check|challenge)|checking your browser|are you a robot|security check|verify you are human/i
const WALL_TEXT = /enter (the )?store|enter using password|store password|checking your browser|access denied|just a moment|(complete|solve) the captcha|captcha (below|to continue)|are you a robot|verify (that )?you are (a )?human|press (and|&) hold/i

/** 'wall' when the page facts read as a password, bot or checkpoint page, else null. */
export function pageWallReason(facts) {
  if (!facts) return null
  if (WALL_TITLE.test(String(facts.title || ''))) return 'wall'
  if (WALL_TEXT.test(String(facts.visibleText || '').slice(0, 600))) return 'wall'
  return null
}

/** Composite see-through pixels onto white, in place: a crest PNG on a transparent field reads black otherwise. */
export function flattenOntoWhite(image) {
  const { data } = image
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a === 255) continue
    const k = a / 255
    data[i] = Math.round(data[i] * k + 255 * (1 - k))
    data[i + 1] = Math.round(data[i + 1] * k + 255 * (1 - k))
    data[i + 2] = Math.round(data[i + 2] * k + 255 * (1 - k))
    data[i + 3] = 255
  }
  return image
}

/** RGBA pixels for JPEG or PNG bytes, flattened onto white, or null (WebP, GIF, junk). */
export function decodePicture(bytes) {
  if (!bytes?.length) return null
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const mime = sniffImageMime(buf)
  if (mime !== 'image/jpeg' && mime !== 'image/png') return null
  const image = decodeRgba(buf, mime)
  return image?.width > 0 && image?.height > 0 ? flattenOntoWhite(image) : null
}

/** Short side of what is kept once the picture is cut to the frame's shape (top crop, or centre square). */
export function keptShortSide({ width, height }, aspect) {
  return Math.min(width, height, width * aspect)
}

export function aspectWithin({ width, height }, frame) {
  const target = aspectOf(frame)
  const factor = ASPECT_TOLERANCE[frame]
  if (!factor) return true
  const ratio = height / width / target
  return ratio <= factor && ratio >= 1 / factor
}

/** Page-level reasons: the wrong frame, a wall, a blank page, a section that was not found. */
function pageReason({ frame, shows, page }) {
  const section = frame === 'section' || frame === 'subject'
  if (shows !== (frame === 'subject' ? 'section' : frame)) return 'other-frame'
  if (pageWallReason(page?.facts)) return 'wall'
  if (frame !== 'image' && page?.blank === true) return 'blank-page'
  if (section && page?.cropFallback) return 'not-found'
  return null
}

/**
 * A landmark band is thin by nature: a nav bar is about 80px tall, a footer
 * about 300px. Its own minimum height, and no lower bound on its shape.
 */
export const BAND_MIN_HEIGHT = Object.freeze({ nav: 40, header: 40, footer: 120 })

/** The band minimum for a named section frame, or 0 when the section is not a band. */
export function bandMinHeight(frame, section) {
  if (frame !== 'section' || !section) return 0
  return BAND_MIN_HEIGHT[sectionQuery(section).key] || 0
}

function bandReason(image, band) {
  if (image.height < band || image.width < MIN_SHORT_SIDE) return 'small'
  return image.height / image.width / aspectOf('section') > ASPECT_TOLERANCE.section ? 'aspect' : null
}

/** Picture-level reasons: unreadable, blank, too small, odd shape. */
function pictureReason(image, frame, band = 0) {
  if (!image) return 'unreadable'
  if (isNearBlank(image)) return 'blank'
  if (band) return bandReason(image, band)
  const small = SMALL_FRAMES.has(frame)
  const kept = small ? Math.min(image.width, image.height) : keptShortSide(image, aspectOf(frame))
  if (kept < (small ? SMALL_MIN_SHORT_SIDE : MIN_SHORT_SIDE)) return 'small'
  if (!aspectWithin(image, frame)) return 'aspect'
  return null
}

/**
 * { held, reason } for one picture. `frame` is a frameKey (the default
 * section is 'subject'). `shows` is the frame the picture source
 * is (from pickPicture), `image` the decoded RGBA (or null), `page` the raw
 * capture record ({ facts, blank, cropFallback }). `section` is the named
 * section, so a nav or footer band is measured as a band.
 */
export function checkFramePicture({ frame, shows, image, page, section }) {
  if (!shows) return { held: false, reason: 'no-picture' }
  const reason = pageReason({ frame, shows, page }) || pictureReason(image, frame, bandMinHeight(frame, section))
  return { held: !reason, reason }
}

const FLAT_STEP = 3
// A 16×16 difference grid: 256 bits.
const GRID = 16
const SAME_PICTURE_BITS = 12

/**
 * A 256-bit difference hash of a picture (17×16 grey cells, each bit
 * "brighter than its right neighbour"), as hex, plus its shape. The same
 * picture on two sites, at any size or JPEG quality, hashes within a few bits.
 */
export function pictureHash(picture) {
  if (!(picture?.width > 0) || !(picture?.height > 0)) return null
  // A plain margin (a crest padded on white or black) is not the picture: hash what is inside it.
  const image = trimPlainBorder(picture)
  const cells = []
  for (let cy = 0; cy < GRID; cy += 1) {
    for (let cx = 0; cx <= GRID; cx += 1) cells.push(cellLum(image, cx, cy))
  }
  let bits = 0n
  let flat = 0
  for (let cy = 0; cy < GRID; cy += 1) {
    for (let cx = 0; cx < GRID; cx += 1) {
      const step = cells[cy * (GRID + 1) + cx] - cells[cy * (GRID + 1) + cx + 1]
      if (Math.abs(step) < FLAT_STEP) flat += 1
      bits = (bits << 1n) | (step > 0 ? 1n : 0n)
    }
  }
  // Two plain white pages hash alike: a hash of mostly flat steps says nothing.
  return { bits: bits.toString(16), shape: image.height / image.width, weak: flat > (GRID * GRID) / 2 }
}

const lumOf = (data, i) => (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10
const BORDER_STEP = 40

/** The box of pixels that differ from the top-left corner colour, sampled every few pixels. */
function inkBox({ width, height, data }) {
  const corner = lumOf(data, 0)
  const step = Math.max(1, Math.floor(Math.min(width, height) / 200))
  const box = { left: width, top: height, right: -1, bottom: -1 }
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (Math.abs(lumOf(data, (y * width + x) * 4) - corner) <= BORDER_STEP) continue
      box.left = Math.min(box.left, x)
      box.right = Math.max(box.right, x)
      box.top = Math.min(box.top, y)
      box.bottom = Math.max(box.bottom, y)
    }
  }
  return box
}

/** A view of the picture inside its plain border, or the picture itself when there is none. */
function trimPlainBorder(image) {
  const box = inkBox(image)
  const width = box.right - box.left + 1
  const height = box.bottom - box.top + 1
  if (width < 16 || height < 16 || (width === image.width && height === image.height)) return image
  const data = Buffer.alloc(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const from = ((box.top + row) * image.width + box.left) * 4
    Buffer.from(image.data.buffer, image.data.byteOffset + from, width * 4).copy(data, row * width * 4)
  }
  return { width, height, data }
}

/** Mean brightness of one cell of the grid, sampled on a 3×3 grid inside it. */
function cellLum({ width, height, data }, cx, cy) {
  let sum = 0
  for (let sy = 0; sy < 3; sy += 1) {
    for (let sx = 0; sx < 3; sx += 1) {
      const x = Math.min(width - 1, Math.floor(((cx + (sx + 0.5) / 3) * width) / (GRID + 1)))
      const y = Math.min(height - 1, Math.floor(((cy + (sy + 0.5) / 3) * height) / GRID))
      const i = (y * width + x) * 4
      sum += (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10
    }
  }
  return sum / 9
}

/**
 * True when two picture hashes are the same picture: a few bits apart, nearly
 * the same shape. A mark in negative (a white crest on black for a black one
 * on white) flips every bit, so nearly all bits apart counts as the same too.
 */
export function samePicture(a, b) {
  if (!a || !b || a.weak || b.weak) return false
  if (Math.abs(a.shape - b.shape) > 0.05 * Math.max(a.shape, b.shape)) return false
  let diff = BigInt(`0x${a.bits}`) ^ BigInt(`0x${b.bits}`)
  let count = 0
  while (diff) {
    count += Number(diff & 1n)
    diff >>= 1n
  }
  return count <= SAME_PICTURE_BITS || count >= GRID * GRID - SAME_PICTURE_BITS
}
