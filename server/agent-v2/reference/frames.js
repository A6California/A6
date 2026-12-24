/**
 * Capture frames for a reference hunt.
 *
 * A designer picks one frame and holds it across every source, so a board
 * reads as one set: the same object, the same shape, different content.
 *
 *   window     the site as seen in a browser window (the 1440×900 first screen)
 *   full-page  the whole page top to bottom, as one tall strip
 *   section    one named part of the page ("subject" = the page's main subject)
 *   image      an image on the page (the main product or photo)
 */

import jpeg from 'jpeg-js'
import { decodeRgba, shrinkOntoWhite } from '../tools/visionImage.js'

export const HUNT_FRAMES = Object.freeze(['window', 'full-page', 'section', 'image'])
export const DEFAULT_SECTION = 'subject'

/** Height of the plain browser bar drawn above a window frame, at 1440 wide. */
export const BROWSER_BAR_H = 40

/** Height ÷ width of the shared cell for each frame. */
export const FRAME_ASPECT = Object.freeze({
  // The 1440×900 first screen under a thin browser bar.
  window: (900 + BROWSER_BAR_H) / 1440,
  // Tall enough to read as a whole page; the capture keeps up to 4000px.
  'full-page': 2.5,
  // A screen's shape: a tall section keeps its top, a short band is padded,
  // and a first-screen fallback fits without a cut.
  section: 900 / 1440,
  image: 1,
})

/** Label of the keeper row in the tray. */
const FRAME_LABEL = Object.freeze({
  window: 'Websites',
  'full-page': 'Full pages',
  image: 'Images',
})

const IMAGE_ASSET_LIMIT = 2

/**
 * The person's words that pick each frame, as Em reads them. The tool
 * description and the reference-hunt skill say the same mapping.
 */
export const FRAME_WORDS = Object.freeze({
  window: ['homepages', 'sites', 'landing pages'],
  'full-page': ['whole page', 'long scroll', 'top to bottom'],
  section: ['pricing', 'footer', 'hero', 'nav'],
  image: ['product shots', 'photos', 'images', 'logos', 'crests', 'icons', 'emblems', 'symbols', 'marks', 'badges'],
})

const quoted = (list) => list.map((word) => `"${word}"`).join(', ')

/** One sentence per frame for the tool description: '"homepages", "sites" … is frame "window"'. */
export function frameWordGuide() {
  return [
    `${quoted(FRAME_WORDS.window)} is frame "window"`,
    `${quoted(FRAME_WORDS['full-page'])} is "full-page"`,
    `${quoted(FRAME_WORDS.section)} is "section" with that name`,
    `${quoted(FRAME_WORDS.image)} is "image"`,
  ].join('; ')
}

/** Small graphics a designer collects whole: a crest is a picture even at 150px. */
const GRAPHIC_WORD = /^(crest|logo|icon|emblem|symbol|mark|badge|seal|monogram|insignia|glyph|kamon|sigil)s?$/

/** True when the brief's words ask for crests, logos, icons or other marks. */
export function wantsGraphics(tokens = []) {
  return (tokens || []).some((token) => GRAPHIC_WORD.test(String(token || '').toLowerCase()))
}
const STRIP_WIDTH = 720
const STRIP_PAD = Object.freeze([236, 236, 236])

/** { frame, section } from the tool args. Unknown or missing frame is section "subject". */
export function normalizeHuntFrame(frame, section) {
  const key = String(frame || '').trim().toLowerCase().replace(/[\s_]+/g, '-')
  const known = key === 'fullpage' ? 'full-page' : key
  const chosen = HUNT_FRAMES.includes(known) ? known : 'section'
  if (chosen !== 'section') return { frame: chosen, section: null }
  const name = String(section || '').trim().toLowerCase().slice(0, 40)
  return { frame: 'section', section: name || DEFAULT_SECTION }
}

/**
 * Capture options for a frame. Every capture also returns the fold and the
 * full page, so window and full-page both ask for the plain fold target.
 * A named section is capture target 'section' with that name: capture finds
 * it on each page by landmark, heading or id/class word, and falls back to
 * the subject crop, then the fold. For the image frame, the brief's
 * `tokens` steer which image is taken and keep crests and logos.
 */
export function captureOptionsForFrame({ frame, section } = {}, { tokens = [] } = {}) {
  if (frame === 'window' || frame === 'full-page') return { target: 'fold' }
  if (frame === 'image') {
    // The brief's words steer which image is taken; crests and logos are kept.
    const imageHints = { graphics: wantsGraphics(tokens), tokens }
    return { target: 'assets', assetLimit: IMAGE_ASSET_LIMIT, imageHints }
  }
  if (section && section !== DEFAULT_SECTION) return { target: 'section', section }
  return { target: 'subject' }
}

/** What the tray row of keepers is called for this frame. */
export function frameLabel({ frame, section } = {}) {
  if (FRAME_LABEL[frame]) return FRAME_LABEL[frame]
  const name = section && section !== DEFAULT_SECTION ? section : 'subject'
  return name === 'subject' ? 'Subjects' : name.charAt(0).toUpperCase() + name.slice(1)
}

/** Words for the summary: "the first screen of each site", and so on. */
export function frameWords({ frame, section } = {}) {
  if (frame === 'window') return 'the first screen of each site'
  if (frame === 'full-page') return 'each whole page as a tall strip'
  if (frame === 'image') return 'the main image on each page'
  if (!section || section === DEFAULT_SECTION) return 'the main subject of each page'
  return `the ${section} section of each page`
}

/** Paint the top `rows` of `src` onto a `width`×`height` canvas padded with a light grey. */
function stripCanvas(src, height) {
  const width = src.width
  const data = Buffer.alloc(width * height * 4)
  const rows = Math.min(src.height, height)
  const copied = rows * width * 4
  Buffer.from(src.data.buffer, src.data.byteOffset, copied).copy(data, 0)
  for (let i = copied; i < data.length; i += 4) {
    data[i] = STRIP_PAD[0]
    data[i + 1] = STRIP_PAD[1]
    data[i + 2] = STRIP_PAD[2]
    data[i + 3] = 255
  }
  return { width, height, data }
}

/**
 * The full-page shot as a strip in the full-page frame: the top of the page,
 * cut at FRAME_ASPECT height, a short page padded below in light grey, scaled
 * to at most 720 wide. Every strip then has the same shape, and the tray paints it
 * whole. Null when the bytes cannot be read.
 */
export function fullPageStrip(bytes, { aspect = FRAME_ASPECT['full-page'], width = STRIP_WIDTH } = {}) {
  if (!bytes?.length) return null
  const src = decodeRgba(bytes, 'image/jpeg') || decodeRgba(bytes, 'image/png')
  if (!src?.width || !src?.height) return null
  const height = Math.round(src.width * aspect)
  const canvas = stripCanvas(src, height)
  const small = shrinkOntoWhite(canvas, Math.round(width * aspect))
  try {
    return Buffer.from(jpeg.encode(small, 80).data)
  } catch {
    return null
  }
}
