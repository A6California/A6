/**
 * Exact hex colors of board shapes, read from the shape alone.
 *
 * For board shapes (note, primitive, text, frame, arrow, document, mindnode):
 * resolves the exact rendered #rrggbb hex for fill, stroke, text, and inline
 * <mark data-color> highlights. Nothing here needs a window, so Em's
 * `sample_colors` tool reads shapes through this file. Reading the pixels of a
 * rendered image needs the page and stays in `sampleShapeColors.js`.
 */

import { textColorForBackground } from './colorContrast.js'
import { TLDRAW_COLORS, categoryColor, resolveEditColor } from './shapeColor.js'

const NOTE_NAMED_HEX = {
  yellow: '#F5CA49',
  orange: '#F5956B',
  pink: '#F5A0A0',
  green: '#8ECFA0',
  blue: '#7BB3D6',
  purple: '#B39ED6',
  violet: '#B39ED6',
  grey: '#D4D0CB',
  gray: '#D4D0CB',
  white: '#FFFFFF',
  black: '#2A2929',
  red: '#E86B5F',
  lime: '#B5D46E',
}

export function rgbToHex(r, g, b) {
  const byte = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${byte(r)}${byte(g)}${byte(b)}`
}

function parseRgbString(raw) {
  const m = raw.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  return m ? rgbToHex(Number(m[1]), Number(m[2]), Number(m[3])) : null
}

function expandShortHex(raw) {
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    const [, r, g, b] = raw
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return null
}

const IGNORED_COLOR_WORDS = new Set(['', 'none', 'transparent'])

function lookupNamedHex(key, isNote) {
  if (isNote && NOTE_NAMED_HEX[key]) return NOTE_NAMED_HEX[key].toLowerCase()
  const resolved = TLDRAW_COLORS[key] || categoryColor(key) || resolveEditColor(key, { agent: true })
  return resolved ? expandShortHex(resolved) : null
}

/** Resolve any A6 color token, CSS rgb(), or hex into a lowercase #rrggbb hex (or null). */
export function normalizeHexColor(value, { isNote = false } = {}) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  const key = raw.toLowerCase()
  if (IGNORED_COLOR_WORDS.has(key)) return null
  return expandShortHex(raw) || parseRgbString(raw) || lookupNamedHex(key, isNote)
}

/** Extract unique hex colors from inline <mark data-color="..."> tags. */
export function extractInlineMarkHexes(html) {
  if (typeof html !== 'string' || !html.includes('<mark')) return []
  const seen = new Set()
  const re = /<mark\b[^>]*data-color=["']([^"']+)["'][^>]*>/gi
  let m
  while ((m = re.exec(html))) {
    const hex = normalizeHexColor(m[1])
    if (hex) seen.add(hex)
  }
  return [...seen]
}

function fillColorOf(shape) {
  const p = shape?.props || {}
  if (shape.type === 'note') return normalizeHexColor(p.color || 'yellow', { isNote: true })
  if (shape.type === 'frame' || shape.type === 'document' || shape.type === 'text-document') {
    return normalizeHexColor(p.background)
  }
  if (shape.type === 'primitive' || shape.type === 'mindnode') return normalizeHexColor(p.fill)
  return null
}

export function contrastHex(fillHex) {
  const c = textColorForBackground(fillHex)
  return /^#f/i.test(c) || /^rgba?\(\s*255/i.test(c) ? '#ffffff' : '#18181b'
}

function textColorOf(shape, fill) {
  const p = shape?.props || {}
  if (shape.type === 'text') return normalizeHexColor(p.color) || '#18181b'
  if (shape.type === 'primitive') return normalizeHexColor(p.labelColor) || (fill ? contrastHex(fill) : null)
  if (shape.type === 'note' && fill) return contrastHex(fill)
  return null
}

function strokeColorOf(shape) {
  const p = shape?.props || {}
  if (shape.type === 'arrow' || shape.type === 'line') return normalizeHexColor(p.color) || '#18181b'
  return normalizeHexColor(p.strokeColor || p.stroke)
}

/** Read exact resolved #rrggbb colors from any non-image board shape. */
export function readShapeColors(shape) {
  if (!shape || shape.type === 'image') return null
  const fill = fillColorOf(shape)
  const stroke = strokeColorOf(shape)
  const textColor = textColorOf(shape, fill)
  const marks = extractInlineMarkHexes(shape.props?.htmlContent || shape.props?.content)
  return {
    id: shape.id,
    type: shape.type,
    ...(fill ? { fill, contrastText: contrastHex(fill) } : {}),
    ...(stroke ? { stroke } : {}),
    ...(textColor ? { textColor } : {}),
    ...(marks.length ? { marks } : {}),
  }
}
