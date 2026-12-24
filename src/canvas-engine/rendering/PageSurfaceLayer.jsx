/**
 * A6 Canvas Engine — Page Surface Layer
 *
 * Renders white A6-shaped page silhouettes on the grey backdrop, in screen
 * space (reactive to pan/zoom, like GridLayer/DotGridLayer). Pages are anchored
 * in page coordinates and centered on the canvas, so they pan/zoom with content.
 *
 * Two layouts:
 *  - 'page'  → a single A6 page (focus one page)
 *  - 'pages' → a 2×3 grid of A6 pages with 80px gaps (think spatially / story)
 *
 * Pages are purely a background decoration — they don't clip or capture content.
 */
import { useMemo } from 'react'

// Portrait A6, snapped to the 80px minor grid (≈ true A6 105:148 ratio).
const PAGE_W = 800
const PAGE_H = 1120
const GAP = 80                 // one minor-grid cell between pages
const CORNER_RADIUS = 8        // page-space radius (scaled by zoom on screen)
const LABEL_INSET_X = 14       // screen-space inset for the corner marking
const LABEL_INSET_Y = 22
export const MIN_ZOOM_FOR_LABELS = 0.25 // matches GridLayer.jsx

// Page-space anchor for the block's top-left. Sits near the canvas origin (the
// default camera view) and on the 80px minor grid, so pages stay visible by
// default and align with the cell grid when toggling between modes.
const ORIGIN_X = 80
const ORIGIN_Y = 80

/**
 * Page rectangles (page coordinates), anchored near the canvas origin.
 * @param {'page' | 'pages'} layout
 * @returns {{ id: string, x: number, y: number, w: number, h: number, label: string }[]}
 */
function pageRects(layout) {
  const cols = layout === 'pages' ? 3 : 1
  const rows = layout === 'pages' ? 2 : 1

  const originX = ORIGIN_X
  const originY = ORIGIN_Y

  const rects = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      rects.push({
        id: `${layout}-${r}-${c}`,
        x: originX + c * (PAGE_W + GAP),
        y: originY + r * (PAGE_H + GAP),
        w: PAGE_W,
        h: PAGE_H,
        // Single page reads as "A6"; the grid numbers panels (01–06) in reading order (story sequence).
        label: layout === 'pages' ? String(r * cols + c + 1).padStart(2, '0') : 'A6',
      })
    }
  }
  return rects
}

export function PageSurfaceLayer({ camera, viewportW, viewportH, layout = 'page' }) {
  const { x: cx, y: cy, z: zoom } = camera
  const z = Number.isFinite(zoom) ? Math.max(zoom, 1e-4) : 1
  const showLabels = z >= MIN_ZOOM_FOR_LABELS

  const pages = useMemo(() => {
    return pageRects(layout)
      .map((p) => {
        const sx = (p.x + cx) * z
        const sy = (p.y + cy) * z
        const sw = p.w * z
        const sh = p.h * z
        const rx = Math.max(0, Math.min(CORNER_RADIUS * z, sw / 2, sh / 2))
        return { id: p.id, sx, sy, sw, sh, rx, label: p.label }
      })
      // Cull pages fully outside the viewport.
      .filter((p) => p.sx + p.sw > -1 && p.sx < viewportW + 1 && p.sy + p.sh > -1 && p.sy < viewportH + 1)
  }, [cx, cy, z, viewportW, viewportH, layout])

  return (
    <svg
      className="nce-grid-layer nce-page-surface"
      style={{ position: 'absolute', top: 0, left: 0, width: viewportW, height: viewportH, pointerEvents: 'none' }}
      aria-hidden="true"
    >
      {pages.map((p) => (
        <g key={p.id} data-page-id={p.id}>
          <rect
            className="nce-page-surface__rect"
            x={p.sx}
            y={p.sy}
            width={p.sw}
            height={p.sh}
            rx={p.rx}
          />
          {showLabels && (
            <text
              className="nce-page-surface__label"
              x={p.sx + LABEL_INSET_X}
              y={p.sy + LABEL_INSET_Y}
            >
              {p.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
