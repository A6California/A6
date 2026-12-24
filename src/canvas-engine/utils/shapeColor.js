/**
 * Shape colour words.
 *
 * Each shape type paints its colour from exactly one prop. Agents (Em, MCP)
 * use several words for colour; this module maps all of them onto the prop
 * that is drawn, and refuses values it cannot draw instead of falling back to
 * a default. Shared by the canvas adapter (writes) and the action executor
 * (receipts), so the write and the check can't disagree.
 *
 * Who builds decides the set (A6-587). Work an agent builds (Em, or an outside
 * agent over MCP) passes AGENT_BUILT, and a colour word that names a fill
 * resolves to the soft category set in boardTokens. Without it, words keep
 * the bright set people pick from. A hex, rgb or hsl value is drawn as given
 * either way, and line or text colours (arrows, text) keep the bright set,
 * because a pastel line or letter does not read on paper.
 *
 * Agent-built work also names colours by role (A6-589): "emphasis" is brick
 * (boardTokens EMPHASIS) on any shape as a line or a letter. As a fill it is
 * a call-out (A6-593): the pale EMPHASIS_TINT with a brick edge.
 */

import { CATEGORY, EMPHASIS, EMPHASIS_TINT, STROKE } from '../layout/boardTokens.js'

/** Context flag for colour words in agent-built work. */
export const AGENT_BUILT = Object.freeze({ agent: true })

/**
 * Agent-built line or letter colour (arrows, text, a shape's label): role
 * words resolve, colour words keep the bright set.
 */
export const AGENT_BUILT_LINE = Object.freeze({ agent: true, soft: false })

/** Colour roles agent-built work can name instead of a hue. */
export const COLOR_ROLE_HEX = Object.freeze({ emphasis: EMPHASIS })

/** The hex a role word ("emphasis") names, or undefined. */
export function roleColor(value) {
  if (typeof value !== 'string') return undefined
  return COLOR_ROLE_HEX[value.trim().toLowerCase()]
}

export const TLDRAW_COLORS = {
  black:      '#2A2929',
  white:      '#FFFFFF',
  grey:       '#D4D0CB',
  'light-violet': '#CEBFE8',
  violet:     '#B39ED6',
  blue:       '#7BB3D6',
  'light-blue': '#A8CDE8',
  yellow:     '#F5CA49',
  orange:     '#F5956B',
  green:      '#8ECFA0',
  'light-green': '#B5D46E',
  'light-red': '#F5A0A0',
  red:        '#E86B5F',
}

/**
 * The one prop each shape type actually paints its colour from. A colour word
 * on an edit (fill, color, background, fillHex) lands on this prop, so "make
 * it blue" means the same thing on every type. Types with no paintable colour
 * (images, portals) are absent: their colour edits are left unapplied, and the
 * executor reports them as ignored instead of claiming success.
 */
export const COLOR_PROP_BY_TYPE = {
  frame: 'background',
  document: 'background',
  'text-document': 'background',
  note: 'color',
  text: 'color',
  primitive: 'fill',
  mindnode: 'fill',
  arrow: 'color',
  line: 'color',
}

export const COLOR_WORDS_BY_PROP = {
  background: ['background', 'fill', 'fillHex', 'color'],
  color: ['color', 'fill', 'fillHex', 'background'],
  fill: ['fill', 'fillHex', 'color', 'background'],
}

// Agents say "light blue", "purple", "soft yellow" for the soft set too.
const CATEGORY_ALIASES = { grey: 'gray', purple: 'violet' }

/** The soft category hex a colour word names, or undefined. */
export function categoryColor(value) {
  if (typeof value !== 'string') return undefined
  const name = value.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/^(light|pale|soft)-/, '')
  return CATEGORY[CATEGORY_ALIASES[name] || name]
}

/**
 * Edit-time colour: a value we can draw, or undefined. Never a silent fallback.
 * `{ agent: true }` (AGENT_BUILT) reads role words ("emphasis") and a fill's
 * colour word from the soft set; `soft: false` (AGENT_BUILT_LINE) keeps the
 * role words but the bright set.
 */
export function resolveEditColor(value, { agent = false, soft = agent } = {}) {
  if (typeof value !== 'string') return undefined
  const v = value.trim()
  // Empty clears to the type's default (the mind-map "Default" swatch and
  // Em's fill: "none" on a mind-map node both send it).
  if (!v) return ''
  if (v === 'none' || v === 'transparent') return v
  if (/^(#|rgb|hsl)/i.test(v)) return v
  if (agent) {
    const role = roleColor(v)
    if (role) return role
  }
  if (agent && soft) {
    const category = categoryColor(v)
    if (category) return category
  }
  // "light blue", "Light-Blue" and "gray" name the same palette colours.
  const name = v.toLowerCase().replace(/[\s_]+/g, '-').replace(/gray/g, 'grey')
  return TLDRAW_COLORS[name]
}

/** Types whose colour prop is a fill (a pastel reads); the rest draw a line or letters. */
const FILL_COLOR_TYPES = new Set(['frame', 'document', 'text-document', 'note', 'primitive', 'mindnode'])

export function isFillColorType(type) {
  return FILL_COLOR_TYPES.has(type)
}

/** Fill types that draw an edge, so emphasis can mark them with one. */
const EDGE_TYPES = new Set(['frame', 'primitive'])

export function colorPatchForType(type, props = {}, { agent = false } = {}) {
  const prop = COLOR_PROP_BY_TYPE[type]
  if (!prop) return {}
  const word = COLOR_WORDS_BY_PROP[prop].find(key => props[key] !== undefined)
  if (!word) return {}
  // Emphasis as a fill is a call-out, not a block (A6-593): a pale brick tint
  // with a brick edge, so its text stays readable and it does not drown the view.
  if (agent && isFillColorType(type) && roleColor(props[word]) === EMPHASIS) {
    return {
      [prop]: EMPHASIS_TINT,
      ...(EDGE_TYPES.has(type) ? { stroke: EMPHASIS, strokeWidth: STROKE.regular } : {}),
    }
  }
  const resolved = resolveEditColor(props[word], { agent, soft: agent && isFillColorType(type) })
  if (resolved === undefined) return {}
  return { [prop]: type === 'frame' && resolved === 'none' ? 'transparent' : resolved }
}

/** True when an edit's props carry any colour word. */
export function hasColorWord(props = {}) {
  return ['background', 'fill', 'fillHex', 'color'].some(key => props[key] !== undefined)
}
