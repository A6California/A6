import { hexToOklch, oklchToHex } from '../../utils/oklchColor.js'

const INK = 'rgba(0,0,0,0.85)'
export const CANVAS_PAPER = '#FDFCFB'
export const LARGE_LABEL_MIN_FONT_SIZE = 24
export const NORMAL_TEXT_CONTRAST = 4.5
export const LARGE_TEXT_CONTRAST = 3

const TINT_CHROMA_RETENTION = 0.5
const TINT_CHROMA_MAX = 0.055
const TONAL_CACHE_LIMIT = 512

/** Parse #rgb, #rrggbb or rgb()/rgba() into [r, g, b, alpha], or null. */
function parseRgbChannels(color) {
  if (!color || typeof color !== 'string') return null
  const s = color.trim()
  if (s.startsWith('#')) {
    const raw = s.slice(1)
    const hex = raw.length === 3
      ? raw.split('').map(char => `${char}${char}`).join('')
      : raw
    if (hex.length !== 6) return null
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    if ([r, g, b].some((n) => Number.isNaN(n))) return null
    return [r, g, b, 1]
  }
  const m = s.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*\.?\d+))?/i
  )
  if (!m) return null
  return [
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4]))),
  ]
}

function luminanceFromChannels(r, g, b) {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255
}

function channelsToHex([r, g, b]) {
  const channel = value => Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

function compositeOver(foreground, background) {
  const alpha = foreground[3] ?? 1
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
    1,
  ]
}

function wcagLuminance([r, g, b]) {
  const linear = value => {
    const channel = value / 255
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** WCAG contrast ratio between two supported CSS colors. */
export function contrastRatio(foreground, background) {
  const fg = Array.isArray(foreground) ? foreground : parseRgbChannels(foreground)
  const bg = Array.isArray(background) ? background : parseRgbChannels(background)
  if (!fg || !bg) return 1
  const light = Math.max(wcagLuminance(fg), wcagLuminance(bg))
  const dark = Math.min(wcagLuminance(fg), wcagLuminance(bg))
  return (light + 0.05) / (dark + 0.05)
}

/** Relative luminance of a #hex or rgb()/rgba() color (0–1). */
export function hexLuminance(color) {
  const rgb = parseRgbChannels(color)
  if (!rgb) return 0.5
  return luminanceFromChannels(...rgb)
}

/** Default body text color for a background (auto light/dark). */
export function textColorForBackground(color) {
  const rgb = parseRgbChannels(color)
  if (!rgb) return INK
  return luminanceFromChannels(...rgb) < 0.45 ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)'
}

/** Primitive labels are weight 500, so WCAG's 24px regular threshold applies. */
export function minimumContrastForPrimitiveLabel(fontSize = 14, fontWeight = 500) {
  const isLarge = Number(fontSize) >= LARGE_LABEL_MIN_FONT_SIZE
    || (Number(fontWeight) >= 700 && Number(fontSize) >= 18.66)
  return isLarge ? LARGE_TEXT_CONTRAST : NORMAL_TEXT_CONTRAST
}

function prefersLightText([r, g, b]) {
  return luminanceFromChannels(r, g, b) < 0.45
}

/**
 * Derive same-hue, reduced-chroma ink and move only its OKLCH lightness until
 * it clears the requested contrast. If the legacy polarity cannot reach the
 * bar (for example small white type on saturated blue), use the other polarity.
 */
function tonalInkOnBackground(backgroundRgb, tintRgb, minContrast) {
  const tint = hexToOklch(channelsToHex(tintRgb))
  const chroma = Math.min(tint.c * TINT_CHROMA_RETENTION, TINT_CHROMA_MAX)
  const backgroundHex = channelsToHex(backgroundRgb)
  const legacyLight = prefersLightText(backgroundRgb)
  const extremeRatio = light => contrastRatio(light ? '#ffffff' : '#000000', backgroundHex)
  const wantsLight = extremeRatio(legacyLight) >= minContrast
    ? legacyLight
    : !legacyLight
  const startTone = wantsLight ? 0.96 : 0.30
  const toward = wantsLight ? 1 : 0
  let best = wantsLight ? '#ffffff' : '#000000'
  let bestRatio = contrastRatio(best, backgroundHex)

  for (let step = 0; step <= 32; step += 1) {
    const tone = startTone + (toward - startTone) * (step / 32)
    const candidate = oklchToHex(tone, chroma, tint.h)
    const ratio = contrastRatio(candidate, backgroundHex)
    if (ratio > bestRatio) {
      best = candidate
      bestRatio = ratio
    }
    if (ratio >= minContrast) return candidate
  }
  return best
}

const primitiveLabelCache = new Map()

/**
 * Label colour for a primitive shape's centered label.
 *
 * Filled geometry gets same-hue tonal ink. Unfilled geometry sits on paper:
 * reuse its stroke when that clears the size-aware bar, otherwise darken the
 * stroke's hue into readable ink. This role is intentionally primitive-only;
 * notes, cards, documents, free text and mind nodes retain the flat helpers.
 */
export function primitiveLabelColor(
  fill,
  noFill,
  stroke,
  { fontSize = 14, fontWeight = 500, paper = CANVAS_PAPER } = {},
) {
  const minContrast = minimumContrastForPrimitiveLabel(fontSize, fontWeight)
  const cacheKey = `${fill}|${noFill}|${stroke}|${minContrast}|${paper}`
  const cached = primitiveLabelCache.get(cacheKey)
  if (cached) return cached

  const paperRgb = parseRgbChannels(paper) ?? [253, 252, 251, 1]
  const fillRgb = parseRgbChannels(fill)
  const effectivelyUnfilled = noFill || !fillRgb || (fillRgb[3] ?? 1) === 0
  let result = INK

  if (!effectivelyUnfilled) {
    const renderedFill = compositeOver(fillRgb, paperRgb)
    result = tonalInkOnBackground(renderedFill, fillRgb, minContrast)
  } else {
    const strokeRgb = parseRgbChannels(stroke)
    if (strokeRgb && (strokeRgb[3] ?? 1) > 0) {
      const renderedStroke = compositeOver(strokeRgb, paperRgb)
      const renderedStrokeHex = channelsToHex(renderedStroke)
      result = contrastRatio(renderedStrokeHex, paper) >= minContrast
        ? renderedStrokeHex
        : tonalInkOnBackground(paperRgb, strokeRgb, minContrast)
    }
  }

  if (primitiveLabelCache.size >= TONAL_CACHE_LIMIT) primitiveLabelCache.clear()
  primitiveLabelCache.set(cacheKey, result)
  return result
}

/** Muted placeholder text derived from the foreground color. */
export function placeholderColorForBackground(color) {
  const rgb = parseRgbChannels(color)
  if (!rgb) return '#adb5bd'
  return luminanceFromChannels(...rgb) < 0.45 ? 'rgba(255,255,255,0.45)' : '#adb5bd'
}

/** True when a swatch needs a visible border (near-white fills). */
export function isLightHex(hex) {
  if (!hex || !hex.startsWith('#')) return false
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) > 210
}

export function colorsMatch(a, b) {
  if (!a || !b) return false
  return String(a).toLowerCase().replace(/\s/g, '') === String(b).toLowerCase().replace(/\s/g, '')
}
