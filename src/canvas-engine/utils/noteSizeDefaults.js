/**
 * Canonical default sizes for authored shapes — notes (sticky + card) and the
 * plain boxes below.
 *
 * One conceptual object → one default size, whether created by the toolbar,
 * context menu, or Em `create_shape`. Apply at creation only — never resize
 * existing shapes on load.
 *
 * Why these values: A6 is a paper size, so containers take A-paper sizes, each
 * a √2 step from the next (one is the next folded in half): index card A6
 * portrait, document A4 portrait, frame A2 landscape. A sticky stays a small
 * square, the quick thought (240, 3 grid cells). See PAPER below.
 *
 * Server tools may import this module (same pattern as connectorRouting /
 * labelFit). Keep note/card keys here so createShape SIZE_DEFAULTS cannot drift.
 * Browser-only deps are forbidden in this file.
 */

/** @typedef {'sticky' | 'card'} NoteVariant */

/**
 * The A-paper chain in board px, portrait (w × h). Each step is the one above
 * it folded in half; long sides run 340 · 480 · 680 · 960 · 1360 · 1920, ratio
 * about 1.41 (√2). Landscape is the same pair swapped.
 */
export const PAPER = Object.freeze({
  A6: Object.freeze({ w: 340, h: 480 }),
  A5: Object.freeze({ w: 480, h: 680 }),
  A4: Object.freeze({ w: 680, h: 960 }),
  A3: Object.freeze({ w: 960, h: 1360 }),
  A2: Object.freeze({ w: 1360, h: 1920 }),
})

/** @type {Readonly<{ sticky: { w: number, h: number }, card: { w: number, h: number } }>} */
export const NOTE_SIZE_DEFAULTS = Object.freeze({
  sticky: Object.freeze({ w: 240, h: 240 }),
  // An index card: A6 portrait, room to write.
  card: PAPER.A6,
})

/**
 * Em `create_shape` type → default size.
 * Tool type `note` maps to sticky; `card` maps to card (still a note shape).
 *
 * @type {Readonly<{ note: { w: number, h: number }, card: { w: number, h: number } }>}
 */
export const CREATE_SHAPE_NOTE_SIZES = Object.freeze({
  note: NOTE_SIZE_DEFAULTS.sticky,
  card: NOTE_SIZE_DEFAULTS.card,
})

/**
 * @param {NoteVariant | string | null | undefined} variant
 * @returns {{ w: number, h: number }}
 */
export function noteSizeDefault(variant) {
  return variant === 'card' ? NOTE_SIZE_DEFAULTS.card : NOTE_SIZE_DEFAULTS.sticky
}

/**
 * Plain boxes that are not notes but are still authored by both the toolbar and
 * Em, so they need the same one-object-one-size rule (A6-366).
 *
 * Document is an A4 page, sized for reading a whole article. Frame is A2
 * landscape: it holds a document and an A4 landscape sheet side by side with
 * room around them. Text is a one-line heading box (32px type) that content
 * fit grows from.
 *
 * @type {Readonly<{ text: { w: number, h: number }, document: { w: number, h: number }, frame: { w: number, h: number } }>}
 */
export const PLAIN_BOX_SIZE_DEFAULTS = Object.freeze({
  text: Object.freeze({ w: 480, h: 48 }),
  document: PAPER.A4,
  frame: Object.freeze({ w: PAPER.A2.h, h: PAPER.A2.w }),
})

/** New index cards: warm paper stock, between the white document and the bright sticky. */
export const CARD_PAPER = '#F7F1E6'
