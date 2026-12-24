/**
 * composePage — draw a whole page in a saved style in one transaction.
 *
 * Templates fix a grid and a look. This composes from a style card instead:
 * the card supplies palette, type, margins, line character and recurring
 * motifs; the caller supplies a format (postcard, poster, slide, square,
 * story) and an ordered list of content blocks. Blocks flow top to bottom
 * on the page, sized by their text, and spare height goes into the gaps so
 * the page breathes rather than leaving a hole at the bottom.
 *
 * Output is plain canvas create-ops (frame, text, primitive, image), so every
 * part stays editable on the board.
 */

import { randomUUID } from 'crypto'
import { UNTITLED_STYLE, normalizeStyleCard, tokensFromStyleCard } from '../style/styleCard.js'
import { CANVAS_ICON_IDS } from '../../../src/canvas-engine/icons/canvasIconIds.js'
import { drawDiagram, normalizeDiagramBlock, planDiagram } from './diagram/drawDiagram.js'
import { livenPage } from './livePage.js'

export const PAGE_FORMATS = {
  postcard: { w: 880, h: 1100, label: 'Postcard 4:5' },
  poster: { w: 1200, h: 1700, label: 'Poster' },
  slide: { w: 1600, h: 900, label: 'Slide 16:9' },
  square: { w: 1080, h: 1080, label: 'Square' },
  story: { w: 720, h: 1280, label: 'Story 9:16' },
}

/**
 * The page format closest to the style's own page shape, so "make one like
 * this" lands at the reference's proportions. A measured reference size wins
 * over the card's written aspect.
 */
/** Height over width from a written aspect such as "4:5" or "16x9", or null. */
function aspectRatio(aspect) {
  const m = String(aspect || '').match(/(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)/)
  return m && Number(m[1]) > 0 ? Number(m[2]) / Number(m[1]) : null
}

/** Height over width for a written orientation; portrait when it names none. */
function orientationRatio(orientation) {
  return orientation === 'landscape' ? 9 / 16 : orientation === 'square' ? 1 : 1.25
}

/** The page's height over width: a measured size, else the card's aspect, else its orientation. */
function pageRatio(card, size) {
  const measured = size?.w > 0 && size?.h > 0 ? size.h / size.w : null
  return measured || aspectRatio(card?.page?.aspect) || orientationRatio(card?.page?.orientation)
}

export function formatForCard(card, size) {
  const ratio = pageRatio(card, size)
  let best = 'postcard'
  let gap = Infinity
  for (const [key, f] of Object.entries(PAGE_FORMATS)) {
    const d = Math.abs(Math.log((f.h / f.w) / ratio))
    if (d < gap) { gap = d; best = key }
  }
  return best
}

export const BLOCK_TYPES = ['eyebrow', 'title', 'lede', 'emphasis', 'rule', 'list', 'inline', 'columns', 'grid', 'flow', 'diagram', 'image', 'spacer']
export const GRID_MAX_ITEMS = 16
export const MAX_PAGES = 12

const CHAR_W = { serif: 0.56, sans: 0.56, mono: 0.62 }
const SOURCE = 'layout:compose-page'

function fontPx(token) {
  return token.fontSize
}

/**
 * Average advance per character in px. Capitals run wider in proportional
 * faces, and letter spacing (em) adds to every character.
 */
function charAdvance(token) {
  const base = CHAR_W[token.fontFamily] || 0.55
  const caps = token.textTransform === 'uppercase' && token.fontFamily !== 'mono' ? 1.14 : 1
  const tracking = Number(token.letterSpacing) || 0
  return fontPx(token) * Math.max(0.3, base * caps + tracking)
}

/** Text as it reads on the page; drawn shapes keep typed case and set textTransform. */
function cased(text, token) {
  return token.textTransform === 'uppercase' ? String(text).toUpperCase() : String(text)
}

/** Rough line count for text of a given token in a given width. */
export function estimateLines(text, token, width) {
  const perLine = Math.max(4, Math.floor(width / charAdvance(token)))
  return String(text || '')
    .split('\n')
    .reduce((sum, para) => sum + Math.max(1, Math.ceil(para.length / perLine)), 0)
}

function textHeight(text, token, width) {
  return Math.ceil(estimateLines(text, token, width) * fontPx(token) * (token.lineHeight || 1.3)) + 4
}

function findMotif(card, ...words) {
  return card.motifs.find(m => {
    const hay = `${m.id} ${m.role} ${m.description}`.toLowerCase()
    return words.some(w => hay.includes(w))
  }) || null
}

function alignFrom(motif, fallback = 'center') {
  const hay = `${motif?.position || ''} ${motif?.description || ''}`.toLowerCase()
  if (/\bleft\b/.test(hay)) return 'left'
  if (/\bright\b/.test(hay)) return 'right'
  if (/\bcent(er|re)\b/.test(hay)) return 'center'
  return fallback
}

/**
 * Read the card's motifs into the few page furniture decisions composePage
 * makes. Words, not ids, so a card read from any reference can drive it.
 */
export function pageFurniture(card) {
  const counter = findMotif(card, 'counter', 'page number', 'card number', 'series position')
  const footer = findMotif(card, 'footer', 'wordmark', 'signature', 'credit')
  const counterHay = `${counter?.description || ''}`.toLowerCase()
  return {
    counter: counter
      ? {
          look: /pill|rounded|outline|box|rectangle|badge/.test(counterHay) ? 'pill' : 'numeral',
          align: alignFrom(counter, 'right'),
          fraction: /fraction|\/|of \d/.test(counterHay),
        }
      : null,
    footer: footer ? { align: alignFrom(footer, 'center'), rule: /\brule\b|line above|hairline/.test(footer.description.toLowerCase()) } : null,
    nav: Boolean(findMotif(card, 'swipe', 'nav hint', 'navigation')),
    window: Boolean(findMotif(card, 'window', 'browser')),
    eyebrow: Boolean(findMotif(card, 'eyebrow', 'kicker', 'tag', 'section label')),
    ...dividerAndTitle(card),
  }
}

/**
 * Two things a card says in words: whether its divider runs the full width,
 * and whether the title is set in grey rather than ink.
 */
const motifName = (m) => `${m.id} ${m.role}`.toLowerCase()

/** Whether the card's divider (not its footer rule) runs the full width. */
function fullRuleFrom(card) {
  const divider = card.motifs.find(m => /divider|\brule\b|hairline/.test(motifName(m)) && !/footer/.test(motifName(m)))
  return /\bfull\b[^.,;]{0,12}\bwidth\b|across the (page|width|grid)|edge to edge|spans? the (page|width|grid)/.test(`${divider?.description || ''} ${divider?.position || ''}`.toLowerCase())
}

/** Whether the card sets its title in grey. */
function greyTitleFrom(card) {
  const titleMotif = card.motifs.find(m => /title/.test(motifName(m)))
  const character = card.type?.display?.character || ''
  const titleWords = `${titleMotif?.description || ''} ${character}`.toLowerCase()
  // "grey title" counts; "grey numerals beside a black title" does not.
  return /\b(grey|gray|muted)\b[^.,;]{0,30}\btitle\b|\btitle\b[^.,;]{0,12}\b(in|set in)\s+(light\s+)?(grey|gray)/.test(titleWords)
    || /^(light |mid |warm |cool )?(grey|gray)\b/.test(character.toLowerCase())
    || /\b(bold|large|huge|big)\b[^.,;]{0,25}\b(grey|gray)\b[^.,;]{0,10}\btitle\b/.test(titleWords)
}

function dividerAndTitle(card) {
  const fullRule = fullRuleFrom(card)
  const greyTitle = greyTitleFrom(card)
  // A card that names the title's tone has already coloured it.
  return { fullRule, titleTone: !card.type?.display?.tone && greyTitle ? 'muted' : null }
}

function hexLuminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim())
  if (!m) return 1
  const v = parseInt(m[1], 16)
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(c => {
    const x = c / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

function rgba(hex, alpha) {
  const v = parseInt(String(hex).replace('#', ''), 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${alpha})`
}

/**
 * A page tone swaps the paper for one of the card's accents, for styles whose
 * series vary colour page to page. Ink flips to light on dark accents.
 */
export function toneCard(card, tone) {
  if (tone == null || tone === 'paper') return card
  const accents = card.palette.accents
  const bg = typeof tone === 'number' ? accents[tone % Math.max(1, accents.length)] : /^#[0-9a-f]{6}$/i.test(tone) ? tone : null
  if (!bg) return card
  const dark = hexLuminance(bg) < 0.28
  const ink = dark ? (hexLuminance(card.palette.paper) > 0.6 ? card.palette.paper : '#FFFFFF') : card.palette.ink
  return {
    ...card,
    palette: { ...card.palette, paper: bg, ink, muted: rgba(ink, 0.62), rule: rgba(ink, 0.35), surface: rgba(dark ? '#FFFFFF' : '#000000', 0.08) },
  }
}

/** True when the card says its series changes colour from page to page. */
export function variesTone(card) {
  return card.palette.accents.length >= 2 && /background|colou?r|tone/.test(String(card.variation || '').toLowerCase())
}

const ICON_ALIASES = {
  idea: 'lightbulb', chat: 'message-circle', message: 'message-circle', people: 'users', team: 'users',
  person: 'user', alert: 'circle-alert', warning: 'circle-alert', mistake: 'circle-alert', file: 'file-text',
  document: 'file-text', date: 'calendar', time: 'clock', schedule: 'clock', pin: 'map-pin', place: 'map-pin',
  energy: 'zap', think: 'brain', thinking: 'brain', memory: 'brain', mind: 'brain', launch: 'rocket',
  color: 'palette', draw: 'pencil', write: 'pencil', photo: 'camera', goal: 'target', decision: 'target',
  find: 'search', pattern: 'search', world: 'globe', layers: 'book', process: 'settings', system: 'settings',
}
const SPARE_ICONS = ['target', 'search', 'clock', 'users', 'zap', 'brain', 'book', 'map-pin', 'star', 'flag', 'globe', 'settings', 'link', 'sparkles']

/**
 * Icons render from a fixed set, and an unknown id silently became a
 * lightbulb. Map names to the set, and give repeats or misses a distinct
 * spare so every column keeps its own glyph. Returns notes for warnings.
 */
function resolveColumnIcons(columns) {
  const notes = []
  const used = new Set()
  const pick = (raw) => {
    if (!raw) return ''
    const key = raw.toLowerCase().replace(/[_\s]+/g, '-')
    const known = CANVAS_ICON_IDS.includes(key) ? key : ICON_ALIASES[key] || ICON_ALIASES[key.replace(/s$/, '')] || ''
    if (known && !used.has(known)) return known
    const spare = SPARE_ICONS.find(id => !used.has(id)) || 'star'
    notes.push(known ? `Icon "${raw}" repeated; used "${spare}".` : `Icon "${raw}" is not in the icon set; used "${spare}".`)
    return spare
  }
  const resolved = columns.map(col => {
    const icon = pick(col.icon)
    if (icon) used.add(icon)
    return { ...col, icon }
  })
  return { columns: resolved, notes }
}

function str(value, max = 600) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function strList(value, { max = 8, len = 160 } = {}) {
  if (!Array.isArray(value)) return []
  return value.map(item => str(item, len)).filter(Boolean).slice(0, max)
}

/** Text blocks (eyebrow, title, lede, emphasis): trimmed text, plus a byline on a title. */
function normalizeTextBlock(raw, type) {
  const text = str(raw.text, type === 'title' ? 120 : type === 'eyebrow' ? 60 : 600)
  const byline = type === 'title' ? str(raw.byline, 80) : ''
  return text ? { type, text, ...(byline ? { byline } : {}) } : null
}

/** Rule and spacer carry nothing but their type. */
function normalizeBareBlock(raw, type) {
  return { type }
}

/** A labelled list. Null when no item survives. */
function normalizeListBlock(raw, type) {
  const items = strList(raw.items)
  return items.length ? { type, label: str(raw.label, 60), items } : null
}

/** A labelled line of text. Null when the text is empty. */
function normalizeInlineBlock(raw, type) {
  const text = str(raw.text, 300)
  return text ? { type, label: str(raw.label, 60), text } : null
}

/** One column of a columns block, every field trimmed to its limit. */
function normalizeColumn(col) {
  return {
    icon: str(col?.icon, 40),
    heading: str(col?.heading, 40),
    subhead: str(col?.subhead, 80),
    items: strList(col?.items, { max: 6, len: 60 }),
  }
}

/** Up to five columns with resolved icons. Null with fewer than two. */
function normalizeColumnsBlock(raw, type) {
  const columns = (Array.isArray(raw.columns) ? raw.columns : []).slice(0, 5)
    .map(col => normalizeColumn(col))
    .filter(col => col.heading || col.items.length)
  if (columns.length < 2) return null
  const icons = resolveColumnIcons(columns)
  return { type, columns: icons.columns, framed: raw.framed !== false, ...(icons.notes.length ? { notes: icons.notes } : {}) }
}

/** The `src` of a block or cell, trimmed. Never cut a src: a truncated data URL paints as half a picture. */
function pictureSrc(holder) {
  return typeof holder?.src === 'string' && holder.src.length <= 12_000_000 ? holder.src.trim() : ''
}

/** A picture's aspect ratio as a number, or null when it is missing or out of range. */
function pictureAspect(value) {
  const aspect = Number(value)
  return Number.isFinite(aspect) && aspect > 0.2 && aspect < 5 ? aspect : null
}

/** One grid cell: a bare string heading, a picture (`subject` or `src`), or a numbered text cell. */
function normalizeGridItem(item) {
  if (typeof item === 'string') return { number: '', heading: str(item, 80), text: '' }
  const src = pictureSrc(item)
  const subject = str(item?.subject, 240)
  if (src || subject) return { picture: true, src, subject, aspect: pictureAspect(item.aspect) }
  return { number: str(item?.number, 12), heading: str(item?.heading, 80), text: str(item?.text, 280) }
}

/** The grid's asked-for column count when it is 1 to 6, else null. */
function gridColumnCount(value) {
  const columns = Math.round(Number(value))
  return columns >= 1 && columns <= 6 ? columns : null
}

/**
 * Many parallel points (principles, rules, steps) as cells in rows, each
 * with an optional numeral, a short heading and a few lines of text.
 * A cell with a `subject` (or `src`) is a picture: a spot drawn in the
 * style, filling a cell the way a poster fills its last row.
 * Null with fewer than two text cells.
 */
function normalizeGridBlock(raw, type) {
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, GRID_MAX_ITEMS)
    .map(item => normalizeGridItem(item))
    .filter(item => item.picture || item.heading || item.text)
  if (items.filter(item => !item.picture).length < 2) return null
  return {
    type,
    items,
    columns: gridColumnCount(raw.columns),
    numbered: raw.numbered !== false,
    numberStyle: str(raw.numberStyle, 12),
  }
}

/** A flow of two to six short steps. Null with fewer than two. */
function normalizeFlowBlock(raw, type) {
  const steps = strList(raw.steps, { max: 6, len: 40 })
  return steps.length >= 2 ? { type, steps, loop: raw.loop === true, framed: raw.framed === true } : null
}

/** A diagram, with box icons resolved when its graph is good and any box has one. */
function normalizeDiagramWithIcons(raw) {
  const block = normalizeDiagramBlock(raw)
  if (!block?.graph?.ok || !block.graph.nodes.some(n => n.icon)) return block
  // Box icons come from the same set as column icons, one glyph per idea.
  const icons = resolveColumnIcons(block.graph.nodes)
  const nodes = icons.columns.map(({ icon, ...node }) => (icon ? { ...node, icon } : node))
  return { ...block, graph: { ...block.graph, nodes }, ...(icons.notes.length ? { notes: icons.notes } : {}) }
}

/** A picture by `src` or by `subject` to draw. Null when it has neither. */
function normalizeImageBlock(raw, type) {
  const src = pictureSrc(raw)
  const subject = str(raw.subject || raw.illustrate, 240)
  if (!src && !subject) return null
  const size = ['spot', 'wide'].includes(raw.size) ? raw.size : subject ? 'spot' : 'photo'
  const aspect = pictureAspect(raw.aspect)
  return {
    type,
    src,
    subject,
    size,
    caption: str(raw.caption, 160),
    beside: str(raw.beside, 400),
    align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : null,
    aspect,
  }
}

/** The function that normalizes each block type. A type with no entry normalizes to null. */
const BLOCK_NORMALIZERS = new Map([
  ['eyebrow', normalizeTextBlock],
  ['title', normalizeTextBlock],
  ['lede', normalizeTextBlock],
  ['emphasis', normalizeTextBlock],
  ['rule', normalizeBareBlock],
  ['spacer', normalizeBareBlock],
  ['list', normalizeListBlock],
  ['inline', normalizeInlineBlock],
  ['columns', normalizeColumnsBlock],
  ['grid', normalizeGridBlock],
  ['flow', normalizeFlowBlock],
  ['diagram', normalizeDiagramWithIcons],
  ['image', normalizeImageBlock],
])

/** Normalize one untrusted block from the model. Returns null when empty. */
export function normalizeBlock(raw) {
  if (!raw || typeof raw !== 'object') return null
  const type = BLOCK_TYPES.includes(raw.type) ? raw.type : null
  if (!type) return null
  const normalize = BLOCK_NORMALIZERS.get(type)
  return normalize ? normalize(raw, type) : null
}

function op(type, config, role, styleId) {
  return {
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type,
      config: { ...config, meta: { ...(config.meta || {}), source: SOURCE, role, styleId } },
    },
  }
}

function textOp({ id, frameId, x, y, w, h, text, token, align, role, styleId }) {
  return op('text', {
    id,
    parentId: frameId,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    // Words keep their typed case; the shape draws case and tracking.
    content: String(text),
    fontFamily: token.fontFamily,
    fontSize: token.fontSize,
    fontWeight: token.fontWeight,
    ...(token.fontStyle ? { fontStyle: token.fontStyle } : {}),
    ...(token.letterSpacing ? { letterSpacing: token.letterSpacing } : {}),
    ...(token.textTransform ? { textTransform: token.textTransform } : {}),
    lineHeight: token.lineHeight,
    color: token.color,
    ...(align ? { textAlign: align } : {}),
    fixedHeight: true,
  }, role, styleId)
}

function rectOp({ id, frameId, x, y, w, h, fill = 'none', stroke, strokeWidth, borderRadius = 0, geo = 'rectangle', icon, label, labelFontSize, role, styleId }) {
  return op('primitive', {
    id,
    parentId: frameId,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.max(1, Math.round(w)),
    h: Math.max(1, Math.round(h)),
    geo,
    fill,
    stroke: stroke ?? 'none',
    strokeWidth: strokeWidth ?? 0,
    borderRadius,
    ...(icon ? { icon } : {}),
    ...(label ? { label } : {}),
    ...(labelFontSize ? { labelFontSize } : {}),
  }, role, styleId)
}

function lineOp(args) {
  // Hairlines are thin filled rects: they render identically everywhere.
  return rectOp({ ...args, fill: args.color, stroke: 'none', strokeWidth: 0 })
}

/**
 * Build the type scale for a format. Body size follows page width so a poster
 * and a postcard read at the same relative size.
 */
export function scaleFor(card, format, shrink = 1) {
  const short = Math.min(format.w, format.h)
  const base = Math.max(11, Math.round(short * 0.021 * shrink))
  const tokens = tokensFromStyleCard(card, { base })
  const T = tokens.TYPOGRAPHY
  const body = T.body.fontSize
  // Cards describe scale loosely; clamp each role to a readable band around
  // the body size so a tiny label or a huge section head can't break a page.
  const clamp = (token, lo, hi) => ({ ...token, fontSize: Math.round(Math.min(body * hi, Math.max(body * lo, token.fontSize))) })
  return {
    tokens,
    title: T.display,
    lede: T.body,
    emphasis: clamp(T.quote, 1, 1.6),
    label: clamp(T.sectionTitle, 1, 1.5),
    body: T.body,
    colHeading: { ...T.display, fontSize: Math.round(base * 1.25), lineHeight: 1.15 },
    colSub: clamp({ ...T.quote, fontSize: T.quote.fontSize * 0.8 }, 0.8, 1.1),
    colItem: clamp({ ...T.body, fontSize: body * 0.78 }, 0.78, 0.78),
    caption: clamp(T.caption, 0.75, 1.1),
    footer: clamp(T.footer, 0.7, 0.95),
  }
}

/** Measure a block's height at a width. Mirrors the drawing code below. */
/** The height of a block's label line and the gap under it; 0 with no label. */
function labelHeight(block, S, contentW, unit) {
  return block.label ? textHeight(block.label, S.label, contentW) + unit * 0.4 : 0
}

/** How tall each block type stands in the content column. */
const BLOCK_HEIGHTS = {
  eyebrow: (block, { S, contentW }) => textHeight(cased(block.text, S.caption), S.caption, contentW),
  title: (block, { S, contentW }) => textHeight(cased(block.text, S.title), S.title, contentW) + (block.byline ? textHeight(block.byline, bylineToken(S), contentW) : 0),
  lede: (block, { S, contentW }) => textHeight(block.text, S.lede, contentW),
  emphasis: (block, { S, contentW }) => textHeight(block.text, S.emphasis, contentW),
  rule: () => 2,
  spacer: (block, { unit }) => unit * 2,
  inline: (block, { S, contentW, unit }) => labelHeight(block, S, contentW, unit) + textHeight(block.text, S.body, contentW),
  list: (block, { S, contentW, unit }) => {
    const items = block.items.map(t => `•  ${t}`).join('\n')
    return labelHeight(block, S, contentW, unit) + textHeight(items, S.body, contentW)
  },
  columns: (block, { S, contentW, unit }) => {
    const g = columnGeometry(block, S, contentW, unit)
    return Math.round(g.titleBar + g.pad * 2 + g.rows.icon + g.rows.heading + g.rows.subhead + g.rows.items)
  },
  grid: (block, { S, contentW, unit, card }) => {
    const g = gridGeometry(block, S, contentW, unit, card)
    return Math.round(g.rows.reduce((a, r) => a + r.h, 0) + g.rowGap * (g.rows.length - 1))
  },
  flow: (block, { S, unit }) => {
    const boxH = Math.round(S.body.fontSize * 3.2)
    return Math.round((block.framed ? unit * 3 : 0) + boxH + (block.loop ? boxH * 0.9 : 0))
  },
  diagram: (block, { S, contentW, unit, card, budget }) => {
    const box = diagramBox(block, S, contentW, unit, card, budget)
    return Math.round(box.chrome + box.plan.height + (block.caption ? textHeight(block.caption, S.caption, contentW) + unit * 0.6 : 0))
  },
  image: (block, { S, contentW, unit }) => imageGeometry(block, S, contentW, unit).h,
}

function measure(block, S, contentW, unit, card, budget) {
  const height = Object.hasOwn(BLOCK_HEIGHTS, block.type) ? BLOCK_HEIGHTS[block.type] : null
  return height ? height(block, { S, contentW, unit, card, budget }) : 0
}

/**
 * Where a picture sits in its row. A photo fills the width; a wide picture
 * spans the column at its own shape; a spot is about a third of the column,
 * and with `beside` text it shares the row with that text.
 */
function imageGeometry(block, S, contentW, unit) {
  const cap = block.caption ? unit * 0.4 : 0
  if (block.size === 'photo') {
    const ih = Math.round(contentW * 0.56)
    const capH = block.caption ? textHeight(block.caption, S.caption, contentW) : 0
    return { iw: contentW, ih, capW: contentW, capH, textW: 0, textH: 0, h: ih + (capH ? capH + cap : 0) }
  }
  const wide = block.size === 'wide'
  const iw = Math.round(contentW * (wide ? 1 : block.beside ? 0.38 : 0.36))
  const shape = block.aspect || (wide ? 1.5 : 1)
  const ih = Math.round(Math.min(iw * (wide ? 0.75 : 1.3), Math.max(iw * (wide ? 0.4 : 0.6), iw / shape)))
  const capH = block.caption ? textHeight(block.caption, S.caption, iw) : 0
  const pictureH = ih + (capH ? capH + cap : 0)
  if (!block.beside || wide) return { iw, ih, capW: iw, capH, textW: 0, textH: 0, h: pictureH }
  const textW = contentW - iw - unit * 1.5
  const textH = textHeight(block.beside, S.lede, textW)
  return { iw, ih, capW: iw, capH, textW, textH, h: Math.max(pictureH, textH) }
}

/**
 * Column rows line up across columns (icons, headings, subheads, items), the
 * way a printed grid does, so each row takes the tallest cell's height.
 */
function columnGeometry(block, S, contentW, unit) {
  const n = block.columns.length
  const pad = block.framed ? unit * 1.2 : 0
  const titleBar = block.framed ? Math.round(unit * 1.4) : 0
  const colW = (contentW - pad * 2) / n
  const inner = colW - unit
  const tallest = (fn) => Math.max(0, ...block.columns.map(fn))
  const iconBox = block.columns.some(c => c.icon) ? Math.round(S.body.fontSize * 3.2) : 0
  const rows = {
    icon: iconBox ? iconBox + unit * 0.8 : 0,
    heading: tallest(c => (c.heading ? textHeight(c.heading, S.colHeading, inner) + unit * 0.3 : 0)),
    subhead: tallest(c => (c.subhead ? textHeight(c.subhead, S.colSub, inner) + unit * 1.2 : 0)),
    items: tallest(c => (c.items.length ? textHeight(c.items.map(t => `• ${t}`).join('\n'), S.colItem, inner) : 0)),
  }
  return { n, pad, titleBar, colW, inner, iconBox, rows }
}

/**
 * How many grid columns: what the block asks for, else the style's own grid
 * when it has several columns, else a count that keeps rows full.
 */
export function gridColumns(block, card) {
  const n = block.items.length
  if (block.columns) return Math.min(block.columns, n)
  const styleCols = card?.grid?.columns
  if (styleCols >= 2 && styleCols <= 6) return Math.min(styleCols, n)
  if (n <= 4) return n
  return n % 3 === 0 && n <= 9 ? 3 : 4
}

/** A cell's numeral, in the style's own form: "01 /", "1.", "No. 3". */
export function gridNumeral(block, index) {
  const item = block.items[index]
  if (item.picture) return ''
  if (item.number) return item.number
  if (!block.numbered) return ''
  const n = block.items.slice(0, index + 1).filter(i => !i.picture).length
  const sample = block.numberStyle || '01'
  const digits = sample.match(/\d+/)
  if (!digits) return `${sample} ${n}`.trim()
  const value = digits[0].length >= 2 ? String(n).padStart(digits[0].length, '0') : String(n)
  return sample.replace(digits[0], value)
}

/** A name or author set right under the title, in the title's face. */
function bylineToken(S) {
  return { ...S.title, fontSize: Math.round(S.title.fontSize * 0.62), color: S.body.color, textTransform: undefined }
}

function gridTokens(S) {
  const body = S.body.fontSize
  return {
    numeral: { ...S.title, fontSize: Math.round(body * 2.1), lineHeight: 1.05, textTransform: undefined, color: S.caption.color },
    heading: { ...S.label, fontSize: Math.round(body * 1.1), lineHeight: 1.12, textTransform: undefined },
    text: S.colItem,
  }
}

/** Cells line up in rows; each row takes its tallest cell's numeral, heading and text. */
function gridGeometry(block, S, contentW, unit, card) {
  const n = gridColumns(block, card)
  const gutter = Math.max(unit, Math.round((card?.grid?.gutter || 0.03) * contentW))
  const colW = (contentW - gutter * (n - 1)) / n
  const T = gridTokens(S)
  const rows = []
  for (let start = 0; start < block.items.length; start += n) {
    const cells = block.items.slice(start, start + n).map((item, k) => ({ item, index: start + k }))
    const tallest = fn => Math.max(0, ...cells.map(fn))
    const numeral = tallest(c => (gridNumeral(block, c.index) ? textHeight(gridNumeral(block, c.index), T.numeral, colW) : 0))
    const heading = tallest(c => (c.item.heading ? textHeight(c.item.heading, T.heading, colW) + unit * 0.5 : 0))
    const text = tallest(c => (c.item.text ? textHeight(c.item.text, T.text, colW) : 0))
    const words = numeral + heading + text
    // A picture cell is about square, but never taller than the row's words need
    // unless the row is all pictures.
    const picture = cells.some(c => c.item.picture) ? Math.round(words ? Math.min(colW, Math.max(words, colW * 0.8)) : colW) : 0
    rows.push({ cells, numeral, heading, text, picture, h: Math.max(words, picture) })
  }
  return { n, gutter, colW, rows, rowGap: Math.round(unit * 1.6), T }
}

/**
 * A diagram's frame and inner box. Styles that hold diagrams in a window or
 * panel get one; the block can turn it on or off with `framed`.
 */
function diagramBox(block, S, contentW, unit, card, budget = Infinity) {
  const framedGuess = block.framed ?? null
  const window = Boolean(findMotif(card, 'window', 'browser'))
  const maxHeight = budget
  const probe = planDiagram(block, { card, S, width: contentW, unit, maxHeight })
  const framed = framedGuess ?? (probe.ok ? probe.framed || window : false)
  if (!framed) return { framed: false, window: false, pad: 0, bar: 0, chrome: 0, plan: probe }
  const pad = Math.round(unit * 1.2)
  const bar = window ? Math.round(unit * 1.4) : 0
  const plan = planDiagram(block, { card, S, width: contentW - pad * 2, unit, maxHeight: maxHeight - bar - pad * 2 })
  return { framed: true, window, pad, bar, chrome: bar + pad * 2, plan }
}

function gapAfter(block, unit) {
  if (block.type === 'eyebrow') return unit * 0.5
  if (block.type === 'title') return unit * 1.6
  if (block.type === 'rule') return unit * 1.2
  if (block.type === 'columns' || block.type === 'grid' || block.type === 'flow' || block.type === 'diagram' || block.type === 'image') return unit * 1.6
  return unit * 1.1
}

/**
 * Compose one page.
 *
 * @param {object} args
 * @param {object} args.card     style card (normalized or raw)
 * @param {string} [args.format] key of PAGE_FORMATS (default postcard)
 * @param {Array}  args.blocks   content blocks, top to bottom
 * @param {{ number?: number, count?: number }} [args.page]
 * @param {{ x: number, y: number }} [args.origin]
 * @param {string} [args.footer] footer wordmark text (only if the style has one)
 * @param {string} [args.tagline] small line under the footer wordmark
 * @param {string} [args.nav] nav hint text (only if the style has one)
 * @param {boolean} [args.live] draw the page as live layout frames (default true)
 */
export function composePage({
  card: rawCard,
  format: formatKey = 'postcard',
  blocks: rawBlocks = [],
  page = {},
  origin = { x: 120, y: 120 },
  title,
  footer,
  tagline,
  nav,
  tone,
  scale,
  live = true,
  idPrefix = `page-${Date.now().toString(36)}`,
} = {}) {
  const card = pageCard(rawCard, tone)
  const warnings = []
  const format = pickFormat(formatKey, warnings)
  const blocks = pageBlocks(rawBlocks, warnings)
  if (blocks.length === 0) {
    return { ok: false, error: 'composePage needs at least one content block with text.', warnings }
  }

  const { w: W, h: H } = format
  const { margin, unit, contentW, hair, radius, align } = pageMetrics(card, W)
  const styleId = card.id
  const p = card.palette

  const furniture = pageFurniture(card)
  const shows = pageShows(furniture, page, footer)
  const windowFrame = furniture.window

  const fit = fitPage({ card, format, blocks, furniture, shows, tagline, margin, unit, contentW }, scale)
  const { S, heights, headerH, diagramBudget, shrink } = fit
  const fill = fitWarnings(fit, format, warnings)
  const { gridRows, gridRowBonus, gapBonus } = spreadSpare(blocks, card, fit, unit)
  pushBlockNotes(blocks, warnings)

  const frameId = `${idPrefix}-frame`
  const ox = origin.x
  const oy = origin.y
  const ops = [frameOp({ frameId, ox, oy, W, H, title, blocks, card, formatKey, page })]
  const L = ox + margin
  let n = 0
  const id = (role) => `${idPrefix}-${role}-${(n += 1)}`
  const pg = { ops, frameId, id, styleId, p, S, unit, hair, margin, contentW, L, ox, oy, W, card, furniture }

  if (shows.counter) drawCounter(pg, page)

  const ranges = drawBlocks(blocks, {
    heights,
    gridRows,
    gridRowBonus,
    gapBonus,
    top: oy + margin + headerH,
    ctx: { ops, frameId, x: L, w: contentW, S, unit, p, hair, radius, windowFrame, align, styleId, id, card, warnings, diagramBudget, fullRule: furniture.fullRule },
  })

  const bottom = oy + H - margin
  if (shows.footer) drawFooter(pg, { bottom, footer, tagline })
  if (shows.nav) drawNav(pg, { bottom, nav, showFooter: shows.footer })

  return {
    ok: true,
    frameId,
    // Live: the page is a stack frame, so edits reflow it (see livePage.js).
    ops: live ? livenPage({ ops, ranges, content: { x: L, w: contentW }, margin, idPrefix, source: SOURCE, styleId }) : ops,
    warnings,
    styleId,
    format: formatKey,
    size: { w: W, h: H },
    fill: Math.round(fill * 100) / 100,
    shrink: Math.round(shrink * 100) / 100,
  }
}

/** The style card for this page: normalized, then recoloured by the page tone. */
function pageCard(rawCard, tone) {
  return toneCard(normalizeStyleCard(rawCard, { id: rawCard?.id, name: rawCard?.name, sources: rawCard?.sources }), tone)
}

/** The page format for a key; an unknown key falls back to postcard with a warning. */
function pickFormat(formatKey, warnings) {
  const format = PAGE_FORMATS[formatKey] || PAGE_FORMATS.postcard
  if (!PAGE_FORMATS[formatKey]) warnings.push(`Unknown format "${formatKey}"; used postcard.`)
  return format
}

/** The blocks the page will draw: normalized, without broken diagrams, at most 14. */
function pageBlocks(rawBlocks, warnings) {
  return (Array.isArray(rawBlocks) ? rawBlocks : []).map(normalizeBlock).filter(Boolean).filter(block => {
    if (block.type !== 'diagram' || block.graph.ok) return true
    warnings.push(`Skipped a diagram: ${block.graph.error}`)
    return false
  }).slice(0, 14)
}

/** The page's fixed measures from the card: margin, spacing unit, content width, line weight, corners, alignment. */
function pageMetrics(card, W) {
  const margin = Math.round(Math.max(card.grid.margin, 0.05) * W)
  const unit = Math.max(8, Math.round(card.spacing.unit * W))
  const contentW = W - margin * 2
  const hair = card.line.character === 'none' ? 0 : card.line.weight === 'bold' ? 3 : card.line.weight === 'regular' ? 1.5 : 1
  const radius = card.line.corners === 'square' ? 0 : card.line.corners === 'pill' ? 999 : 10
  const align = card.grid.align === 'center' ? 'center' : 'left'
  return { margin, unit, contentW, hair, radius, align }
}

/** Which page furniture this page shows: counter, footer, nav hint. */
function pageShows(furniture, page, footer) {
  const counter = Number.isFinite(page.number) && Boolean(furniture.counter)
  const showFooter = Boolean(footer) && Boolean(furniture.footer)
  const nav = furniture.nav && Number.isFinite(page.number) && page.number !== page.count
  return { counter, footer: showFooter, nav }
}

/** Height kept at the bottom of the page for the footer, or for the nav hint when there is no footer. */
function footerBand(S, unit, furniture, shows, tagline) {
  return (shows.footer ? Math.round(S.footer.fontSize * 1.4 * (tagline ? 2.3 : 1.3)) + unit * (furniture.footer.rule ? 2 : 1) : 0) + (shows.nav && !shows.footer ? S.caption.fontSize * 2 : 0)
}

/** Measure the page once at one type scale: block heights, room available and room used. */
function measurePage({ card, format, blocks, furniture, shows, tagline, margin, unit, contentW }, shrink) {
  const S = scaleFor(card, format, shrink)
  if (furniture.titleTone === 'muted') S.title = { ...S.title, color: card.palette.muted }
  const headerH = shows.counter ? counterHeight(furniture.counter, S) + unit : unit
  const footerH = footerBand(S, unit, furniture, shows, tagline)
  const available = format.h - margin * 2 - headerH - footerH
  // A diagram takes the room the words leave, and never less than half the page.
  const gaps = blocks.slice(0, -1).reduce((a, b) => a + gapAfter(b, unit), 0)
  const words = blocks.reduce((a, b) => a + (b.type === 'diagram' ? 0 : measure(b, S, contentW, unit, card)), 0)
  const diagrams = blocks.filter(b => b.type === 'diagram').length || 1
  const diagramBudget = Math.max(available * 0.5, (available - words - gaps) / diagrams)
  const heights = blocks.map(block => measure(block, S, contentW, unit, card, diagramBudget))
  const used = heights.reduce((a, b) => a + b, 0) + blocks.slice(0, -1).reduce((a, b) => a + gapAfter(b, unit), 0)
  return { S, heights, headerH, footerH, available, used, diagramBudget }
}

/** Fit: shrink type until the content fits the page, at most four times. */
function fitPage(layout, scale) {
  let fit
  // A series passes one shared scale so type stays the same size on every page.
  const fixed = Number.isFinite(scale) && scale > 0
  let shrink = fixed ? scale : 1
  for (let attempt = 0; attempt < (fixed ? 1 : 5); attempt += 1) {
    fit = measurePage(layout, shrink)
    const { used, available } = fit
    // A grid page has no gaps to open, so it grows its type further instead.
    const fullEnough = layout.blocks.some(b => b.type === 'grid') ? 0.86 : 0.7
    if (used <= available && (used >= available * fullEnough || shrink > 1)) break
    // Too full: shrink. Too empty: grow once (at most 30%) so a short page
    // reads as designed rather than as a page with a hole at the bottom.
    shrink = used > available
      ? shrink * Math.max(0.7, Math.sqrt(available / used))
      : Math.min(1.3, Math.sqrt((available * 0.85) / used))
  }
  return { ...fit, shrink }
}

/** Warn when the fitted page overflows or sits mostly empty; returns how full it is. */
function fitWarnings({ used, available }, format, warnings) {
  if (used > available) warnings.push(`Content overflows the ${format.label} by ~${Math.round(used - available)}px; cut copy or split into another page.`)
  const fill = used / available
  if (fill < 0.55) warnings.push(`Page is only ${Math.round(fill * 100)}% full; add a block or choose a smaller format.`)
  return fill
}

/** Share the spare height between grid rows and the gaps between blocks. */
function spreadSpare(blocks, card, { used, available }, unit) {
  // Spare height opens the gaps (capped so blocks never drift apart).
  const spare = Math.max(0, available - used)
  // A light page opens its gaps more, so it reads as composed, not unfinished.
  const gapCap = used < available * 0.75 ? unit * 2.2 : unit * 1.2
  // A page built on a grid keeps its title block tight and lets the grid breathe.
  const gridBlock = blocks.find(b => b.type === 'grid')
  const gridRows = gridBlock ? Math.ceil(gridBlock.items.length / gridColumns(gridBlock, card)) : 0
  const gridRowBonus = gridRows > 1 ? Math.min(spare / (gridRows - 1), unit * 3) : 0
  const leftover = Math.max(0, spare - gridRowBonus * Math.max(0, gridRows - 1))
  const gapBonus = blocks.length > 1 ? Math.min(leftover / (blocks.length - 1), gridBlock ? unit * 0.6 : gapCap) : 0
  return { gridRows, gridRowBonus, gapBonus }
}

/** Pass on the notes blocks collected while they were normalized (icon swaps) as warnings. */
function pushBlockNotes(blocks, warnings) {
  for (const block of blocks) warnings.push(...(block.notes || []))
}

/** The page's own frame: the first op, which every other part sits inside. */
function frameOp({ frameId, ox, oy, W, H, title, blocks, card, formatKey, page }) {
  return op('frame', {
    id: frameId,
    x: ox,
    y: oy,
    w: W,
    h: H,
    label: title || blocks.find(b => b.type === 'title')?.text || (card.name !== UNTITLED_STYLE ? card.name : 'Page'),
    background: card.palette.paper,
    meta: { format: formatKey, page: page.number ?? null },
  }, 'frame', card.id)
}

/** Draw the page counter at the top: a pill with the number in it, or a large numeral. */
function drawCounter({ ops, frameId, id, styleId, p, S, hair, margin, contentW, L, ox, oy, W, furniture }, page) {
  const count = Number.isFinite(page.count) ? page.count : null
  const c = furniture.counter
  if (c.look === 'pill') {
    const label = count ? `${String(page.number).padStart(2, '0')}/${String(count).padStart(2, '0')}` : String(page.number)
    const pillH = Math.round(S.caption.fontSize * 2.4)
    const pillW = Math.round(S.caption.fontSize * (label.length * 0.62 + 2.4))
    const x = c.align === 'left' ? L : ox + W - margin - pillW
    const y = oy + margin
    ops.push(rectOp({ id: id('counter-pill'), frameId, x, y, w: pillW, h: pillH, stroke: p.ink, strokeWidth: Math.max(1, hair), borderRadius: Math.round(pillH * 0.32), role: 'page-counter', styleId }))
    ops.push(textOp({ id: id('counter'), frameId, x, y: y + (pillH - S.caption.fontSize * 1.25) / 2, w: pillW, h: S.caption.fontSize * 1.4, text: label, token: { ...S.caption, fontFamily: 'mono', lineHeight: 1.2, color: p.ink }, align: 'center', role: 'page-counter', styleId }))
  } else {
    const label = c.fraction && count ? `${page.number}/${count}` : String(page.number).padStart(2, '0')
    const token = numeralToken(S, p)
    ops.push(textOp({ id: id('counter'), frameId, x: L, y: oy + margin - token.fontSize * 0.15, w: contentW, h: counterHeight(c, S), text: label, token, align: c.align === 'left' ? 'left' : 'right', role: 'page-counter', styleId }))
  }
}

/** Draw the blocks top to bottom; returns each block's range of ops, for the live layout. */
function drawBlocks(blocks, { heights, gridRows, gridRowBonus, gapBonus, top, ctx }) {
  const { ops, unit } = ctx
  let y = top
  const ranges = []
  blocks.forEach((block, i) => {
    const h = heights[i]
    const rowBonus = block.type === 'grid' ? gridRowBonus : 0
    const range = { start: ops.length, cells: block.type === 'grid' ? { list: [] } : null }
    drawBlock(block, { ...ctx, y, h, gridRowBonus: rowBonus, cells: range.cells })
    ranges.push({ ...range, end: ops.length })
    y += h + rowBonus * Math.max(0, gridRows - 1) + (i < blocks.length - 1 ? gapAfter(block, unit) + gapBonus : 0)
  })
  return ranges
}

/** Draw the footer: an optional rule, the wordmark, and the tagline under it. */
function drawFooter({ ops, frameId, id, styleId, p, S, unit, hair, contentW, L, card, furniture }, { bottom, footer, tagline }) {
  const fa = furniture.footer.align
  const fh = Math.round(S.footer.fontSize * 1.4)
  const wordmark = { ...S.footer, fontFamily: card.type.display.family, fontSize: Math.round(S.footer.fontSize * 1.35), color: p.ink, lineHeight: 1.2 }
  const tag = { ...S.footer, fontFamily: card.type.body.family, fontSize: Math.max(9, Math.round(S.footer.fontSize * 0.9)), lineHeight: 1.2 }
  const fy = bottom - (tagline ? fh * 2.3 : fh * 1.3)
  if (furniture.footer.rule) ops.push(lineOp({ id: id('footer-rule'), frameId, x: L, y: fy - unit * 1.2, w: contentW, h: Math.max(1, hair), color: p.rule, role: 'footer-rule', styleId }))
  ops.push(textOp({ id: id('footer'), frameId, x: L, y: fy, w: contentW, h: wordmark.fontSize * 1.3, text: footer.toUpperCase(), token: wordmark, align: fa, role: 'footer-wordmark', styleId }))
  if (tagline) ops.push(textOp({ id: id('tagline'), frameId, x: L, y: fy + wordmark.fontSize * 1.35, w: contentW, h: tag.fontSize * 1.3, text: tagline.toUpperCase(), token: tag, align: fa, role: 'footer-tagline', styleId }))
}

/** Draw the nav hint ("Swipe →") at the bottom right. */
function drawNav({ ops, frameId, id, styleId, p, S, margin, ox, W }, { bottom, nav, showFooter }) {
  const token = { ...S.body, fontSize: Math.round(S.body.fontSize * 0.95), color: p.ink, lineHeight: 1.2 }
  const label = `${nav || 'Swipe'} →`
  const nw = Math.round(label.length * token.fontSize * 0.62)
  ops.push(textOp({ id: id('nav'), frameId, x: ox + W - margin - nw, y: bottom - token.fontSize * (showFooter ? 3.2 : 1.4), w: nw, h: token.fontSize * 1.3, text: label, token, align: 'right', role: 'nav-hint', styleId }))
}

function numeralToken(S, p) {
  return { ...S.caption, fontSize: Math.round(S.title.fontSize * 0.9), fontWeight: 300, lineHeight: 1, color: p.muted, textTransform: undefined, letterSpacing: undefined }
}

function counterHeight(counter, S) {
  return counter.look === 'pill' ? Math.round(S.caption.fontSize * 2.6) : Math.round(S.title.fontSize * 0.9)
}

/** The type token each plain text block is set in. */
const TEXT_BLOCK_TOKENS = { eyebrow: 'caption', lede: 'lede', emphasis: 'emphasis' }

function drawPlainText(block, ctx, t, align) {
  const { x, y, w, h, S, id } = ctx
  t({ id: id(block.type), x, y, w, h, text: block.text, token: S[TEXT_BLOCK_TOKENS[block.type]], align, role: block.type })
}

function drawTitle(block, ctx, t, align) {
  const { x, y, w, h, S, id } = ctx
  const th = block.byline ? textHeight(cased(block.text, S.title), S.title, w) : h
  t({ id: id('title'), x, y, w, h: th, text: block.text, token: S.title, align, role: 'title' })
  if (block.byline) t({ id: id('byline'), x, y: y + th - S.title.fontSize * 0.08, w, h: h - th, text: block.byline, token: bylineToken(S), align, role: 'byline' })
}

function drawRule(block, ctx, t, align) {
  const { ops, frameId, x, y, w, p, hair, styleId, id } = ctx
  if (ctx.fullRule) ops.push(lineOp({ id: id('rule'), frameId, x, y, w, h: Math.max(1, hair), color: p.rule, role: 'rule', styleId }))
  else ops.push(lineOp({ id: id('rule'), frameId, x: align ? x + w * 0.45 : x, y, w: Math.round(w * 0.1), h: Math.max(1, hair), color: p.rule, role: 'rule', styleId }))
}

/** An inline line or a list, under its label when it has one. */
function drawLabelled(block, ctx, t) {
  const { x, y, w, h, S, unit, id } = ctx
  let cy = y
  if (block.label) {
    const lh = textHeight(block.label, S.label, w)
    const label = /[:：]$/.test(block.label) ? block.label : `${block.label}:`
    t({ id: id('label'), x, y: cy, w, h: lh, text: label, token: S.label, role: 'section-label' })
    cy += lh + unit * 0.4
  }
  const text = block.type === 'list' ? block.items.map(item => `•  ${item}`).join('\n') : block.text
  t({ id: id(block.type), x, y: cy, w, h: y + h - cy, text, token: S.body, role: block.type === 'list' ? 'list' : 'inline' })
}

/** How each block type is drawn. */
const BLOCK_DRAWERS = {
  eyebrow: drawPlainText,
  title: drawTitle,
  lede: drawPlainText,
  emphasis: drawPlainText,
  rule: drawRule,
  spacer: () => {},
  inline: drawLabelled,
  list: drawLabelled,
  columns: (block, ctx) => drawColumns(block, ctx),
  grid: (block, ctx) => drawGrid(block, ctx),
  flow: (block, ctx) => drawFlow(block, ctx),
  diagram: (block, ctx) => drawDiagramBlock(block, ctx),
  image: (block, ctx) => drawImage(block, ctx),
}

function drawBlock(block, ctx) {
  const { ops, frameId, styleId } = ctx
  const align = ctx.align === 'center' ? 'center' : undefined
  const t = (args) => ops.push(textOp({ frameId, styleId, ...args }))
  const draw = Object.hasOwn(BLOCK_DRAWERS, block.type) ? BLOCK_DRAWERS[block.type] : null
  if (draw) draw(block, ctx, t, align)
}

/** Which side of its row a picture sits on. */
function imageSide(block, ctx) {
  if (block.align) return block.align
  if (block.beside) return 'right'
  return ctx.align === 'center' ? 'center' : 'left'
}

/** The picture's box: its geometry, side, top-left corner and whether it is an illustration. */
function imagePlace(block, ctx) {
  const { x, y, w, h, S, unit } = ctx
  const g = imageGeometry(block, S, w, unit)
  const side = imageSide(block, ctx)
  const ix = side === 'right' ? x + w - g.iw : side === 'center' && !block.beside ? x + (w - g.iw) / 2 : x
  const pictureH = g.ih + (g.capH ? g.capH + unit * 0.4 : 0)
  const iy = y + Math.max(0, (h - pictureH) / 2)
  return { g, side, ix, iy, illustration: block.size !== 'photo' }
}

/**
 * The canvas crops pictures to their box, so a known shape gets a box of
 * exactly that shape inside the slot: the whole drawing always shows.
 */
function drawPicture(block, ctx, { g, side, ix, iy, illustration }) {
  const { ops, frameId, styleId, id } = ctx
  let bw = g.iw
  let bh = g.ih
  if (illustration && block.aspect) {
    bw = Math.min(g.iw, Math.round(g.ih * block.aspect))
    bh = Math.round(bw / block.aspect)
  }
  const bx = side === 'right' ? ix + g.iw - bw : side === 'left' ? ix : ix + (g.iw - bw) / 2
  ops.push(op('image', {
    id: id(illustration ? 'illustration' : 'image'),
    parentId: frameId,
    x: Math.round(bx),
    y: Math.round(iy + (g.ih - bh) / 2),
    w: bw,
    h: bh,
    src: block.src,
    fit: illustration ? 'contain' : 'cover',
    ...(block.subject ? { alt: block.subject } : {}),
  }, illustration ? 'illustration' : 'image', styleId))
}

/**
 * No picture yet (no key, preview, or the model failed): keep the slot so
 * the page holds its shape, and say what belongs there.
 */
function drawPictureSlot(block, ctx, { g, ix, iy }) {
  const { ops, frameId, S, unit, p, hair, radius, styleId, id } = ctx
  ops.push(rectOp({ id: id('illustration-slot'), frameId, x: ix, y: iy, w: g.iw, h: g.ih, stroke: p.rule, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 8), role: 'illustration-slot', styleId }))
  const hint = { ...S.caption, textTransform: undefined, lineHeight: 1.3 }
  const hintH = textHeight(block.subject, hint, g.iw - unit * 2)
  ops.push(textOp({ id: id('illustration-hint'), frameId, x: ix + unit, y: iy + (g.ih - hintH) / 2, w: g.iw - unit * 2, h: hintH, text: block.subject, token: hint, align: 'center', role: 'illustration-slot', styleId }))
}

function drawImageCaption(block, ctx, { g, ix, iy, illustration }) {
  const { ops, frameId, S, unit, styleId, id } = ctx
  const capToken = illustration ? { ...S.caption, fontStyle: 'italic', textTransform: undefined } : S.caption
  ops.push(textOp({ id: id('caption'), frameId, x: ix, y: iy + g.ih + unit * 0.4, w: g.capW, h: g.capH, text: block.caption, token: capToken, align: illustration ? 'center' : undefined, role: 'caption', styleId }))
}

function drawBeside(block, ctx, { g, side }) {
  const { ops, frameId, x, y, h, S, unit, styleId, id } = ctx
  const tx = side === 'right' ? x : x + g.iw + unit * 1.5
  ops.push(textOp({ id: id('beside'), frameId, x: tx, y: y + Math.max(0, (h - g.textH) / 2), w: g.textW, h: g.textH, text: block.beside, token: S.lede, role: 'lede', styleId }))
}

function drawImage(block, ctx) {
  const place = imagePlace(block, ctx)
  if (block.src) drawPicture(block, ctx, place)
  else drawPictureSlot(block, ctx, place)
  if (block.caption) drawImageCaption(block, ctx, place)
  if (block.beside && block.size !== 'wide') drawBeside(block, ctx, place)
}

function windowChrome({ ops, frameId, x, y, w, h, p, hair, radius, unit, styleId, id }) {
  ops.push(rectOp({ id: id('panel'), frameId, x, y, w, h, stroke: p.ink, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 12), role: 'diagram-container', styleId }))
  const barH = Math.round(unit * 1.4)
  ops.push(lineOp({ id: id('panel-bar'), frameId, x, y: y + barH, w, h: Math.max(1, hair), color: p.ink, role: 'diagram-container', styleId }))
  const dot = Math.max(5, Math.round(barH * 0.24))
  for (let i = 0; i < 3; i += 1) {
    ops.push(rectOp({ id: id('panel-dot'), frameId, x: x + unit * 0.7 + i * dot * 1.8, y: y + (barH - dot) / 2, w: dot, h: dot, geo: 'ellipse', stroke: p.ink, strokeWidth: 1, role: 'diagram-container', styleId }))
  }
  return barH
}

function drawColumns(block, ctx) {
  const { ops, frameId, x, y, w, h, S, unit, p, hair, radius, windowFrame, styleId, id } = ctx
  const framed = block.framed
  let top = y
  let left = x
  let width = w
  let height = h
  const tonalPanel = framed && !windowFrame && hair === 0
  if (framed) {
    if (windowFrame) {
      const barH = windowChrome({ ...ctx })
      top += barH
      height -= barH
    } else {
      ops.push(rectOp({
        id: id('panel'),
        frameId,
        x,
        y,
        w,
        h,
        fill: tonalPanel ? p.surface : 'none',
        stroke: tonalPanel ? 'none' : p.ink,
        strokeWidth: tonalPanel ? 0 : Math.max(1, hair),
        borderRadius: Math.min(radius, 12),
        role: 'diagram-container',
        styleId,
      }))
    }
    const pad = unit * 1.2
    top += pad
    left += pad
    width -= pad * 2
    height -= pad * 2
  }
  const g = columnGeometry(block, S, w, unit)
  const colW = width / g.n
  const inner = colW - unit
  const iconBox = g.iconBox
  block.columns.forEach((col, i) => {
    const cx = left + i * colW + unit / 2
    let cy = top
    if (i > 0) ops.push(lineOp({ id: id('col-rule'), frameId, x: left + i * colW, y: top, w: Math.max(1, hair), h: height, color: p.rule, role: 'column-rule', styleId }))
    if (iconBox) {
      const ix = cx + (inner - iconBox) / 2
      ops.push(rectOp({ id: id('icon-tile'), frameId, x: ix, y: cy, w: iconBox, h: iconBox, fill: tonalPanel ? p.paper : p.surface, stroke: hair ? p.rule : 'none', strokeWidth: hair, borderRadius: Math.min(radius, 8), role: 'icon-tile', styleId }))
      if (col.icon) {
        const gl = Math.round(iconBox * 0.56)
        ops.push(rectOp({ id: id('icon'), frameId, x: ix + (iconBox - gl) / 2, y: cy + (iconBox - gl) / 2, w: gl, h: gl, geo: 'icon', icon: col.icon, fill: 'none', stroke: p.ink, strokeWidth: 1.5, role: 'icon', styleId }))
      }
    }
    cy += g.rows.icon
    if (col.heading) {
      t2(ops, { id: id('col-heading'), frameId, x: cx, y: cy, w: inner, h: g.rows.heading - unit * 0.3, text: col.heading, token: S.colHeading, align: 'center', role: 'column-heading', styleId })
    }
    cy += g.rows.heading
    if (g.rows.subhead) {
      if (col.subhead) t2(ops, { id: id('col-sub'), frameId, x: cx, y: cy, w: inner, h: g.rows.subhead - unit * 1.2, text: col.subhead, token: S.colSub, align: 'center', role: 'column-subhead', styleId })
      ops.push(lineOp({ id: id('col-sub-rule'), frameId, x: cx, y: cy + g.rows.subhead - unit * 0.9, w: inner, h: Math.max(1, hair), color: p.rule, role: 'rule', styleId }))
    }
    cy += g.rows.subhead
    if (col.items.length) {
      const text = col.items.map(item => `• ${item}`).join('\n')
      t2(ops, { id: id('col-items'), frameId, x: cx, y: cy, w: inner, h: Math.max(10, top + height - cy), text, token: S.colItem, role: 'column-items', styleId })
    }
  })
}

function drawGrid(block, ctx) {
  const { ops, frameId, x, y, w, S, unit, styleId, id, card } = ctx
  const g = gridGeometry(block, S, w, unit, card)
  let ry = y
  for (const row of g.rows) {
    row.cells.forEach(({ item, index }, k) => {
      const cx = x + k * (g.colW + g.gutter)
      const start = ops.length
      drawGridCell(block, item, index, row, { ...ctx, x: cx, y: ry, g })
      ctx.cells?.list.push({ start, end: ops.length, x: cx, y: ry, w: g.colW, h: row.h, picture: Boolean(item.picture) })
    })
    ry += row.h + g.rowGap + (ctx.gridRowBonus || 0)
  }
  if (ctx.cells) Object.assign(ctx.cells, { columns: g.n, gutter: g.gutter, rowGap: g.rowGap + (ctx.gridRowBonus || 0) })
}

function drawGridCell(block, item, index, row, ctx) {
  const { ops, frameId, x: cx, y: ry, unit, styleId, id, g } = ctx
  if (item.picture) {
    drawGridPicture(item, { ...ctx, w: g.colW, h: row.picture })
    return
  }
  let cy = ry
  const numeral = gridNumeral(block, index)
  if (numeral) t2(ops, { id: id('grid-numeral'), frameId, x: cx, y: cy, w: g.colW, h: row.numeral, text: numeral, token: g.T.numeral, role: 'grid-numeral', styleId })
  cy += row.numeral
  if (item.heading) t2(ops, { id: id('grid-heading'), frameId, x: cx, y: cy, w: g.colW, h: row.heading - unit * 0.5, text: item.heading, token: g.T.heading, role: 'grid-heading', styleId })
  cy += row.heading
  if (item.text) t2(ops, { id: id('grid-text'), frameId, x: cx, y: cy, w: g.colW, h: Math.max(10, row.text), text: item.text, token: g.T.text, role: 'grid-text', styleId })
}

function drawGridPicture(item, ctx) {
  const { ops, frameId, x, y, w, h, S, unit, p, hair, radius, styleId, id } = ctx
  const side = Math.min(w, h)
  if (item.src) {
    let bw = side
    let bh = side
    if (item.aspect) {
      bw = Math.min(w, Math.round(h * item.aspect))
      bh = Math.round(bw / item.aspect)
    }
    ops.push(op('image', { id: id('illustration'), parentId: frameId, x: Math.round(x + (w - bw) / 2), y: Math.round(y + (h - bh) / 2), w: bw, h: bh, src: item.src, fit: 'contain', ...(item.subject ? { alt: item.subject } : {}) }, 'illustration', styleId))
    return
  }
  const sx = x + (w - side) / 2
  ops.push(rectOp({ id: id('illustration-slot'), frameId, x: sx, y, w: side, h: side, stroke: p.rule, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 8), role: 'illustration-slot', styleId }))
  const hint = { ...S.caption, textTransform: undefined, lineHeight: 1.3 }
  const hintH = textHeight(item.subject, hint, side - unit * 2)
  ops.push(textOp({ id: id('illustration-hint'), frameId, x: sx + unit, y: y + (side - hintH) / 2, w: side - unit * 2, h: hintH, text: item.subject, token: hint, align: 'center', role: 'illustration-slot', styleId }))
}

function drawDiagramBlock(block, ctx) {
  const { ops, frameId, x, y, w, h, S, unit, p, hair, radius, styleId, id, card, warnings, diagramBudget } = ctx
  const box = diagramBox(block, S, w, unit, card, diagramBudget)
  if (!box.plan.ok) return
  warnings.push(...box.plan.warnings)
  if (box.framed) {
    const frameH = box.chrome + box.plan.height
    if (box.window) windowChrome({ ...ctx, h: frameH })
    else ops.push(rectOp({ id: id('panel'), frameId, x, y, w, h: frameH, stroke: p.ink, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 12), role: 'diagram-container', styleId }))
  }
  const inner = { x: x + box.pad, y: y + box.bar + box.pad }
  drawDiagram(box.plan, {
    x: inner.x,
    y: inner.y,
    card,
    unit,
    id,
    emit: (type, config, role) => ops.push(op(type, { ...config, parentId: frameId }, role, styleId)),
  })
  if (block.caption) {
    const cy = y + box.chrome + box.plan.height + unit * 0.6
    ops.push(textOp({ id: id('caption'), frameId, x, y: cy, w, h: Math.max(10, y + h - cy), text: block.caption, token: S.caption, align: ctx.align === 'center' ? 'center' : undefined, role: 'caption', styleId }))
  }
}

function t2(ops, args) {
  ops.push(textOp(args))
}

function drawFlow(block, ctx) {
  const { ops, frameId, x, y, w, h, S, unit, p, hair, radius, styleId, id } = ctx
  let top = y
  let left = x
  let width = w
  if (block.framed) {
    ops.push(rectOp({ id: id('panel'), frameId, x, y, w, h, stroke: p.ink, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 12), role: 'diagram-container', styleId }))
    top += unit * 1.5
    left += unit * 1.5
    width -= unit * 3
  }
  const n = block.steps.length
  const arrowW = Math.round(S.body.fontSize * 2.4)
  const boxW = (width - arrowW * (n - 1)) / n
  const boxH = Math.round(S.body.fontSize * 3.2)
  const label = { ...S.body, fontSize: Math.round(S.body.fontSize * 0.95), lineHeight: 1.15, textTransform: 'uppercase' }
  block.steps.forEach((step, i) => {
    const bx = left + i * (boxW + arrowW)
    ops.push(rectOp({ id: id('flow-box'), frameId, x: bx, y: top, w: boxW, h: boxH, stroke: p.ink, strokeWidth: Math.max(1, hair), borderRadius: Math.min(radius, 8), role: 'flow-step', styleId }))
    const lines = estimateLines(step.toUpperCase(), label, boxW - unit)
    const th = lines * label.fontSize * label.lineHeight
    ops.push(textOp({ id: id('flow-label'), frameId, x: bx + unit / 2, y: top + (boxH - th) / 2, w: boxW - unit, h: th + 4, text: step, token: label, align: 'center', role: 'flow-step', styleId }))
    if (i < n - 1) {
      const arrow = { ...S.body, fontSize: Math.round(S.body.fontSize * 1.4), lineHeight: 1 }
      ops.push(textOp({ id: id('flow-arrow'), frameId, x: bx + boxW, y: top + (boxH - arrow.fontSize) / 2, w: arrowW, h: arrow.fontSize * 1.2, text: '→', token: arrow, align: 'center', role: 'flow-arrow', styleId }))
    }
  })
  if (block.loop) {
    const ly = top + boxH + boxH * 0.45
    const x1 = left + boxW / 2
    const x2 = left + (n - 1) * (boxW + arrowW) + boxW / 2
    ops.push(lineOp({ id: id('loop'), frameId, x: x1, y: ly, w: x2 - x1, h: Math.max(1, hair), color: p.ink, role: 'flow-loop', styleId }))
    ops.push(lineOp({ id: id('loop-up'), frameId, x: x1, y: top + boxH + 4, w: Math.max(1, hair), h: ly - top - boxH - 4, color: p.ink, role: 'flow-loop', styleId }))
    ops.push(lineOp({ id: id('loop-down'), frameId, x: x2, y: top + boxH + 4, w: Math.max(1, hair), h: ly - top - boxH - 4, color: p.ink, role: 'flow-loop', styleId }))
    const arrow = { ...S.body, fontSize: Math.round(S.body.fontSize * 1.1), lineHeight: 1 }
    ops.push(textOp({ id: id('loop-head'), frameId, x: x1 - arrow.fontSize / 2, y: top + boxH - 2, w: arrow.fontSize, h: arrow.fontSize, text: '↑', token: arrow, align: 'center', role: 'flow-loop', styleId }))
  }
}

/**
 * Compose an ordered series (postcards, slides) in one row or grid.
 * Each page gets its counter and the same footer; the last page drops the
 * nav hint.
 */
export function composeSeries({ card, format = 'postcard', pages = [], origin = { x: 120, y: 120 }, columns, footer, tagline, nav, vary, live, idPrefix = `series-${Date.now().toString(36)}` } = {}) {
  const list = (Array.isArray(pages) ? pages : []).slice(0, MAX_PAGES)
  if (list.length === 0) return { ok: false, error: 'composeSeries needs at least one page.', warnings: [] }
  const size = PAGE_FORMATS[format] || PAGE_FORMATS.postcard
  const perRow = Math.max(1, Math.min(columns || list.length, 6))
  const gap = Math.round(Math.min(size.w, size.h) * 0.08)
  const normalized = normalizeStyleCard(card, { id: card?.id, name: card?.name, sources: card?.sources })
  const cycle = vary ?? variesTone(normalized)
  const draw = (pageScale) => list.map((pg, i) => composePage({
    card: normalized,
    tone: pg?.tone ?? seriesTone(cycle, i),
    format,
    blocks: pg?.blocks,
    title: pg?.title,
    page: { number: i + 1, count: list.length },
    origin: { x: origin.x + (i % perRow) * (size.w + gap), y: origin.y + Math.floor(i / perRow) * (size.h + gap) },
    footer,
    tagline,
    nav,
    idPrefix: `${idPrefix}-p${i + 1}`,
    scale: pageScale,
    live,
  }))
  return seriesAnswer(atSharedScale(draw, list.length), { origin, perRow, size, gap, count: list.length })
}

/** A page's tone when the series cycles tones: paper first, then each tone in turn. */
function seriesTone(cycle, index) {
  if (!cycle) return undefined
  return index === 0 ? 'paper' : index - 1
}

/**
 * Fit each page alone, then redraw at one shared scale so the set reads as
 * one: the upper median page's scale, so one dense page can't shrink the
 * rest, even in a two-page set. Growth is capped at 1 here so a near-empty
 * page can't blow up the others; light pages take up slack in their gaps.
 * A page that needs smaller type than that keeps its own, and says so.
 */
function atSharedScale(draw, count) {
  const fitted = draw()
  const shrinks = fitted.filter(r => r.ok).map(r => Math.min(1, r.shrink)).sort((a, b) => a - b)
  const shared = shrinks.length ? shrinks[Math.floor(shrinks.length / 2)] : NaN
  if (count <= 1 || !Number.isFinite(shared)) return fitted
  return draw(shared).map((r, i) => {
    const own = fitted[i]
    if (!own.ok || own.shrink >= shared - 0.01) return r
    return { ...own, warnings: [...own.warnings, 'This page needed smaller type than the rest of the series; trim it or split it to match.'] }
  })
}

/** What composeSeries answers: every page's ops and warnings, and the bounds of the set. */
function seriesAnswer(results, { origin, perRow, size, gap, count }) {
  const failed = results.map((r, i) => (r.ok ? null : `Page ${i + 1}: ${r.error}`)).filter(Boolean)
  const rows = Math.ceil(count / perRow)
  return {
    ok: failed.length === 0,
    error: failed.join(' ') || undefined,
    ops: results.flatMap(r => r.ops || []),
    frameIds: results.map(r => r.frameId).filter(Boolean),
    warnings: results.flatMap((r, i) => (r.warnings || []).map(w => `Page ${i + 1}: ${w}`)),
    pages: results.map(r => ({ frameId: r.frameId, fill: r.fill, shrink: r.shrink })),
    bounds: {
      x: origin.x,
      y: origin.y,
      w: perRow * size.w + (perRow - 1) * gap,
      h: rows * size.h + (rows - 1) * gap,
    },
  }
}
