export const DESIGNER_PALETTES = [
  {
    id: 'warm-sand',
    // A6 default palette (locked / view-only in Settings UI)
    name: 'A6',
    colors: [
      { name: 'Black', value: 'black', hex: '#1F1F1F' },
      { name: 'Grey', value: 'grey', hex: '#7A7D81' },
      { name: 'Light Violet', value: 'light-violet', hex: '#F4F1F1' },
      { name: 'Violet', value: 'violet', hex: '#E9CEE5' },
      { name: 'Blue', value: 'blue', hex: '#6E9AC9' },
      // Keep token id stable (tldraw expects 'light-blue'), but rename the swatch label in our UI.
      { name: 'Warm', value: 'light-blue', hex: '#F0DBC7' },
      { name: 'Yellow', value: 'yellow', hex: '#FFD600' },
      { name: 'Orange', value: 'orange', hex: '#EE8B3A' },
      { name: 'Green', value: 'green', hex: '#65C466' },
      { name: 'Light Green', value: 'light-green', hex: '#DFE5CA' },
      { name: 'Light Red', value: 'light-red', hex: '#F0C7C8' },
      { name: 'Red', value: 'red', hex: '#ED8F7C' },
    ],
  },
  {
    id: 'cool-slate',
    name: 'Cool Slate',
    colors: [
      { name: 'Black', value: 'black', hex: '#1f2937' },
      { name: 'Grey', value: 'grey', hex: '#6b7280' },
      { name: 'Light Violet', value: 'light-violet', hex: '#d8b4fe' },
      { name: 'Violet', value: 'violet', hex: '#8b5cf6' },
      { name: 'Blue', value: 'blue', hex: '#3b82f6' },
      { name: 'Light Blue', value: 'light-blue', hex: '#93c5fd' },
      { name: 'Yellow', value: 'yellow', hex: '#f6d365' },
      { name: 'Orange', value: 'orange', hex: '#fb923c' },
      { name: 'Light Green', value: 'light-green', hex: '#a7f3d0' },
      { name: 'Green', value: 'green', hex: '#22c55e' },
      { name: 'Light Red', value: 'light-red', hex: '#fca5a5' },
      { name: 'Red', value: 'red', hex: '#ef4444' },
    ],
  },
  {
    id: 'neutral-paper',
    name: 'Neutral Paper',
    colors: [
      { name: 'Black', value: 'black', hex: '#1a1a1a' },
      { name: 'Grey', value: 'grey', hex: '#666666' },
      { name: 'Light Violet', value: 'light-violet', hex: '#ddd6fe' },
      { name: 'Violet', value: 'violet', hex: '#7c3aed' },
      { name: 'Blue', value: 'blue', hex: '#4b7bec' },
      { name: 'Light Green', value: 'light-green', hex: '#8fd2b1' },
      { name: 'Green', value: 'green', hex: '#3ba16f' },
      { name: 'Light Blue', value: 'light-blue', hex: '#a7c5ff' },
      { name: 'Yellow', value: 'yellow', hex: '#f4d48b' },
      { name: 'Light Red', value: 'light-red', hex: '#f5b0b0' },
      { name: 'Orange', value: 'orange', hex: '#f29f67' },
      { name: 'Red', value: 'red', hex: '#ef6a6a' },
    ],
  },
]

export function getPaletteById(id) {
  return DESIGNER_PALETTES.find((p) => p.id === id) || DESIGNER_PALETTES[0]
}

/**
 * Settings palette library (versioned palettes)
 *
 * A palette is:
 * - id: string (stable identifier; new id == new version)
 * - name: string
 * - colors: [{ name, value, hex }] (12 entries matching tldraw defaultColorNames)
 * - createdAt / updatedAt: ISO timestamps
 */

export function createPaletteLibraryFromDesignerPalettes(nowIso = new Date().toISOString()) {
  const library = {}
  for (const p of DESIGNER_PALETTES) {
    library[p.id] = {
      id: p.id,
      name: p.name,
      colors: (p.colors || []).map((c) => ({ ...c })),
      createdAt: nowIso,
      updatedAt: nowIso,
    }
  }
  return library
}

export function getPaletteFromLibrary(paletteLibrary, id) {
  if (paletteLibrary && id && paletteLibrary[id]) return paletteLibrary[id]
  const first = paletteLibrary ? Object.values(paletteLibrary)[0] : null
  if (first) return first
  // Final fallback: baked-in designer palettes.
  return {
    id: DESIGNER_PALETTES[0].id,
    name: DESIGNER_PALETTES[0].name,
    colors: (DESIGNER_PALETTES[0].colors || []).map((c) => ({ ...c })),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

export function generatePaletteId(prefix = 'palette') {
  // Not cryptographically strong; just unique enough for local settings versioning.
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function clonePaletteAsNewVersion(palette, { name } = {}) {
  const now = new Date().toISOString()
  const baseName = name || palette?.name || 'Palette'
  return {
    id: generatePaletteId('palette'),
    name: baseName,
    colors: (palette?.colors || []).map((c) => ({ ...c })),
    createdAt: now,
    updatedAt: now,
  }
}

export function updatePaletteSwatch(palette, colorId, nextHex) {
  if (!palette) return palette
  const colors = (palette.colors || []).map((c) => {
    if (c.value !== colorId) return c
    return { ...c, hex: nextHex }
  })
  return { ...palette, colors, updatedAt: new Date().toISOString() }
}

export function updatePaletteSwatchName(palette, colorId, nextName) {
  if (!palette) return palette
  const name = (nextName || '').trim()
  if (!name) return palette
  const colors = (palette.colors || []).map((c) => {
    if (c.value !== colorId) return c
    return { ...c, name }
  })
  return { ...palette, colors, updatedAt: new Date().toISOString() }
}

export function updatePaletteName(palette, nextName) {
  if (!palette) return palette
  const name = (nextName || '').trim()
  if (!name) return palette
  return { ...palette, name, updatedAt: new Date().toISOString() }
}
