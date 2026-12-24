/** Marker-style highlighter swatches (tablet quick-pick). */
export const HIGHLIGHTER_COLORS = [
  { id: 'yellow', hex: '#FFD600', label: 'Yellow' },
  { id: 'pink', hex: '#FF8A9B', label: 'Pink' },
  { id: 'orange', hex: '#FFAB40', label: 'Orange' },
  { id: 'green', hex: '#69F0AE', label: 'Green' },
  { id: 'blue', hex: '#40C4FF', label: 'Blue' },
  { id: 'purple', hex: '#B388FF', label: 'Purple' },
  { id: 'lime', hex: '#C6FF00', label: 'Lime' },
  { id: 'gray', hex: '#B0BEC5', label: 'Gray' },
]

export function isHighlighterColor(hex) {
  if (!hex) return false
  const norm = hex.toUpperCase()
  return HIGHLIGHTER_COLORS.some((c) => c.hex.toUpperCase() === norm)
}
