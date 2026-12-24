/**
 * oklchColor.js — OKLCH perceptual color module
 *
 * OKLCH (Oklab Lightness, Chroma, Hue) is a perceptually uniform color space.
 * Equal steps in L, C, or H produce equal perceived visual changes, making it
 * ideal for color theory operations, palette generation, and accessible design.
 *
 * Axes:
 *   L  (Lightness)  0–1      0 = black, 1 = white
 *   C  (Chroma)     0–~0.37  0 = gray, higher = more vivid
 *   H  (Hue)        0–360°   color wheel angle
 *
 * All color theory operations (complementary, triadic, tint scales, etc.)
 * are simple arithmetic on these axes.
 */

// ---------------------------------------------------------------------------
// Core conversion: OKLCH ↔ Oklab ↔ Linear sRGB ↔ sRGB ↔ Hex
// ---------------------------------------------------------------------------

const { PI, cos, sin, atan2, sqrt, cbrt, pow, round, max, min, _abs } = Math
const DEG = PI / 180
const RAD = 180 / PI

// -- sRGB gamma --

function linearToSrgb(c) {
  if (c <= 0.0031308) return c * 12.92
  return 1.055 * pow(c, 1 / 2.4) - 0.055
}

function srgbToLinear(c) {
  if (c <= 0.04045) return c / 12.92
  return pow((c + 0.055) / 1.055, 2.4)
}

// -- OKLCH → Hex --

function oklabToLinearRgb(L, a, b) {
  // Oklab → LMS cube roots
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b

  // Cube to get LMS
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  // LMS → linear sRGB
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ]
}

function oklchToOklab(L, C, H) {
  const hRad = H * DEG
  return [L, C * cos(hRad), C * sin(hRad)]
}

/**
 * Check if an OKLCH color is within sRGB gamut (with tiny epsilon).
 */
export function isInGamut(l, c, h) {
  const [L, a, b] = oklchToOklab(l, c, h)
  const rgb = oklabToLinearRgb(L, a, b)
  const e = 0.001
  return rgb.every((v) => v >= -e && v <= 1 + e)
}

/**
 * Gamut-map an OKLCH color by reducing chroma until it fits sRGB.
 * Uses binary search for precision.
 */
export function gamutMap(l, c, h) {
  if (isInGamut(l, c, h)) return { l, c, h }
  let lo = 0
  let hi = c
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (isInGamut(l, mid, h)) lo = mid
    else hi = mid
  }
  return { l, c: lo, h }
}

/**
 * Convert OKLCH to hex string.
 * Auto gamut-maps if out of sRGB range.
 * @param {number} l  Lightness 0–1
 * @param {number} c  Chroma 0–0.37
 * @param {number} h  Hue 0–360
 * @returns {string} Hex color e.g. "#ff3a2e"
 */
export function oklchToHex(l, c, h) {
  // Gamut-map if needed
  const safe = isInGamut(l, c, h) ? { l, c, h } : gamutMap(l, c, h)
  const [L, a, b] = oklchToOklab(safe.l, safe.c, safe.h)
  const linRgb = oklabToLinearRgb(L, a, b)

  const r = round(max(0, min(1, linearToSrgb(linRgb[0]))) * 255)
  const g = round(max(0, min(1, linearToSrgb(linRgb[1]))) * 255)
  const bl = round(max(0, min(1, linearToSrgb(linRgb[2]))) * 255)

  return '#' + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)
}

// -- Hex → OKLCH --

function parseHex(hex) {
  const h = (hex || '').replace('#', '').trim()
  if (h.length === 3) {
    // Expand shorthand: #abc → #aabbcc
    return [
      parseInt(h[0] + h[0], 16) / 255,
      parseInt(h[1] + h[1], 16) / 255,
      parseInt(h[2] + h[2], 16) / 255,
    ]
  }
  if (h.length !== 6) return null
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ]
}

/**
 * Convert hex string to OKLCH.
 * @param {string} hex  e.g. "#ff3a2e" or "#abc"
 * @returns {{ l: number, c: number, h: number }} OKLCH values
 */
