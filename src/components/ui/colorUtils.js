/**
 * OKLCH Paper Grid, perceptual color helpers, recent custom colors, and picker mode preference
 * for A6's unified ColorPicker.
 */

import { hexToOklch, oklchToHex } from '../../utils/oklchColor.js'

const RECENT_COLORS_KEY = 'a6:recent-colors:v1'
export const RECENT_COLORS_CHANGED_EVENT = 'a6-recent-colors-changed'
const PICKER_MODE_KEY = 'a6:color-picker-mode:v1'
export const PICKER_MODE_CHANGED_EVENT = 'a6-color-picker-mode-changed'
const MAX_RECENT = 6

/**
 * 8 curated A6 hues × 4 perceptual lightness tiers (Paper · Soft · Mid · Ink).
 * Includes every A6 canvas default and board palette color so 1-click picks always look cohesive on warm paper.
 */
export const OKLCH_PAPER_GRID = Object.freeze([
  // Row 1 — Paper tints
  { hex: '#FFFFFF', name: 'Paper White' },
  { hex: '#F5F3F0', name: 'Warm Paper' },
  { hex: '#FBF2D4', name: 'Pale Butter' },
  { hex: '#F8EDE2', name: 'Soft Sand' },
  { hex: '#F5E9F3', name: 'Pale Lilac' },
  { hex: '#E4F0F8', name: 'Ice Blue' },
  { hex: '#E5F3EA', name: 'Mint Wash' },
  { hex: '#FAE4E0', name: 'Blush' },
  // Row 2 — Soft stickies & fills
  { hex: '#E9E7E4', name: 'Stone' },
  { hex: '#D4D0CB', name: 'Warm Grey' },
  { hex: '#F5CA49', name: 'A6 Yellow' },
  { hex: '#F0DBC7', name: 'Warm Peach' },
  { hex: '#E9CEE5', name: 'Soft Violet' },
  { hex: '#A8CDE8', name: 'Sky Blue' },
  { hex: '#A8D5BA', name: 'Sage' },
  { hex: '#F5B4A8', name: 'Soft Coral' },
  // Row 3 — Mid tones
  { hex: '#9E9B97', name: 'Mid Grey' },
  { hex: '#7A7D81', name: 'Slate' },
  { hex: '#E3A82B', name: 'Ochre' },
  { hex: '#DE8A52', name: 'Terracotta' },
  { hex: '#B39ED6', name: 'Lavender' },
  { hex: '#7BB3D6', name: 'A6 Blue' },
  { hex: '#6BB385', name: 'Leaf' },
  { hex: '#E26D5C', name: 'Brick' },
  // Row 4 — Deep inks
  { hex: '#2A2928', name: 'Charcoal' },
  { hex: '#1A1A1A', name: 'Ink Black' },
  { hex: '#8C5808', name: 'Deep Amber' },
  { hex: '#8F3F14', name: 'Burnt Rust' },
  { hex: '#5E4585', name: 'Plum' },
  { hex: '#1971C2', name: 'Drafting Blue' },
  { hex: '#2F6B46', name: 'Forest' },
  { hex: '#A3261F', name: 'Crimson' },
])

const GRID_NAMES = new Map(OKLCH_PAPER_GRID.map((c) => [c.hex.toUpperCase(), c.name]))

const RGB_RE = /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)\s*(?:,\s*|\s+)(\d{1,3}(?:\.\d+)?)\s*(?:,\s*|\s+)(\d{1,3}(?:\.\d+)?)(?:\s*(?:,|\/)\s*(?:\d*\.?\d+%?))?\s*\)$/i

function channelToHex(raw) {
  const n = Math.max(0, Math.min(255, Math.round(Number(raw))))
  return n.toString(16).padStart(2, '0').toUpperCase()
}

function parseRgbHex(trimmed) {
  const m = RGB_RE.exec(trimmed)
  if (!m) return null
  return `#${channelToHex(m[1])}${channelToHex(m[2])}${channelToHex(m[3])}`
}

export function normalizeHex(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const rgbHex = parseRgbHex(trimmed)
  if (rgbHex) return rgbHex
  const raw = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const [r, g, b] = raw
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw}`.toUpperCase()
  return null
}

export function nameForHex(hex) {
  const norm = normalizeHex(hex)
  return (norm && GRID_NAMES.get(norm)) || 'Custom'
}

export function hexToSafeOklch(hex) {
  const norm = normalizeHex(hex) || '#7BB3D6'
  const { l, c, h } = hexToOklch(norm)
  return {
    l: Math.round(Math.min(0.99, Math.max(0.12, l)) * 100),
    c: Math.round(Math.min(0.28, Math.max(0, c)) * 1000),
    h: Number.isFinite(h) ? Math.round(((h % 360) + 360) % 360) : 204,
  }
}

export function safeOklchToHex({ l, c, h }) {
  const hex = oklchToHex(
    Math.min(1, Math.max(0, Number(l) / 100)),
    Math.min(0.32, Math.max(0, Number(c) / 1000)),
    ((Number(h) % 360) + 360) % 360
  )
  return normalizeHex(hex) || '#7BB3D6'
}

export function oklchGradient(stops) {
  return `linear-gradient(to right, ${stops.join(', ')})`
}

export function readRecentColors() {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(RECENT_COLORS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeHex).filter(Boolean).slice(0, MAX_RECENT)
  } catch {
    return []
  }
}

export function pushRecentColor(hex) {
  const norm = normalizeHex(hex)
  if (!norm || typeof window === 'undefined') return readRecentColors()
  const next = [norm, ...readRecentColors().filter((c) => c !== norm)].slice(0, MAX_RECENT)
  try {
    window.localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next))
    window.dispatchEvent(new CustomEvent(RECENT_COLORS_CHANGED_EVENT, { detail: { colors: next } }))
  } catch { /* ignore */ }
  return next
}

export function readColorPickerMode() {
  if (typeof window === 'undefined') return 'grid'
  try {
    return window.localStorage.getItem(PICKER_MODE_KEY) === 'sliders' ? 'sliders' : 'grid'
  } catch {
    return 'grid'
  }
}

export function writeColorPickerMode(mode) {
  const next = mode === 'sliders' ? 'sliders' : 'grid'
  if (typeof window === 'undefined') return next
  try {
    window.localStorage.setItem(PICKER_MODE_KEY, next)
    window.dispatchEvent(new CustomEvent(PICKER_MODE_CHANGED_EVENT, { detail: { mode: next } }))
  } catch { /* ignore */ }
  return next
}
