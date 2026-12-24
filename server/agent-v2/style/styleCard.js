/**
 * Style card — a reusable visual style Em reads from reference images.
 *
 * A style is data, not code. Em looks at one or more references and writes a
 * card: palette, type pairing, grid, spacing, hierarchy, line character,
 * recurring motifs, diagram language and an illustration brief. The card lives
 * in the vault (`styles/{id}.json`) so the person can read, edit and reuse it.
 *
 * The layout compiler never reads a card directly. `tokensFromStyleCard`
 * turns it into the same token shape as `layout/editorialTokens.js`, so any
 * template can be drawn in any style.
 *
 * Canvas text only has three families (serif, sans, mono). The card keeps the
 * reference's real character ("high-contrast transitional serif") as words,
 * and maps it onto the closest family for drawing.
 */

import { PALETTE, TYPOGRAPHY } from '../layout/editorialTokens.js'
import { normalizeLayoutTree } from '../layout/layoutTree.js'
import { NEUTRALS } from '../../../src/canvas-engine/layout/boardTokens.js'
import { hexLuminance } from '../../../src/canvas-engine/utils/colorContrast.js'

export const STYLE_CARD_FORMAT = 1

export const FONT_FAMILIES = ['serif', 'sans', 'mono']
export const TYPE_ROLES = ['display', 'heading', 'body', 'label', 'emphasis']

/** A blank card's name. It names the style, never a page on the board. */
export const UNTITLED_STYLE = 'Untitled style'
const CASES = ['sentence', 'title', 'upper', 'lower']
const TRACKING = ['tight', 'normal', 'wide']
const TRACKING_EM = { tight: -0.02, normal: 0, wide: 0.08 }
const TRACKING_MIN_EM = -0.1
const TRACKING_MAX_EM = 0.4
const TONES = ['ink', 'muted', 'accent']
const DENSITY = ['airy', 'balanced', 'dense']
const ALIGN = ['left', 'center', 'mixed']
const LINE_WEIGHT = ['hairline', 'regular', 'bold']
const LINE_CHARACTER = ['clean', 'sketchy', 'none']
const CORNERS = ['square', 'rounded', 'pill', 'mixed']
const IMAGERY = ['none', 'photo', 'illustration', 'mixed']
const ORIENTATION = ['portrait', 'landscape', 'square']
const CONFIDENCE = ['low', 'medium', 'high']

export const DIAGRAM_KINDS = [
  'flow', 'loop', 'tree', 'pyramid', 'steps', 'columns', 'comparison',
  'timeline', 'cluster', 'spectrum', 'layers', 'cycle', 'hub', 'list', 'none',
]

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

const DEFAULT_TYPE = {
  display: { family: 'serif', weight: 500, case: 'title', tracking: 'tight', scale: 3.2, italic: false },
  heading: { family: 'sans', weight: 600, case: 'upper', tracking: 'wide', scale: 1.2, italic: false },
  body: { family: 'serif', weight: 400, case: 'sentence', tracking: 'normal', scale: 1, italic: false },
  label: { family: 'sans', weight: 500, case: 'upper', tracking: 'wide', scale: 0.8, italic: false },
  emphasis: { family: 'serif', weight: 500, case: 'sentence', tracking: 'normal', scale: 1.3, italic: true },
}

function text(value, max = 160) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max).trim()
}

function oneOf(value, allowed, fallback) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return allowed.includes(v) ? v : fallback
}

function num(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function hex(value, fallback) {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!HEX_RE.test(v)) return fallback
  if (v.length === 4) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toUpperCase()
  return v.toUpperCase()
}

function textList(value, { max = 8, len = 120 } = {}) {
  if (!Array.isArray(value)) return []
  return value.map(item => text(item, len)).filter(Boolean).slice(0, max)
}

