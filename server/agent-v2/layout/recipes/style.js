/**
 * A person's look over a layout recipe's defaults (A6-587).
 *
 * Precedence, highest first: (1) what the person asks this turn (the
 * recipe's `style` input), (2) what they asked earlier on this board (on a
 * redo, the style stored in meta.recipe, merged under this turn's), (3) their
 * saved preference (a saved style card: composeLayout resolves the palette
 * roles and type from it, for anything (1) and (2) leave unset), (4) the
 * recipe's defaults, (5) the board tokens. Keep (2) above (3): a look the
 * person asked for on this board must not snap back to their general card.
 *
 * `style` keys: emphasis (#hex), palette (category name → #hex, or a list
 * of #hex in category order), font ("rule" | "sans" | "serif"), fills
 * (surface, paper, ink, white, rule → #hex), density ("airy" | "normal" |
 * "compact": every spacing step moves one up or down), type (step name →
 * px). Unknown keys and bad values are ignored with a note, never an error.
 *
 * Structure never moves with the look: members stay equal and aligned, gaps
 * never go under their (shifted) step, containers grow instead of squeeze.
 */

import { CATEGORY, EMPHASIS, SPACE, TYPE } from '../../../../src/canvas-engine/layout/boardTokens.js'

export const STYLE_KEYS = ['emphasis', 'palette', 'font', 'fills', 'density', 'type']
const FILL_ROLES = ['surface', 'paper', 'ink', 'white', 'rule']
const FONTS = ['rule', 'sans', 'serif']
const DENSITIES = ['airy', 'normal', 'compact']
const STEPS = ['xs', 's', 'm', 'l', 'xl']
// Airy past xl: one more step on the same ratio as l → xl.
const XXL = SPACE.xl * 1.5
/** Category order A6 assigns tags and groups in when the recipe names none. */
export const CATEGORY_ORDER = ['blue', 'green', 'yellow', 'orange', 'violet', 'teal', 'pink', 'red']

const isHex = v => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim())
const hex = v => v.trim().toLowerCase()

/**
 * Clean a `style` input into what the recipe draws with.
 * @returns {{ look: object, notes: string[], style: object }} `style` is the
 *   cleaned input (what meta.recipe stores), `look` the resolved choices.
 */
export function resolveRecipeStyle(raw) {
  const notes = []
  const style = {}
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (raw !== undefined && raw !== null && input !== raw) notes.push('style should be an object; ignored it.')
  for (const key of Object.keys(input)) {
    if (!STYLE_KEYS.includes(key)) notes.push(`style.${key} is not a style A6 knows (${STYLE_KEYS.join(', ')}); ignored it.`)
  }

  if (input.emphasis !== undefined) {
    if (isHex(input.emphasis)) style.emphasis = hex(input.emphasis)
    else notes.push('style.emphasis takes a #rrggbb colour; kept brick.')
  }

  const palette = {}
  if (Array.isArray(input.palette)) {
    input.palette.forEach((v, i) => {
      if (isHex(v) && CATEGORY_ORDER[i]) palette[CATEGORY_ORDER[i]] = hex(v)
      else notes.push(`style.palette[${i}] is not a #rrggbb colour; ignored it.`)
    })
  } else if (input.palette && typeof input.palette === 'object') {
    for (const [name, v] of Object.entries(input.palette)) {
      if (!CATEGORY[name]) notes.push(`style.palette.${name} is not a category (${Object.keys(CATEGORY).join(', ')}); ignored it.`)
      else if (!isHex(v)) notes.push(`style.palette.${name} takes a #rrggbb colour; ignored it.`)
      else palette[name] = hex(v)
    }
  } else if (input.palette !== undefined) notes.push('style.palette takes { category: "#hex" } or a list of #hex; ignored it.')
  if (Object.keys(palette).length) style.palette = palette

  if (input.font !== undefined) {
    if (FONTS.includes(input.font)) style.font = input.font
    else notes.push(`style.font takes ${FONTS.join(', ')}; kept the rule (serif words, sans interface).`)
  }

  const fills = {}
  if (input.fills && typeof input.fills === 'object') {
    for (const [role, v] of Object.entries(input.fills)) {
      if (!FILL_ROLES.includes(role)) notes.push(`style.fills.${role} is not a fill A6 knows (${FILL_ROLES.join(', ')}); ignored it.`)
      else if (!isHex(v)) notes.push(`style.fills.${role} takes a #rrggbb colour; ignored it.`)
      else fills[role] = hex(v)
    }
  } else if (input.fills !== undefined) notes.push('style.fills takes { surface | paper | ink | white | rule: "#hex" }; ignored it.')
  if (Object.keys(fills).length) style.fills = fills

  if (input.density !== undefined) {
    if (DENSITIES.includes(input.density)) style.density = input.density
    else notes.push(`style.density takes ${DENSITIES.join(', ')}; kept normal.`)
  }

  const type = {}
  if (input.type && typeof input.type === 'object') {
    for (const [step, v] of Object.entries(input.type)) {
      const px = Number(v)
      if (!TYPE[step]) notes.push(`style.type.${step} is not a type step (${Object.keys(TYPE).join(', ')}); ignored it.`)
      else if (!(px >= 8 && px <= 200)) notes.push(`style.type.${step} takes px from 8 to 200; ignored it.`)
      else type[step] = Math.round(px)
    }
  } else if (input.type !== undefined) notes.push('style.type takes { step: px }; ignored it.')
  if (Object.keys(type).length) style.type = type

  return { style, notes, look: lookFor(style) }
}

/**
 * The resolved look a recipe draws with. Colours stay palette roles unless
 * the person set them, so a saved style card still decides them (precedence 3).
 */
function lookFor(style) {
  const shift = style.density === 'airy' ? 1 : style.density === 'compact' ? -1 : 0
  // Any colour the person set makes contrast advisory: their colours are kept
  // as asked, and the receipt says once when text reads badly.
  const colours = Boolean(style.emphasis || style.palette || style.fills)
  return {
    colours,
    emphasis: style.emphasis || EMPHASIS,
    fill: role => style.fills?.[role] || role,
    category: name => style.palette?.[name] || (CATEGORY[name] ? name : (isHex(name || '') ? hex(name) : name)),
    /** A spacing step, moved by density; never below xs, never zero. */
    space(step) {
      if (!shift) return step
      const i = STEPS.indexOf(step)
      if (i < 0) return step
      const j = i + shift
      if (j >= STEPS.length) return XXL
      return STEPS[Math.max(0, j)]
    },
    /** The px for a type step when the person set one. */
    size: step => style.type?.[step],
    /** Face for the user's words and for interface text. */
    font: kind => (style.font === 'sans' || style.font === 'serif' ? style.font : kind === 'interface' ? 'sans' : undefined),
    /**
     * Text props: under a colour override every text carries its tone and
     * keeps it (exactTone), so A6 does not correct a colour the person chose.
     */
    tone(role) {
      return colours ? { tone: role, exactTone: true } : {}
    },
    /** A colour the recipe means (the emphasis heading, a button label): always set, kept exactly under an override. */
    mark(value) {
      return { tone: value, ...(colours ? { exactTone: true } : {}) }
    },
  }
}
