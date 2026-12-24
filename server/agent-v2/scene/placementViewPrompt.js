import { expandToPlacementView, normalizeRect } from '../tools/placement/geometry.js'

/**
 * Camera vs placement-region lines for the Em scene prompt.
 * Visibility stays on the live camera; `place` uses the zoomed-out working view.
 */
export function formatViewportPlacementLines(viewport, zoomLevel) {
  if (!viewport) return []
  const x1 = Math.round(viewport.x)
  const y1 = Math.round(viewport.y)
  const x2 = Math.round(viewport.x + (viewport.width ?? viewport.w ?? 0))
  const y2 = Math.round(viewport.y + (viewport.height ?? viewport.h ?? 0))
  const cx = Math.round(viewport.x + (viewport.width ?? viewport.w ?? 0) / 2)
  const cy = Math.round(viewport.y + (viewport.height ?? viewport.h ?? 0) / 2)
  const zoom = zoomLevel ? Math.round(zoomLevel * 100) / 100 : null
  const lines = [
    `Viewport (visible camera): x ${x1}–${x2}, y ${y1}–${y2}; center (${cx}, ${cy})${zoom ? `; zoom ${zoom}` : ''}`,
  ]
  const working = expandToPlacementView(normalizeRect(viewport))
  if (working) {
    const wx1 = Math.round(working.x)
    const wy1 = Math.round(working.y)
    const wx2 = Math.round(working.x + working.w)
    const wy2 = Math.round(working.y + working.h)
    lines.push(
      `Placement working view (zoomed-out default): x ${wx1}–${wx2}, y ${wy1}–${wy2}. ` +
        `Use \`place\` against this working view — do not squeeze new work into a tight camera. ` +
        `Beside / next-to may sit just outside the current frame; that is correct.`,
    )
  }
  return lines
}
