/**
 * How a new item looks when Em makes it with change_board, decided here and
 * not left to the model: a heading is as wide as its words, a new card in a
 * column looks like the cards already there, a note is as tall as its text.
 * Pure: shapes in, numbers and words out.
 */

import { noteSizeDefault } from '../../../src/canvas-engine/utils/noteSizeDefaults.js'
import { estimatedNoteFit, textLineMetrics } from '../../../src/canvas-engine/utils/noteContentFitCore.js'

const TEXT_FONT = 18
const TEXT_PAD = 16
const TEXT_MIN_W = 120
const TEXT_MAX_W = 640
// A single line of up to this many characters is a title: it stays on one line.
const TITLE_MAX_CHARS = 80
// A note whose box is at least this much taller than its text needs is shrunk to fit.
const SNUG_BELOW = 0.6

const finite = (value) => (Number.isFinite(Number(value)) && value !== '' && value !== null ? Number(value) : undefined)
const snap10 = (n) => Math.ceil(n / 10) * 10

/**
 * The box for a new text item. A title or heading (one short line) is as wide
 * as its words, so it never wraps; a width the model gave stays when it is
 * already wide enough. Longer text keeps the model's width, or the default.
 *
 * @param {string} text Markdown or plain text, as the model wrote it
 * @param {{ w?: unknown, h?: unknown, fontSize?: unknown }} given
 * @param {{ w: number, h: number }} fallback the type's default box
 * @returns {{ w: number, h: number }}
 */
export function textBoxSize(text, given = {}, fallback = { w: 320, h: 40 }) {
  const fontSize = finite(given.fontSize) ?? TEXT_FONT
  const givenW = finite(given.w)
  const givenH = finite(given.h)
  const lines = String(text ?? '').split('\n').filter((row) => row.trim())
  const title = lines.length === 1 && lines[0].trim().length <= TITLE_MAX_CHARS
  if (!title) return { w: givenW ?? fallback.w, h: givenH ?? fallback.h }
  const { lineWidth, lineHeight } = textLineMetrics(lines[0], fontSize)
  const needW = Math.min(TEXT_MAX_W, Math.max(TEXT_MIN_W, snap10(lineWidth * 1.1 + TEXT_PAD)))
  return { w: Math.max(givenW ?? 0, needW), h: givenH ? Math.max(givenH, lineHeight) : Math.max(fallback.h, lineHeight) }
}

const noteProps = (shape) => shape?.props || {}
const variantOf = (shape) => (noteProps(shape).variant === 'card' ? 'card' : 'sticky')
const defaultFontOf = (variant) => (variant === 'card' ? 14 : 36)
const NEIGHBOUR_RADIUS = 1200
const MAX_NEIGHBOURS = 8

function rectOf(shape) {
  return { x: shape?.x ?? 0, y: shape?.y ?? 0, w: shape?.w ?? 0, h: shape?.h ?? 0 }
}

function normalizeRef(ref) {
  if (!ref || finite(ref.x) === undefined || finite(ref.y) === undefined) return null
  return {
    x: Number(ref.x),
    y: Number(ref.y),
    w: Math.max(0, finite(ref.w ?? ref.width) ?? 0),
    h: Math.max(0, finite(ref.h ?? ref.height) ?? 0),
  }
}

function rectDistance(a, b) {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w))
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h))
  return Math.hypot(dx, dy)
}

function referenceRect(shapes, { beside, viewport, point }) {
  if (beside && shapes[beside]) return rectOf(shapes[beside])
  if (point && finite(point.x) !== undefined && finite(point.y) !== undefined) {
    return { x: Number(point.x), y: Number(point.y), w: 0, h: 0 }
  }
  return normalizeRef(viewport)
}

function nearestNotes(notes, ref) {
  if (!ref) return notes.length >= 2 ? notes : []
  const nearby = notes
    .map((shape) => ({ shape, dist: rectDistance(rectOf(shape), ref) }))
    .filter((entry) => entry.dist <= NEIGHBOUR_RADIUS)
    .sort((a, b) => (a.dist - b.dist) || String(a.shape.id).localeCompare(String(b.shape.id)))
    .slice(0, MAX_NEIGHBOURS)
    .map((entry) => entry.shape)
  return nearby.length >= 2 ? nearby : []
}