export function hexToOklch(hex) {
  const rgb = parseHex(hex)
  if (!rgb) return { l: 0, c: 0, h: 0 }

  // sRGB → linear sRGB
  const lr = srgbToLinear(rgb[0])
  const lg = srgbToLinear(rgb[1])
  const lb = srgbToLinear(rgb[2])

  // Linear sRGB → LMS
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb

  // LMS → LMS cube roots
  const l_ = cbrt(l)
  const m_ = cbrt(m)
  const s_ = cbrt(s)

  // LMS cube roots → Oklab
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_

  // Oklab → OKLCH
  const C = sqrt(a * a + b * b)
  const H = (atan2(b, a) * RAD + 360) % 360

  return {
    l: round(L * 1000) / 1000,
    c: round(C * 1000) / 1000,
    h: C < 0.002 ? 0 : round(H * 10) / 10,
  }
}

// ---------------------------------------------------------------------------
// Color theory operations — all work in OKLCH
// ---------------------------------------------------------------------------

/**
 * Complementary color (opposite on the wheel).
 */
export function complementary({ l, c, h }) {
  return { l, c, h: (h + 180) % 360 }
}

/**
 * Analogous colors (neighbors on the wheel).
 * @param {number} angle  Degrees offset (default 30)
 * @returns {Array} [left, base, right]
 */
export function analogous({ l, c, h }, angle = 30) {
  return [
    { l, c, h: (h - angle + 360) % 360 },
    { l, c, h },
    { l, c, h: (h + angle) % 360 },
  ]
}

/**
 * Triadic colors (three equally spaced).
 */
export function triadic({ l, c, h }) {
  return [
    { l, c, h },
    { l, c, h: (h + 120) % 360 },
    { l, c, h: (h + 240) % 360 },
  ]
}

/**
 * Split-complementary (base + two flanking the complement).
 */
export function splitComplementary({ l, c, h }) {
  return [
    { l, c, h },
    { l, c, h: (h + 150) % 360 },
    { l, c, h: (h + 210) % 360 },
  ]
}

/**
 * Tetradic / square (four equally spaced).
 */
export function tetradic({ l, c, h }) {
  return [
    { l, c, h },
    { l, c, h: (h + 90) % 360 },
    { l, c, h: (h + 180) % 360 },
    { l, c, h: (h + 270) % 360 },
  ]
}

// ---------------------------------------------------------------------------
// Scale generators
// ---------------------------------------------------------------------------

/**
 * Generate N evenly-spaced hues at constant lightness/chroma.
 * Perfect for a color-wheel grid.
 * @param {{ l, c, h }} base  Starting color
 * @param {number} steps  Number of hues (default 12)
 */
export function hueWheel({ l, c, h }, steps = 12) {
  const step = 360 / steps
  return Array.from({ length: steps }, (_, i) => ({
    l,
    c,
    h: (h + i * step) % 360,
  }))
}

/**
 * Lightness tint scale — vary L while keeping chroma and hue.
 * Creates a consistent light-to-dark ramp of a single color.
 */
export function tintScale({ _l, c, h }, steps = 10, lMin = 0.25, lMax = 0.95) {
  return Array.from({ length: steps }, (_, i) => {
    const t = steps === 1 ? 0.5 : i / (steps - 1)
    return gamutMap(lMin + (lMax - lMin) * t, c, h)
  })
}

/**
 * Chroma scale — vary saturation at constant lightness and hue.
 * Goes from near-gray to vivid.
 */
export function chromaScale({ l, _c, h }, steps = 10, cMin = 0.01, cMax) {
  // Auto-detect max chroma that fits gamut if not provided
  const maxC = cMax ?? findMaxChroma(l, h)
  return Array.from({ length: steps }, (_, i) => {
    const t = steps === 1 ? 0.5 : i / (steps - 1)
    return { l, c: cMin + (maxC - cMin) * t, h }
  })
}

/**
 * Find the maximum chroma for a given L and H that fits sRGB gamut.
 */
export function findMaxChroma(l, h) {
  let lo = 0
  let hi = 0.4
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (isInGamut(l, mid, h)) lo = mid
    else hi = mid
  }
  return lo
}

// ---------------------------------------------------------------------------
// Adjustment helpers
// ---------------------------------------------------------------------------

/**
 * Adjust lightness by a delta. Positive = lighter, negative = darker.
 * Result is clamped to [0, 1] and gamut-mapped.
 */
export function adjustLightness({ l, c, h }, delta) {
  return gamutMap(max(0, min(1, l + delta)), c, h)
}

