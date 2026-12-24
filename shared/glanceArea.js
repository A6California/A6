/**
 * Glance target `area`: a closer look at one box of the board, in board
 * coordinates. Pure and browser-safe (shared/boardGlance.js plans with it).
 *
 * The box is drawn at the usual glance picture size, so a small box comes out
 * large. A long narrow box (a tall column of handwriting) would come out small
 * in one picture, so it is cut into up to AREA_MAX_PARTS overlapping pictures
 * that together cost one look.
 *
 * Pen strokes are not listed one by one in the scene, so every glance also
 * says where the handwriting it shows sits (inkLines), as a box to pass here.
 */

import { GLANCE_MARGIN, GLANCE_MAX_EDGE, cropAround, glanceScale, intersects, rectOf, union } from './glanceBox.js'
import { clusterInkRegions } from './inkRegions.js'

export const AREA_TARGET = 'area'
/** A closer look may draw the board up to 4× its own size: ink is vector, and small writing needs it. */
export const AREA_MAX_SCALE = 4
/** Board px kept around the box, so strokes on its edge are whole. */
export const AREA_MARGIN = 12
/** Smallest box, board px: at AREA_MAX_SCALE it fills the picture. */
export const AREA_MIN = Object.freeze({ w: 256, h: 256 })
export const AREA_MAX_PARTS = 3
/** A box this many times longer than it is wide may be cut into parts. */
export const AREA_SPLIT_ASPECT = 2
/** Board px two neighbouring parts share, so a line of writing on the cut is whole in one of them. */
export const AREA_PART_OVERLAP = 80
/** A last bit shorter than this share of a part is not worth a picture of its own. */
const SMALL_REST = 0.2

const INK_MIN_STROKES = 2
const INK_MAX_LINES = 4
/** Ink is listed only when a closer look draws it at least this much larger. */
const INK_MIN_GAIN = 1.5

/** `{ x, y, w, h }` from a tool argument, or null when it is not a box. */
export function parseArea(area) {
  const keys = ['x', 'y', 'w', 'h']
  if (!area || !keys.every((key) => Number.isFinite(area[key]))) return null
  return area.w > 0 && area.h > 0 ? { x: area.x, y: area.y, w: area.w, h: area.h } : null
}

function overlapOf(a, b) {
  if (!intersects(a, b)) return null
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
}

function roundBox({ x, y, w, h }) {
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }
}

function partCount(crop) {
  const long = Math.max(crop.w, crop.h)
  const short = Math.min(crop.w, crop.h)
  if (long <= GLANCE_MAX_EDGE || long < short * AREA_SPLIT_ASPECT) return 1
  // A part shorter than the box is wide would not be drawn any larger.
  const useful = Math.max(short, GLANCE_MAX_EDGE)
  return Math.min(AREA_MAX_PARTS, Math.max(2, Math.ceil(long / useful - SMALL_REST)))
}

/** The crops for one area: the whole box, or overlapping parts along its long side. */
export function areaParts(crop) {
  const count = partCount(crop)
  if (count === 1) return [crop]
  const tall = crop.h >= crop.w
  const long = tall ? crop.h : crop.w
  const length = (long + AREA_PART_OVERLAP * (count - 1)) / count
  return Array.from({ length: count }, (_, i) => {
    const offset = i * (length - AREA_PART_OVERLAP)
    return roundBox(tall ? { ...crop, y: crop.y + offset, h: length } : { ...crop, x: crop.x + offset, w: length })
  })
}

export function areaScale(crop) {
  return glanceScale(crop, { maxScale: AREA_MAX_SCALE })
}

const boxText = (box) => JSON.stringify(roundBox(box))
const timesText = (n) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10 || '<0.1'}×`

/**
 * The crop for one area look, or why there is none. The box is cut to where
 * the board has items (a box far larger than the board is a look at all of
 * it), then padded and grown to AREA_MIN.
 * @returns {{ crop: object, what: string, count: number } | { reason: string }}
 */
export function areaCrop({ area, shapes, part = 0 }) {
  const asked = parseArea(area)
  if (!asked) return { reason: 'target area needs area: { x, y, w, h } in board coordinates, with w and h above 0' }
  const rects = Object.values(shapes).map(rectOf)
  if (!rects.length) return { reason: 'the board is empty' }
  const content = union(rects)
  const onBoard = overlapOf(asked, cropAround(content, { min: AREA_MIN, margin: GLANCE_MARGIN }))
  const whole = onBoard && cropAround(onBoard, { margin: AREA_MARGIN, min: AREA_MIN })
  if (!whole || !rects.some((rect) => intersects(rect, whole))) {
    return { reason: `nothing is in that area; the board's items are inside ${boxText(content)}` }
  }
  const parts = areaParts(whole)
  const crop = parts[part] || parts[0]
  const size = `drawn at ${timesText(areaScale(crop).scale)} board size`
  if (parts.length === 1) return { crop, count: 1, what: `the area ${boxText(crop)}, ${size}` }
  const order = whole.h >= whole.w ? 'top to bottom' : 'left to right'
  return {
    crop,
    count: parts.length,
    what: `part ${part + 1} of ${parts.length} (${order}, overlapping by ${AREA_PART_OVERLAP}) of the area ${boxText(whole)}: this part is ${boxText(crop)}, ${size}`,
  }
}

/** How large a closer look draws this box: the scale of its first picture. */
function closerScale(box) {
  return areaScale(areaParts(cropAround(box, { margin: AREA_MARGIN, min: AREA_MIN }))[0]).scale
}

/**
 * Where the handwriting and sketches in a picture are, one line each, when a
 * closer look would draw them clearly larger. The box is the whole piece of
 * writing, also where it runs outside the picture.
 */
export function inkLines({ shapes, crop, scale }) {
  const strokes = Object.values(shapes).filter((record) => record.type === 'draw').map(rectOf)
  if (!strokes.some((rect) => intersects(rect, crop))) return []
  const regions = clusterInkRegions(strokes)
    .filter((members) => members.length >= INK_MIN_STROKES && members.some((rect) => intersects(rect, crop)))
    .map((members) => {
      const box = union(members)
      return { strokes: members.length, box, gain: closerScale(box) / scale }
    })
    .filter((region) => region.gain >= INK_MIN_GAIN)
    .sort((a, b) => b.strokes - a.strokes)
  const lines = regions.slice(0, INK_MAX_LINES)
    .map((region) => `Ink: ${region.strokes} pen strokes in area ${boxText(region.box)}; target area shows them ${timesText(region.gain)} larger`)
  const more = regions.length - lines.length
  return more > 0 ? [...lines, `Ink: ${more} smaller groups of strokes not listed`] : lines
}