/** The notes whose look a new note should share, or [] when none are a fair guide. */
function siblingNotes(shapes, { into, beside, deleted, viewport, point }) {
  const live = (shape) => shape?.type === 'note' && !deleted.has(shape.id)
  if (into && shapes[into]) {
    return Object.values(shapes).filter((shape) => live(shape) && shape.parentId === into)
  }
  if (beside && live(shapes[beside])) return [shapes[beside]]
  if (!into) {
    // Nowhere in particular: look like the nearest notes around the landing area, when two or more agree.
    const loose = Object.values(shapes).filter(live)
    return nearestNotes(loose, referenceRect(shapes, { beside, viewport, point }))
  }
  // A new column (a frame made in this call): look like the cards in the board's other frames.
  // One card is no pattern; two or more are.
  const inFrames = Object.values(shapes).filter((shape) => live(shape) && shape.parentId && shapes[shape.parentId]?.type === 'frame')
  return inFrames.length >= 2 ? inFrames : []
}

function modalValue(values, threshold) {
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best = null
  for (const [value, count] of counts.entries()) {
    if (!best || count > best.count) best = { value, count }
  }
  return best && best.count >= threshold ? best : null
}

function medianNumber(nums) {
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function commonSize(notes) {
  const sized = notes.filter((shape) => finite(shape.w) > 0 && finite(shape.h) > 0)
  if (!sized.length) return null
  const need = Math.ceil(sized.length * 0.6)
  const exact = modalValue(sized.map((shape) => `${Math.round(shape.w)}x${Math.round(shape.h)}`), need)
  if (exact) {
    const [w, h] = exact.value.split('x').map(Number)
    return { w, h }
  }
  const medW = Math.round(medianNumber(sized.map((shape) => Number(shape.w))))
  const medH = Math.round(medianNumber(sized.map((shape) => Number(shape.h))))
  const coherent = sized.filter((shape) =>
    Math.abs(shape.w - medW) <= medW * 0.15 && Math.abs(shape.h - medH) <= medH * 0.25,
  ).length
  return coherent >= need ? { w: medW, h: medH } : null
}

function commonFontSize(notes, variant) {
  const need = Math.ceil(notes.length * 0.6)
  const dflt = defaultFontOf(variant)
  const effective = notes.map((shape) => finite(noteProps(shape).fontSize) ?? dflt)
  const best = modalValue(effective, need)
  if (!best) return { fontSize: undefined, matching: [] }
  const matching = notes.filter((shape) => (finite(noteProps(shape).fontSize) ?? dflt) === best.value)
  const hasExplicit = matching.some((shape) => finite(noteProps(shape).fontSize) !== undefined)
  return { fontSize: hasExplicit ? best.value : undefined, matching }
}

function commonProp(notes, key) {
  const need = Math.ceil(notes.length * 0.6)
  const best = modalValue(notes.map((shape) => noteProps(shape)[key] ?? null), need)
  return best && best.value !== null ? best.value : undefined
}

/** The shared scale and typography among `notes`, when most of them agree. */
function commonLook(notes, requestedVariant, { inheritVariant, minCount }) {
  if (notes.length < minCount) return null
  const need = Math.ceil(notes.length * 0.6)
  const modalVariant = inheritVariant ? modalValue(notes.map(variantOf), need) : null
  const variant = modalVariant?.value ?? requestedVariant
  const pool = notes.filter((shape) => variantOf(shape) === variant)
  if (pool.length < minCount) return null
  const { fontSize, matching } = commonFontSize(pool, variant)
  const size = commonSize(matching)
  return {
    variant,
    inheritedVariant: modalVariant?.value,
    fontSize,
    fontFamily: commonProp(pool, 'fontFamily'),
    textAlign: commonProp(pool, 'textAlign'),
    verticalAlign: commonProp(pool, 'verticalAlign'),
    w: size?.w,
    h: size?.h,
  }
}

function buildSiblingResult(look, change, inheritVariant) {
  const variant = inheritVariant ? look.inheritedVariant : undefined
  const { config, style } = inheritedType(look, change)
  const size = inheritedSize(look, change)
  const hasLook = Boolean(variant || size || Object.keys(config).length || Object.keys(style).length)
  if (!hasLook) return null
  return { ...(variant ? { variant } : {}), ...(size ? { size } : {}), config, style }
}

/**
 * What a new note takes from the notes around it: its kind, type and size.
 * Colour is never copied from neighbours. Only what the model left out is
 * filled in: a word the model gave always wins.
 *
 * @param {object} shapes the board's shapes
 * @param {{ into?: string|null, beside?: string|null, deleted?: Set<string>, viewport?: object|null, point?: { x: number, y: number }|null }} place
 * @param {object} change the model's create change
 * @returns {{ variant?: string, size?: { w: number, h: number }, config: object, style: object } | null}
 */
export function siblingLook(shapes, place, change = {}) {
  const notes = siblingNotes(shapes, { ...place, deleted: place.deleted ?? new Set() })
  const requested = change.variant ?? (change.type === 'card' ? 'card' : 'sticky')
  const inheritVariant = change.variant === undefined && Boolean(place.into)
  const minCount = (place.into || place.beside) ? 1 : 2
  const look = commonLook(notes, requested, { inheritVariant, minCount })
  return look ? buildSiblingResult(look, change, inheritVariant) : null
}

/** The type settings a new note takes from the common look, where the model gave none. */
function inheritedType(look, change) {
  const config = {}
  const style = {}
  if (change.fontSize === undefined && look.fontSize != null) config.fontSize = look.fontSize
  if (change.textAlign === undefined && look.textAlign) config.textAlign = look.textAlign
  if (change.verticalAlign === undefined && look.verticalAlign) config.verticalAlign = look.verticalAlign
  if (change.fontFamily === undefined && look.fontFamily) style.fontFamily = look.fontFamily
  return { config, style }
}

/** The common look's size, when it is not the kind's default and the model gave no size. */
function inheritedSize(look, change) {
  // The kind's own default size needs no sending: the board falls back to it.
  const dflt = noteSizeDefault(look.variant)
  const isDefault = look.w === dflt.w && look.h === dflt.h
  const sized = !isDefault && finite(change.w) === undefined && finite(change.h) === undefined && look.w > 0 && look.h > 0
  return sized ? { w: look.w, h: look.h } : undefined
}

/** The default box for a note of this kind. */
export const defaultNoteBox = (variant) => ({ ...noteSizeDefault(variant) })

/**
 * New notes the model gave a tall box for words that need a fraction of it:
 * each group of equal boxes is cut to what its fullest note needs, so a row
 * of cards stays one height and none is mostly empty.
 *
 * @param {Array<{ size: { w: number, h: number }, snug?: object, operation: object }>} entries
 */
export function snugNoteBoxes(entries) {
  const groups = new Map()
  for (const entry of entries) {
    if (!entry.snug) continue
    const key = `${entry.size.w}x${entry.size.h}`
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }
  for (const group of groups.values()) {
    const { h } = group[0].size
    const need = Math.max(...group.map((entry) => estimatedNoteFit.snugNoteHeight({ ...entry.snug, w: entry.size.w })))
    if (need > h * SNUG_BELOW) continue
    for (const entry of group) {
      // In place: the frame's item list shares this size object.
      entry.size.h = need
      entry.operation.params.config.h = need
    }
  }
}

const CAPTION_MAX_CHARS = 160
const CAPTION_GAP = 96

const plainOf = (shape) => String(shape?.props?.content ?? shape?.props?.label ?? shape?.props?.text ?? shape?.props?.htmlContent ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * The captions of a picture: short text or notes sitting just under it, centred on it.
 * A caption linked by meta.captionFor always counts. One closer to another picture
 * above it is that picture's, not this one's.
 *
 * @param {object} shapes the board's shapes
 * @param {string} imageId
 * @param {Set<string>} [skip] ids already going away
 * @returns {string[]}
 */
export function captionsOfImage(shapes, imageId, skip = new Set()) {
  const image = shapes[imageId]
  if (!image || image.type !== 'image') return []
  const others = Object.values(shapes).filter((shape) => shape?.type === 'image' && shape.id !== imageId && !skip.has(shape.id))
  return Object.values(shapes)
    .filter((shape) => shape && !skip.has(shape.id) && (shape.type === 'text' || shape.type === 'note'))
    .filter((shape) => shape.meta?.captionFor === imageId || isCaptionOf(shape, image, others))
    .map((shape) => shape.id)
}

const bottomOf = (shape) => (shape.y ?? 0) + (shape.h ?? 0)
const centreXOf = (shape) => (shape.x ?? 0) + (shape.w ?? 0) / 2

/** Sits just under the picture, centred on it. */
const isUnder = (picture, caption) => centreXOf(caption) >= picture.x && centreXOf(caption) <= picture.x + (picture.w ?? 0)
  && (caption.y ?? 0) >= bottomOf(picture) - 8 && (caption.y ?? 0) <= bottomOf(picture) + CAPTION_GAP

/** Another picture above this one whose bottom edge is closer to the text. */
const closerToOther = (shape, image, others) => others.some((other) => isUnder(other, shape) && bottomOf(other) > bottomOf(image) - 0.5
  && Math.abs((shape.y ?? 0) - bottomOf(other)) < Math.abs((shape.y ?? 0) - bottomOf(image)))

function isCaptionOf(shape, image, others) {
  const plain = plainOf(shape)
  if (!plain || plain.length > CAPTION_MAX_CHARS) return false
  if ((shape.parentId ?? null) !== (image.parentId ?? null) || !isUnder(image, shape)) return false
  return !closerToOther(shape, image, others)
}
