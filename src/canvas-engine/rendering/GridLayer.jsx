/**
 * A6 Canvas Engine — Grid Layer
 *
 * First-class A1-L12 grid rendered as a repeating SVG <pattern> plus visible cell labels.
 *
 * Grid spec:
 *  - 12×12 cells (A–L columns, 1–12 rows)
 *  - 480px per cell (12 × tldraw's 40px snap increment)
 *  - Minor grid lines at 80px intervals within each cell (6 subdivisions)
 *  - Cell addresses rendered at top-left corner of each cell
 */
import { memo, useId, useMemo } from 'react'
import { CELL_SIZE, GRID_COLS, GRID_ROWS } from '../core/store'

const MINOR_DIVISIONS = 6           // 480 / 6 = 80px minor grid
const MINOR_SIZE = CELL_SIZE / MINOR_DIVISIONS
const MIN_ZOOM_FOR_MINOR = 0.3      // Only show minor lines when zoomed in enough
const MIN_ZOOM_FOR_LABELS = 0.25    // Only show cell address labels at this zoom+

function positiveMod(value, period) {
  return ((value % period) + period) % period
}

function visibleAddressLabels(cx, cy, zoom, viewportW, viewportH) {
  if (zoom < MIN_ZOOM_FOR_LABELS) return []
  const vLeft = -cx
  const vTop = -cy
  const vRight = vLeft + viewportW / zoom
  const vBottom = vTop + viewportH / zoom
  const startCol = Math.max(0, Math.floor(vLeft / CELL_SIZE))
  const endCol = Math.min(GRID_COLS, Math.ceil(vRight / CELL_SIZE) + 1)
  const startRow = Math.max(0, Math.floor(vTop / CELL_SIZE))
  const endRow = Math.min(GRID_ROWS, Math.ceil(vBottom / CELL_SIZE) + 1)

  const labels = []
  const span = CELL_SIZE * zoom
  for (let c = startCol; c < endCol; c++) {
    const screenX = (c * CELL_SIZE + cx) * zoom
    if (screenX < -span || screenX > viewportW + span) continue
    const colLetter = String.fromCharCode(65 + c)
    for (let r = startRow; r < endRow; r++) {
      const screenY = (r * CELL_SIZE + cy) * zoom
      if (screenY < -span || screenY > viewportH + span) continue
      labels.push({ x: screenX + 5, y: screenY + 14, text: `${colLetter}${r + 1}`, key: `l${c}-${r}` })
    }
  }
  return labels
}

function computeGridGeometry(cx, cy, zoom, viewportW, viewportH) {
  const z = Math.max(zoom, 1e-4)
  const majorTile = CELL_SIZE * z
  const minorTile = MINOR_SIZE * z
  const showMinor = z >= MIN_ZOOM_FOR_MINOR
  // Shift pattern away from tile edges so strokes never clip on pattern bounds.
  const shift = showMinor ? minorTile / 2 : majorTile / 2
  const patX = positiveMod(cx * z, majorTile) - shift
  const patY = positiveMod(cy * z, majorTile) - shift
  const minorOffsets = showMinor
    ? Array.from({ length: MINOR_DIVISIONS - 1 }, (_, idx) => shift + (idx + 1) * minorTile)
    : []

  return {
    majorTile,
    patX,
    patY,
    majorPos: shift,
    minorOffsets,
    labels: visibleAddressLabels(cx, cy, z, viewportW, viewportH),
  }
}

export const GridLayer = memo(function GridLayer({ camera, viewportW, viewportH, visible = true }) {
  const { x: cx, y: cy, z: zoom } = camera
  const patternId = useId()

  const grid = useMemo(
    () => (visible ? computeGridGeometry(cx, cy, zoom, viewportW, viewportH) : null),
    [cx, cy, zoom, viewportW, viewportH, visible],
  )

  if (!visible || !grid) return null

  return (
    <svg
      className="nce-grid-layer"
      style={{ position: 'absolute', top: 0, left: 0, width: viewportW, height: viewportH, pointerEvents: 'none' }}
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={patternId}
          patternUnits="userSpaceOnUse"
          x={grid.patX}
          y={grid.patY}
          width={grid.majorTile}
          height={grid.majorTile}
        >
          {/* Minor lines drawn first so major lines stay crisp over them */}
          {grid.minorOffsets.map((pos, idx) => (
            <line key={`nv${idx}`} x1={pos} y1={0} x2={pos} y2={grid.majorTile} className="nce-grid-minor-line" />
          ))}
          {grid.minorOffsets.map((pos, idx) => (
            <line key={`nh${idx}`} x1={0} y1={pos} x2={grid.majorTile} y2={pos} className="nce-grid-minor-line" />
          ))}
          <line x1={grid.majorPos} y1={0} x2={grid.majorPos} y2={grid.majorTile} className="nce-grid-cell-line" />
          <line x1={0} y1={grid.majorPos} x2={grid.majorTile} y2={grid.majorPos} className="nce-grid-cell-line" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={viewportW} height={viewportH} fill={`url(#${patternId})`} />

      {/* Cell address labels */}
      {grid.labels.map(label => (
        <text key={label.key} x={label.x} y={label.y} className="nce-grid-address">{label.text}</text>
      ))}
    </svg>
  )
})