/** Map free words ("geometric grotesk", "typewriter") onto a drawable family. */
export function familyFromWords(value, fallback = 'sans') {
  const v = String(value || '').toLowerCase()
  if (FONT_FAMILIES.includes(v)) return v
  if (/mono|typewriter|courier|code|fixed/.test(v)) return 'mono'
  if (/sans|grotesk|grotesque|geometric|helvetica|neo|humanist sans|rounded/.test(v)) return 'sans'
  if (/serif|didone|transitional|garamond|caslon|old.?style|slab|roman|book/.test(v)) return 'serif'
  if (/hand|script|marker|brush/.test(v)) return 'sans'
  return fallback
}

export function slugifyStyleName(name) {
  const slug = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || 'style'
}

/**
 * Tracking is a number in em (−0.03 = 3% tighter) or a word. A number wins
 * because it carries what the reader measured; words stay for older cards.
 */
function normalizeTracking(value, fallback) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\s*-?\d*\.?\d+\s*$/.test(value) ? Number(value) : NaN)
  if (Number.isFinite(n)) return Math.round(Math.min(TRACKING_MAX_EM, Math.max(TRACKING_MIN_EM, n)) * 200) / 200
  return oneOf(value, TRACKING, fallback)
}

/** Letter spacing in em for a role's tracking (number or word). */
export function trackingEm(tracking) {
  if (typeof tracking === 'number' && Number.isFinite(tracking)) return tracking
  return TRACKING_EM[tracking] ?? 0
}

function normalizeTypeRole(raw, fallback) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const character = text(r.character || r.font || r.description, 140)
  return {
    family: familyFromWords(r.family || character, fallback.family),
    character,
    weight: Math.round(num(r.weight, 100, 900, fallback.weight) / 50) * 50,
    case: oneOf(r.case, CASES, fallback.case),
    tracking: normalizeTracking(r.tracking, fallback.tracking),
    scale: Math.round(num(r.scale, 0.5, 8, fallback.scale) * 100) / 100,
    italic: typeof r.italic === 'boolean' ? r.italic : fallback.italic,
    // Which palette colour the role is set in, when the reference says so.
    ...(TONES.includes(r.tone) ? { tone: r.tone } : {}),
  }
}

function normalizeMotif(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = slugifyStyleName(raw.id || raw.name || raw.role)
  const description = text(raw.description || raw.look, 160)
  if (!description) return null
  return {
    id,
    role: text(raw.role, 40) || id,
    description,
    position: text(raw.position, 60),
    repeats: raw.repeats === true || raw.repeats === 'every-page',
  }
}

/**
 * Palette with board-token defaults (A6-587). A card that names a role keeps
 * it; a role it leaves out takes the token, so a blank card's panels are
 * visible (surface ≠ paper), its rules are hairline grey, not ink, and its
 * muted text passes AA. One exception: on a dark paper the light surface
 * token would glare, so surface falls back to the paper as before.
 */
function normalizePalette(raw = {}) {
  const ink = hex(raw.ink, NEUTRALS.ink)
  const paper = hex(raw.paper || raw.background, NEUTRALS.paper)
  return {
    paper,
    ink,
    muted: hex(raw.muted, NEUTRALS.muted),
    surface: hex(raw.surface || raw.panel, hexLuminance(paper) < 0.45 ? paper : NEUTRALS.surface),
    rule: hex(raw.rule || raw.line, NEUTRALS.rule),
    accents: (Array.isArray(raw.accents) ? raw.accents : [])
      .map(value => hex(value, null))
      .filter(Boolean)
      .slice(0, 8),
  }
}

/**
 * Validate and fill a style card from untrusted input (a vision reply or a
 * hand-edited vault file). Never throws; unknown values fall back to defaults
 * and are listed in `card.notes` so Em can say what she guessed.
 */
