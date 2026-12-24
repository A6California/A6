import { getPaletteFromLibrary } from '../../utils/palettes'

const NATIVE_COLOR_PALETTE_KEY = 'a6:native-color-palette:v2'
export const NATIVE_COLOR_PALETTE_CHANGED_EVENT = 'a6-native-color-palette-changed'

export const DEFAULT_NATIVE_COLOR_PALETTE = [
  '#FFFFFF',
  '#1F1F1F',
  '#7A7D81',
  '#E9CEE5',
  '#6E9AC9',
  '#F0DBC7',
  '#A8D5BA',
  '#F5CA49',
]

function normalizeHex(value) {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (!/^#?[0-9a-fA-F]{6}$/.test(v)) return null
  return v.startsWith('#') ? v.toUpperCase() : `#${v.toUpperCase()}`
}

export function readStoredNativeColorPalette() {
  if (typeof window === 'undefined') return [...DEFAULT_NATIVE_COLOR_PALETTE]
  try {
    const raw = window.localStorage.getItem(NATIVE_COLOR_PALETTE_KEY)
    if (!raw) return [...DEFAULT_NATIVE_COLOR_PALETTE]
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...DEFAULT_NATIVE_COLOR_PALETTE]
    const normalized = parsed.map(normalizeHex).filter(Boolean)
    if (normalized.length === 0) return [...DEFAULT_NATIVE_COLOR_PALETTE]
    // Extend shorter stored palettes with new defaults (migration-safe)
    while (normalized.length < DEFAULT_NATIVE_COLOR_PALETTE.length) {
      normalized.push(DEFAULT_NATIVE_COLOR_PALETTE[normalized.length])
    }
    return normalized.slice(0, DEFAULT_NATIVE_COLOR_PALETTE.length)
  } catch {
    return [...DEFAULT_NATIVE_COLOR_PALETTE]
  }
}

export function writeStoredNativeColorPalette(colors) {
  if (typeof window === 'undefined') return [...DEFAULT_NATIVE_COLOR_PALETTE]
  const normalized = Array.isArray(colors)
    ? colors.slice(0, DEFAULT_NATIVE_COLOR_PALETTE.length).map(normalizeHex)
    : []
  if (normalized.length !== DEFAULT_NATIVE_COLOR_PALETTE.length || normalized.some(v => !v)) {
    return readStoredNativeColorPalette()
  }
  window.localStorage.setItem(NATIVE_COLOR_PALETTE_KEY, JSON.stringify(normalized))
  window.dispatchEvent(new CustomEvent(NATIVE_COLOR_PALETTE_CHANGED_EVENT, { detail: { colors: normalized } }))
  return normalized
}

export function updateStoredNativeColorPaletteSlot(index, hex) {
  const nextHex = normalizeHex(hex)
  if (nextHex == null) return readStoredNativeColorPalette()
  const palette = readStoredNativeColorPalette()
  if (!Number.isInteger(index) || index < 0 || index >= palette.length) return palette
  palette[index] = nextHex
  return writeStoredNativeColorPalette(palette)
}

/**
 * Map a Settings Appearance palette onto the native 8-slot color picker.
 * Slot 0 stays white; remaining slots fill from the Settings swatches in order.
 */
export function buildNativeSlotsFromSettingsPalette(palette) {
  const slots = ['#FFFFFF']
  const seen = new Set(['#FFFFFF'])
  for (const entry of palette?.colors || []) {
    const hex = normalizeHex(entry?.hex)
    if (!hex || seen.has(hex)) continue
    seen.add(hex)
    slots.push(hex)
    if (slots.length >= DEFAULT_NATIVE_COLOR_PALETTE.length) break
  }
  while (slots.length < DEFAULT_NATIVE_COLOR_PALETTE.length) {
    const fallback = DEFAULT_NATIVE_COLOR_PALETTE[slots.length]
    slots.push(fallback)
  }
  return slots
}

/**
 * Push the current Settings default palette into the native canvas picker.
 * Called when the user chooses "Use as default" in Appearance.
 */
export function syncNativePaletteFromSettings(settings) {
  const palette = getPaletteFromLibrary(
    settings?.paletteLibrary,
    settings?.defaultPaletteId || settings?.paletteId
  )
  const slots = buildNativeSlotsFromSettingsPalette(palette)
  return writeStoredNativeColorPalette(slots)
}