/**
 * Adjust chroma by a delta. Positive = more vivid, negative = more muted.
 * Result is clamped and gamut-mapped.
 */
export function adjustChroma({ l, c, h }, delta) {
  return gamutMap(l, max(0, c + delta), h)
}

/**
 * Rotate hue by degrees.
 */
export function rotateHue({ l, c, h }, degrees) {
  return { l, c, h: (h + degrees + 360) % 360 }
}

/**
 * Mix two OKLCH colors in perceptual space.
 * @param {number} t  0 = color a, 1 = color b
 */
export function mixOklch(a, b, t = 0.5) {
  // Handle hue interpolation (shortest path around the wheel)
  let dh = b.h - a.h
  if (dh > 180) dh -= 360
  if (dh < -180) dh += 360
  return gamutMap(
    a.l + (b.l - a.l) * t,
    a.c + (b.c - a.c) * t,
    (a.h + dh * t + 360) % 360
  )
}

// ---------------------------------------------------------------------------
// Reference colors — OKLCH values for common colors
// Pre-computed from sRGB primaries and common design colors.
// ---------------------------------------------------------------------------

export const OKLCH_REFERENCE = {
  // Neutrals
  white:      { l: 1.00, c: 0.000, h: 0 },
  black:      { l: 0.00, c: 0.000, h: 0 },
  gray95:     { l: 0.95, c: 0.000, h: 0 },
  gray90:     { l: 0.90, c: 0.000, h: 0 },
  gray80:     { l: 0.80, c: 0.000, h: 0 },
  gray70:     { l: 0.70, c: 0.000, h: 0 },
  gray60:     { l: 0.60, c: 0.000, h: 0 },
  gray50:     { l: 0.50, c: 0.000, h: 0 },
  gray40:     { l: 0.40, c: 0.000, h: 0 },
  gray30:     { l: 0.30, c: 0.000, h: 0 },
  gray20:     { l: 0.20, c: 0.000, h: 0 },
  gray10:     { l: 0.10, c: 0.000, h: 0 },

  // Vivid primaries
  red:        { l: 0.628, c: 0.258, h: 29.2 },
  green:      { l: 0.866, c: 0.295, h: 142.5 },
  blue:       { l: 0.452, c: 0.313, h: 264.1 },

  // Vivid secondaries
  yellow:     { l: 0.968, c: 0.211, h: 109.8 },
  cyan:       { l: 0.905, c: 0.155, h: 194.8 },
  magenta:    { l: 0.702, c: 0.322, h: 328.4 },

  // Common design colors
  orange:     { l: 0.792, c: 0.171, h: 55.0 },
  pink:       { l: 0.720, c: 0.170, h: 350.0 },
  purple:     { l: 0.500, c: 0.270, h: 303.0 },
  teal:       { l: 0.700, c: 0.120, h: 195.0 },
  indigo:     { l: 0.400, c: 0.250, h: 280.0 },
  lime:       { l: 0.850, c: 0.200, h: 130.0 },

  // Warm/cool neutrals
  warmGray:   { l: 0.600, c: 0.020, h: 60.0 },
  coolGray:   { l: 0.600, c: 0.015, h: 250.0 },
  cream:      { l: 0.950, c: 0.030, h: 90.0 },
  slate:      { l: 0.400, c: 0.020, h: 260.0 },
}

// ---------------------------------------------------------------------------
// Convenience: convert any color input to hex
// Accepts: oklch object {l,c,h}, hex string, or color name from reference
// ---------------------------------------------------------------------------

/**
 * Universal color resolver — takes OKLCH, hex, or reference name → hex.
 * @param {object|string} color
 * @returns {string} hex color
 */
export function resolveToHex(color) {
  if (!color) return '#000000'
  // Already hex
  if (typeof color === 'string') {
    if (color.startsWith('#')) return color
    // Check reference names
    const ref = OKLCH_REFERENCE[color]
    if (ref) return oklchToHex(ref.l, ref.c, ref.h)
    return color // pass through as-is (CSS color name, etc.)
  }
  // OKLCH object
  if (typeof color === 'object' && color.l !== undefined) {
    return oklchToHex(color.l, color.c || 0, color.h || 0)
  }
  return '#000000'
}
