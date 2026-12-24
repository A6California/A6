/**
 * Board tokens — the fixed look of what Em and outside agents draw on a board.
 *
 * One source for spacing, neutrals, radii and strokes in board px at 100%
 * zoom (A6-587). Em names the structure; A6 picks these values. Pages with a
 * fixed print shape (postcard, poster) still scale from the page; boards use
 * the fixed steps so two boards side by side match.
 *
 * Server code imports this module (the noteSizeDefaults.js pattern), so
 * browser-only deps are forbidden in this file.
 *
 * Decided with design (A6-587): brick is the one emphasis colour, agent-built
 * work takes the soft category set (people keep the bright picker), and type
 * is serif for the user's words and sans for the interface.
 */

/** Spacing words of the layout tree, in px. 8px base. */
export const SPACE = Object.freeze({
  none: 0,
  xs: 8, // label to its content
  s: 16, // items inside a group
  m: 24, // between groups; cell padding
  l: 40, // between regions; around a group panel
  xl: 80, // around the whole board; between screens (the canvas grid cell)
})

/**
 * Neutral palette. `muted` is #5E5955 (6.5:1 on paper), not the old
 * #7A7472 (4.3:1), so captions and labels pass AA at small sizes.
 * `rule` is for hairlines and borders, never for text.
 */
export const NEUTRALS = Object.freeze({
  paper: '#FBF8F4',
  surface: '#F3ECE7',
  white: '#FFFFFF',
  rule: '#BDB5AF',
  muted: '#5E5955',
  ink: '#1A1917',
})

/** Corner radii in px. */
export const RADIUS = Object.freeze({
  none: 0,
  s: 8, // fields, buttons, cards
  m: 16, // panels, quadrants
  device: 44, // phone screens
  pill: 999, // tags, chips
})

/** Stroke widths in px. Regular is 2: 1.5 blurs at 100% zoom. */
export const STROKE = Object.freeze({
  hairline: 1,
  regular: 2,
  bold: 3,
})

/**
 * The one emphasis colour: brick. It marks the one highlight on a view: a
 * 3px left edge, a dot, a heading, a link. White on it is 6.0:1, on paper
 * 5.7:1. The one primary thing (a primary button) is the ink block instead:
 * ink fill, white text. Emphasis is never a second fill colour.
 */
export const EMPHASIS = '#B4361C'

/**
 * Emphasis as a fill (A6-593): a pale brick tint with a brick edge, so a
 * marked chip or box is called out without becoming the only thing on the
 * view. Ink and muted text both read on it (13:1 and 5.4:1).
 */
export const EMPHASIS_TINT = '#F8E1D9'

/**
 * Default editorial tonal ramp for charts, pies, timelines and diagrams:
 * ONE sharp Brick hero (#B4361C) stepping across warm Ink-to-Stone neutrals.
 * Avoids multi-hue "muted rainbow" chart clutter by default.
 */
export const EDITORIAL_TONAL_RAMP = Object.freeze([
  EMPHASIS, // #B4361C hero signal
  '#2B2927', // deep ink
  '#5E5955', // AA muted ink
  '#8C867E', // warm mid-grey
  '#B8B3AC', // warm stone
  '#DDD8D0', // light stone
  '#EFECE7', // whisper stone
])

/**
 * Editorial print-ink accents for diagrams, charts, Mermaid and SVG graphics.
 * Brick (#B4361C) leads as A6's single primary accent; Petrol, Pine, Brass
 * and Taupe are opt-in companions when a user explicitly asks for extra hues.
 */
export const EDITORIAL_ACCENTS = Object.freeze({
  brick: EMPHASIS,
  brickTint: EMPHASIS_TINT,
  petrol: '#2C5570',
  petrolTint: '#E5EEF4',
  pine: '#3B6E57',
  pineTint: '#E6F0EB',
  brass: '#C9971A',
  brassTint: '#FCEFC4',
  taupe: '#8C8279',
  taupeTint: '#EFECE8',
})

/**
 * Category colours: the soft set. Whenever an agent builds (Em, or an outside
 * agent over MCP), colour words resolve here, so the word Em says and the hex
 * the playbook teaches are the same colour. Ink text only (9.9:1 or better).
 * Colour means group: eight categories, then gray for "other".
 *
 * Stickies a person makes keep the bright set and the picker
 * (shapes/NoteShape.jsx NOTE_COLORS). A person's own hex is never changed.
 */
export const CATEGORY = Object.freeze({
  yellow: '#FFE299',
  orange: '#FFD3A8',
  red: '#FFB8A8',
  pink: '#FFA8DB',
  violet: '#D3BDFF',
  blue: '#A8DAFF',
  teal: '#B3F4EF',
  green: '#B3EFBD',
  gray: '#E6E6E6',
})

const sans = 'sans'
const serif = 'serif'

/**
 * Type scale, board px at 100% zoom (ratio about 1.33). Serif carries the
 * user's words (titles, items, notes, body); sans carries the interface
 * (labels, structural headings, axis text, captions, wireframe text).
 * lineHeight is in px; letterSpacing in em.
 */
export const TYPE = Object.freeze({
  meta: Object.freeze({ fontFamily: sans, fontSize: 12, lineHeight: 16, fontWeight: 500 }),
  label: Object.freeze({ fontFamily: sans, fontSize: 14, lineHeight: 18, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.06 }),
  body: Object.freeze({ fontFamily: serif, fontSize: 18, lineHeight: 26, fontWeight: 400 }),
  heading: Object.freeze({ fontFamily: sans, fontSize: 24, lineHeight: 30, fontWeight: 600 }),
  section: Object.freeze({ fontFamily: serif, fontSize: 32, lineHeight: 38, fontWeight: 500 }),
  title: Object.freeze({ fontFamily: serif, fontSize: 40, lineHeight: 44, fontWeight: 500 }),
  display: Object.freeze({ fontFamily: serif, fontSize: 56, lineHeight: 60, fontWeight: 500 }),
})
