/**
 * Pure geometry and anchor helpers for comment pin dragging and on-board reply
 * card placement. Kept pure so unit tests cover edge clamping and re-attaching
 * without a DOM.
 */

import { anchorPin, shapeLabel } from '../../../shared/commentPins.js'
import { KIND_WORDS } from '../../../shared/boardGlance.js'

/** Screen-pixel dead zone before a press on a pin becomes a drag. */
export const PIN_DRAG_THRESHOLD = 5

export const CARD_WIDTH = 304
export const CARD_HEIGHT_ESTIMATE = 300
export const COMPOSER_WIDTH = 298
export const COMPOSER_HEIGHT_ESTIMATE = 140
const CARD_MARGIN = 12
const PIN_RIGHT_GAP = 32
const PIN_LEFT_GAP = 10
const PIN_TOP_OFFSET = 28

function clamp(value, min, max) {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

/**
 * Place the on-board comment card next to its pin in viewport coordinates.
 * Prefers the right side of the pin; flips left if it would clip the right edge,
 * and clamps vertically inside the canvas viewport.
 */
export function placeCommentCard({
  pinLeft,
  pinTop,
  viewportW = 0,
  viewportH = 0,
  cardW = CARD_WIDTH,
  cardH = CARD_HEIGHT_ESTIMATE,
}) {
  let left = pinLeft + PIN_RIGHT_GAP
  let top = pinTop - PIN_TOP_OFFSET
  if (viewportW > 0) {
    const fitsRight = left + cardW + CARD_MARGIN <= viewportW
    const leftCandidate = pinLeft - cardW - PIN_LEFT_GAP
    if (!fitsRight && leftCandidate >= CARD_MARGIN) {
      left = leftCandidate
    }
    left = clamp(left, CARD_MARGIN, viewportW - cardW - CARD_MARGIN)
  }
  if (viewportH > 0) {
    top = clamp(top, CARD_MARGIN, viewportH - cardH - CARD_MARGIN)
  }
  return { left: Math.round(left), top: Math.round(top) }
}

/**
 * Place the draft comment composer next to its pin inside the comment layer.
 * Flips left near the right edge and clamps inside viewport bounds so
 * `.nce-comment-layer { overflow: hidden }` never clips it.
 */
export function placeCommentComposer({
  pinLeft,
  pinTop,
  viewportW = 0,
  viewportH = 0,
  composerW = COMPOSER_WIDTH,
  composerH = COMPOSER_HEIGHT_ESTIMATE,
}) {
  return placeCommentCard({
    pinLeft,
    pinTop,
    viewportW,
    viewportH,
    cardW: composerW,
    cardH: composerH,
  })
}

/** Hover preview geometry, in screen pixels (matches .nce-comment-pin__card). */
const PREVIEW_GAP = 32
const PREVIEW_HOVER_SCALE = 1.08
const PIN_SIZE = 26

/**
 * Choose where a pin's hover preview opens so it stays inside the canvas.
 * Prefers right of the pin and above its baseline; flips left when it would
 * run past the right edge (under the Em panel) and below when it would run off
 * the top. `previewW` / `previewH` are the preview's unscaled size.
 */
export function placePinPreview({ pinLeft, pinTop, previewW, previewH, viewportW = 0 }) {
  const w = previewW * PREVIEW_HOVER_SCALE
  const h = previewH * PREVIEW_HOVER_SCALE
  const gap = PREVIEW_GAP * PREVIEW_HOVER_SCALE
  const fitsRight = !viewportW || pinLeft + gap + w + CARD_MARGIN <= viewportW
  const fitsLeft = pinLeft + (PIN_SIZE - PREVIEW_GAP) * PREVIEW_HOVER_SCALE - w >= CARD_MARGIN
  const side = !fitsRight && fitsLeft ? 'left' : 'right'
  // The pin sits above its anchor (pinTop); the preview's bottom lines up with it.
  const fitsAbove = pinTop - h >= CARD_MARGIN
  return { side, below: !fitsAbove }
}

/**
 * Build the pin update patch for dropping a pin at `point`, attached to `shape`
 * when dropped over one or detached to empty canvas when `shape` is null.
 */
export function buildPinMovePatch(point, shape = null) {
  const anchor = anchorPin(point, shape)
  const label = shape ? (shapeLabel(shape) || KIND_WORDS[shape.type] || 'shape') : ''
  return { ...anchor, label }
}

/** Snapshot a pin's anchor before a drag so Cmd+Z can restore it exactly. */
export function capturePinAnchor(pin, position) {
  return {
    x: Math.round(position?.x ?? pin?.x ?? 0),
    y: Math.round(position?.y ?? pin?.y ?? 0),
    shapeId: pin?.shapeId || null,
    dx: pin?.shapeId ? Math.round(pin.dx || 0) : 0,
    dy: pin?.shapeId ? Math.round(pin.dy || 0) : 0,
    label: pin?.label || '',
  }
}

/** True when two anchor snapshots represent the same spot and shape attachment. */
export function isSamePinAnchor(a, b) {
  if (!a || !b) return false
  return a.x === b.x
    && a.y === b.y
    && (a.shapeId || null) === (b.shapeId || null)
    && (a.dx || 0) === (b.dx || 0)
    && (a.dy || 0) === (b.dy || 0)
}
