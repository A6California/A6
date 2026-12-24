/**
 * Em → native canvas color mapping, shared by BOTH style-op executors:
 *  - emStreamService.executeManipulate (legacy TLDraw + fallback paths)
 *  - emCanvasActionExecutor (native-engine history-backed path)
 *
 * Extracted from emStreamService (PR #439 added the mindnode fill mapping
 * there, but the native engine routes `manipulate` through
 * emCanvasActionExecutor, which silently dropped fills — Em reported
 * success while nodes never changed color).
 */

import { categoryColor, roleColor } from '../utils/shapeColor.js'

/**
 * TLDraw named colors -> hex (lowercase). Keep aligned with native adapter
 * color verification so semantic colors from Em can become exact primitive fills.
 */
export const EM_TLDRAW_COLOR_HEX_BY_NAME = {
  black: '#2a2929',
  white: '#ffffff',
  grey: '#d4d0cb',
  'light-violet': '#cebfe8',
  violet: '#b39ed6',
  blue: '#7bb3d6',
  'light-blue': '#a8cde8',
  yellow: '#f5ca49',
  orange: '#f5956b',
  green: '#8ecfa0',
  'light-green': '#b5d46e',
  'light-red': '#f5a0a0',
  red: '#e86b5f',
}

const EM_NATIVE_EXTRA_COLOR_HEX_BY_NAME = {
  purple: '#a855f7',
  pink: '#ec4899',
  teal: '#14b8a6',
  cyan: '#06b6d4',
  brown: '#a16207',
  lime: '#84cc16',
  // Pastel tints — soft backgrounds for mind-map nodes and primitives
  // (must resolve BEFORE mapEmColor's fuzzy match turns them saturated).
  'light-yellow': '#fef9c3',
  'pale-yellow': '#fefce8',
  'pale-green': '#dcfce8',
  'pale-blue': '#dbeafe',
  // Common LLM / human soft aliases that would otherwise fuzzy-saturate
  // (e.g. soft-yellow → includes "yellow" → #f5ca49).
  'soft-yellow': '#fef9c3',
  'soft-green': '#dcfce8',
  'soft-blue': '#dbeafe',
  lavender: '#cebfe8',
}

/**
 * Normalize CSS-ish color strings to a 6-digit lowercase hex when possible.
 * Accepts #RGB, #RRGGBB, #RRGGBBAA (alpha stripped), and rgb/rgba().
 */
export function normalizeCssColorToHex(raw) {
  if (raw == null) return null
  const s = String(raw).trim()
  if (!s) return null

  const hexMatch = s.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/)
  if (hexMatch) {
    const h = hexMatch[1]
    if (h.length === 3) {
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toLowerCase()
    }
    // 6 or 8 — use RGB only (strip alpha for fills / contrast).
    return `#${h.slice(0, 6)}`.toLowerCase()
  }

  const rgbMatch = s.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*[0-9.]+)?\s*\)$/i)
  if (rgbMatch) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(Number(n))))
    const toHex = (n) => clamp(n).toString(16).padStart(2, '0')
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`
  }

  return null
}

export function mapEmColor(color) {
  if (color == null) return null
  const raw = String(color).trim()
  if (!raw) return null
  // Pass hex and rgb values through directly (native canvas supports them).
  if (raw.startsWith('#') || raw.toLowerCase().startsWith('rgb')) return raw
  const colorMap = {
    black: 'black',
    grey: 'grey',
    gray: 'grey',
    white: 'white',
    'light-violet': 'light-violet',
    violet: 'violet',
    purple: 'violet',
    blue: 'blue',
    'light-blue': 'light-blue',
    yellow: 'yellow',
    orange: 'orange',
    green: 'green',
    'light-green': 'light-green',
    'light-red': 'light-red',
    red: 'red',
    pink: 'light-red',
  }
  const normalized = raw.toLowerCase().replace(/\s+/g, '-')
  if (colorMap[normalized]) return colorMap[normalized]
  // Fuzzy match: catch LLM hallucinations like "greenMap", "blueish", "reddark".
  const validColors = ['black', 'grey', 'light-violet', 'violet', 'blue', 'light-blue', 'yellow', 'orange', 'green', 'light-green', 'red', 'light-red']
  const fuzzy = validColors.find(vc => normalized.startsWith(vc) || normalized.includes(vc))
  return fuzzy || null
}

export function mapEmColorToNativeHex(color) {
  if (color == null) return null
  const raw = String(color).trim()
  if (!raw) return null

  const cssHex = normalizeCssColorToHex(raw)
  if (cssHex) return cssHex

  // A6-587: Em's colour words name the soft category set (build_map node
  // fills, style ops on mind-map nodes), the same set as every agent fill.
  const role = roleColor(raw)
  if (role) return role.toLowerCase()
  const soft = categoryColor(raw)
  if (soft) return soft.toLowerCase()

  const normalized = raw.toLowerCase().replace(/\s+/g, '-')
  if (EM_NATIVE_EXTRA_COLOR_HEX_BY_NAME[normalized]) {
    return EM_NATIVE_EXTRA_COLOR_HEX_BY_NAME[normalized]
  }

  const mapped = mapEmColor(raw)
  if (mapped && EM_TLDRAW_COLOR_HEX_BY_NAME[mapped]) {
    return EM_TLDRAW_COLOR_HEX_BY_NAME[mapped]
  }
  return null
}

export function getNativePrimitiveStyleColorUpdate(shape, opParams = {}) {
  const isNativePrimitive = shape?.type === 'solid-primitive' || shape?.type === 'primitive'
  if (!isNativePrimitive || opParams?.color == null) return null
  // Shapes with a TLDraw palette color prop already use the normal color branch.
  if (shape.props?.color !== undefined) return null
  const fillHex = mapEmColorToNativeHex(opParams.color)
  return fillHex ? { fillHex } : null
}

/** True when a style op carries an explicit mindnode color/fill intent. */
export function hasMindnodeColorIntent(opParams = {}) {
  const raw = opParams?.fillHex ?? opParams?.fill ?? opParams?.color
  if (raw == null) return false
  return String(raw).trim().length > 0
}

/**
 * Background fill for mind-map nodes from a style op's color/fill params.
 * Accepts palette names, hex (#RGB/#RRGGBB/#RRGGBBAA), or rgb/rgba();
 * 'none'/'default'/'clear' resets to the stylesheet default.
 * Returns a props patch with canonical `fill` (renderer key) and `fillHex`
 * (compat for the native adapter remap), or null when the params carry no
 * usable color.
 */
export function getMindnodeFillUpdate(opParams = {}) {
  const raw = opParams?.fillHex ?? opParams?.fill ?? opParams?.color
  if (raw == null) return null
  const normalized = String(raw).trim().toLowerCase()
  if (!normalized) return null
  if (normalized === 'none' || normalized === 'default' || normalized === 'clear') {
    // Empty string clears fill via adapter/merge; matches human Default swatch.
    return { fill: '', fillHex: '' }
  }
  const hex = mapEmColorToNativeHex(raw)
  return hex ? { fill: hex, fillHex: hex } : null
}