export function normalizeStyleCard(raw, { id, name, sources } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const cardName = text(name || r.name, 80) || UNTITLED_STYLE
  const notes = []

  const typeIn = r.type && typeof r.type === 'object' ? r.type : {}
  const type = {}
  for (const role of TYPE_ROLES) {
    if (!typeIn[role]) notes.push(`type.${role} not seen; using default`)
    type[role] = normalizeTypeRole(typeIn[role], DEFAULT_TYPE[role])
  }

  const g = r.grid && typeof r.grid === 'object' ? r.grid : {}
  const sp = r.spacing && typeof r.spacing === 'object' ? r.spacing : {}
  const ln = r.line && typeof r.line === 'object' ? r.line : {}
  const fmt = r.format && typeof r.format === 'object' ? r.format : (r.page && typeof r.page === 'object' ? r.page : {})
  const dg = r.diagrams && typeof r.diagrams === 'object' ? r.diagrams : {}
  const il = r.illustration && typeof r.illustration === 'object' ? r.illustration : {}

  const preferred = (Array.isArray(dg.preferred) ? dg.preferred : [])
    .map(value => oneOf(value, DIAGRAM_KINDS, null))
    .filter(Boolean)

  const card = {
    format: STYLE_CARD_FORMAT,
    id: slugifyStyleName(id || r.id || cardName),
    name: cardName,
    about: text(r.about || r.summary, 320),
    confidence: oneOf(r.confidence, CONFIDENCE, 'medium'),
    sources: Array.isArray(sources) ? sources.slice(0, 16) : (Array.isArray(r.sources) ? r.sources.slice(0, 16) : []),
    page: {
      orientation: oneOf(fmt.orientation, ORIENTATION, 'portrait'),
      aspect: text(fmt.aspect, 12) || '4:5',
      series: fmt.series === true,
    },
    palette: normalizePalette(r.palette),
    type,
    grid: {
      columns: Math.round(num(g.columns, 1, 12, 1)),
      margin: Math.round(num(g.margin, 0, 0.25, 0.08) * 1000) / 1000,
      gutter: Math.round(num(g.gutter, 0, 0.1, 0.03) * 1000) / 1000,
      align: oneOf(g.align, ALIGN, 'left'),
    },
    spacing: {
      density: oneOf(sp.density, DENSITY, 'balanced'),
      unit: Math.round(num(sp.unit, 0.005, 0.08, 0.02) * 1000) / 1000,
    },
    hierarchy: textList(r.hierarchy, { max: 12, len: 40 }),
    line: {
      weight: oneOf(ln.weight, LINE_WEIGHT, 'regular'),
      character: oneOf(ln.character, LINE_CHARACTER, 'clean'),
      corners: oneOf(ln.corners, CORNERS, 'square'),
    },
    motifs: (Array.isArray(r.motifs) ? r.motifs : []).map(normalizeMotif).filter(Boolean).slice(0, 12),
    diagrams: {
      preferred: [...new Set(preferred)].slice(0, 8),
      look: text(dg.look || dg.description, 320),
    },
    imagery: oneOf(r.imagery, IMAGERY, 'none'),
    illustration: {
      use: il.use === true || r.imagery === 'illustration',
      brief: text(il.brief || il.description, 280),
      palette: (Array.isArray(il.palette) ? il.palette : []).map(value => hex(value, null)).filter(Boolean).slice(0, 6),
      size: text(il.size, 40),
    },
    variation: text(r.variation, 280),
    avoid: textList(r.avoid || r.donts, { max: 8 }),
    notes,
  }

  // Where things sit on a typical page, as a layout tree (layout/layoutTree.js).
  const structure = normalizeLayoutTree(r.structure).tree
  if (structure) card.structure = structure

  if (!r.palette) notes.push('palette not seen; using A6 defaults')
  if (card.motifs.length === 0) notes.push('no recurring motifs recorded')
  return card
}

const LINE_PX = { hairline: 1, regular: 1.5, bold: 3 }
const RADIUS_PX = { square: 0, rounded: 8, pill: 999, mixed: 8 }

function typeToken(role, { base, color, palette }) {
  if (palette && role.tone === 'muted') color = palette.muted
  if (palette && role.tone === 'accent') color = palette.accents[0] || color
  if (palette && role.tone === 'ink') color = palette.ink
  const token = {
    fontFamily: role.family,
    fontSize: Math.round(base * role.scale),
    fontWeight: role.weight,
    lineHeight: role.scale >= 2 ? 1.05 : role.scale >= 1.2 ? 1.18 : 1.35,
    color,
  }
  if (role.italic) token.fontStyle = 'italic'
  if (role.case === 'upper') token.textTransform = 'uppercase'
  else if (role.case === 'lower') token.textTransform = 'lowercase'
  const em = trackingEm(role.tracking)
  if (em) token.letterSpacing = em
  return token
}

