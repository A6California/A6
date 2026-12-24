/**
 * Editorial inline text-highlight palette shared by TipTap, CSS, SVG/PNG export,
 * and Em's text-marking tools. Light tints pair with dark ink (#1a1a1a); dark
 * highlights (e.g. black / charcoal / dark custom hex) automatically reverse to
 * crisp white ink (#ffffff).
 */
import { contrastRatio } from './colorContrast.js'

export const DEFAULT_TEXT_HIGHLIGHT = '#f6d45a'
export const LIGHT_HIGHLIGHT_INK = '#1a1a1a'
export const DARK_HIGHLIGHT_INK = '#ffffff'

export const TEXT_HIGHLIGHT_COLORS = Object.freeze([
  { id: 'yellow', hex: '#f6d45a', label: 'Yellow', aliases: ['gold', 'amber-light', 'default'] },
  { id: 'blue', hex: '#cfe8ff', label: 'Blue', aliases: ['sky', 'cyan', 'ice'] },
  { id: 'pink', hex: '#ffd4dc', label: 'Pink', aliases: ['rose', 'red', 'coral', 'blush'] },
  { id: 'green', hex: '#c8f2d4', label: 'Green', aliases: ['mint', 'sage', 'emerald'] },
  { id: 'orange', hex: '#ffe0b8', label: 'Orange', aliases: ['amber', 'peach', 'apricot'] },
  { id: 'purple', hex: '#e5d4ff', label: 'Purple', aliases: ['lavender', 'violet', 'lilac'] },
  { id: 'gray', hex: '#e6e6e6', label: 'Gray', aliases: ['grey', 'neutral', 'slate'] },
  { id: 'black', hex: '#18181b', label: 'Black', aliases: ['charcoal', 'dark', 'ink'] },
])

const BY_NAME = new Map()
for (const entry of TEXT_HIGHLIGHT_COLORS) {
  BY_NAME.set(entry.id, entry.hex)
  for (const alias of entry.aliases) BY_NAME.set(alias, entry.hex)
}

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/** Resolve a named color or hex string to a safe CSS highlight background hex, or null. */
export function resolveTextHighlightColor(color) {
  if (typeof color !== 'string') return null
  const trimmed = color.trim().toLowerCase()
  if (!trimmed) return null
  if (BY_NAME.has(trimmed)) return BY_NAME.get(trimmed)
  if (HEX_RE.test(trimmed)) return trimmed
  return null
}

/** Pick readable foreground ink (#1a1a1a or #ffffff) for any highlight background color. */
export function highlightInkColor(bgColor) {
  const resolved = resolveTextHighlightColor(bgColor) || (typeof bgColor === 'string' ? bgColor.trim() : '')
  if (!resolved) return LIGHT_HIGHLIGHT_INK
  const onDark = contrastRatio(DARK_HIGHLIGHT_INK, resolved)
  const onLight = contrastRatio(LIGHT_HIGHLIGHT_INK, resolved)
  return onDark > onLight ? DARK_HIGHLIGHT_INK : LIGHT_HIGHLIGHT_INK
}

/** True for legacy colored-sticky white <mark> backgrounds that text/white-note export repaints yellow. */
export function isLegacyWhiteHighlight(color) {
  if (typeof color !== 'string') return false
  const norm = color.trim().toLowerCase().replace(/\s+/g, '')
  return norm === '#fff' || norm === '#ffffff' || norm === 'white' || norm === 'rgb(255,255,255)'
}