/**
 * Compile a card into the editorial token shape the layout compiler uses.
 * `base` is the body size in px for the target frame (13 for a 1200px page).
 */
export function tokensFromStyleCard(card, { base = TYPOGRAPHY.body.fontSize } = {}) {
  const c = card?.format === STYLE_CARD_FORMAT ? card : normalizeStyleCard(card)
  const p = c.palette
  const accent = p.accents[0] || p.surface
  const palette = {
    ...PALETTE,
    ink: p.ink,
    muted: p.muted,
    paper: p.paper,
    linen: p.paper,
    panel: p.surface,
    warmPanel: p.surface,
    peach: accent,
    charcoal: p.muted,
    rule: p.rule,
  }
  const t = c.type
  const ink = { base, color: p.ink, palette: p }
  const muted = { base, color: p.muted, palette: p }
  const typography = {
    ...TYPOGRAPHY,
    display: typeToken(t.display, ink),
    posterTitle: typeToken(t.display, ink),
    posterKicker: typeToken(t.label, muted),
    posterBody: typeToken(t.body, { base: base + 2, color: p.ink, palette: p }),
    insight: typeToken(t.body, ink),
    insightLarge: typeToken(t.heading, ink),
    sectionTitle: typeToken(t.heading, ink),
    body: typeToken(t.body, ink),
    caption: typeToken(t.label, muted),
    quote: typeToken(t.emphasis, ink),
    footer: typeToken(t.label, muted),
  }
  const stroke = c.line.character === 'none' ? 'none' : p.rule
  const strokeWidth = c.line.character === 'none' ? 0 : LINE_PX[c.line.weight]
  const borderRadius = RADIUS_PX[c.line.corners]
  const surfaces = {
    frame: { fill: p.paper, stroke: 'rgba(0,0,0,0.06)', strokeWidth: 1 },
    card: { fill: p.surface, stroke, strokeWidth, borderRadius },
    paper: { fill: p.paper, stroke: 'none', strokeWidth: 0, borderRadius: 0 },
    image: { fill: accent, stroke: 'none', strokeWidth: 0, borderRadius },
  }
  const motifs = {
    numberedBadge: { size: 42, fill: p.paper, stroke, labelFontSize: 15 },
    darkNumberedBadge: { size: 42, fill: p.ink, stroke: 'none', labelFontSize: 15 },
    footerRule: { fill: p.rule, h: Math.max(1, strokeWidth) },
    strongFooterRule: { fill: p.ink, h: Math.max(1.5, strokeWidth) },
  }
  return { styleId: c.id, PALETTE: palette, TYPOGRAPHY: typography, SURFACES: surfaces, MOTIFS: motifs }
}

/** A few plain sentences Em can say back to the person about a card. */
export function describeStyleCard(card) {
  const t = card.type
  const pair = t.display.family === t.body.family
    ? `${t.display.family} throughout`
    : `${t.display.character || t.display.family} headlines with ${t.body.character || t.body.family} body`
  const accents = card.palette.accents.length ? `, accents ${card.palette.accents.slice(0, 3).join(' ')}` : ''
  const motifs = card.motifs.slice(0, 4).map(m => m.role).join(', ')
  return [
    `${card.name}: ${card.about || 'a reusable visual style'}.`,
    `Type: ${pair}.`,
    `Colour: ${card.palette.ink} on ${card.palette.paper}${accents}.`,
    `Layout: ${card.grid.columns}-column, ${card.grid.align}-aligned, ${card.spacing.density}; ${card.line.character} ${card.line.weight} lines.`,
    motifs ? `Recurring parts: ${motifs}.` : '',
  ].filter(Boolean).join(' ')
}
