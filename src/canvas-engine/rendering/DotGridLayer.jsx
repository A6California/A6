/**
 * A6 Canvas Engine — subtle page-space dot grid rendered via repeating SVG <pattern>.
 * Dots sit on a square lattice in page coordinates; spacing is 20px at full density.
 * Stride increases when (a) dots would be closer than MIN_SCREEN_DOT_SPACING on screen
 * (zoomed out) or (b) the viewport would exceed MAX_DOTS.
 * Dot radius scales with on-screen spacing (stride×zoom) so 50–100% isn’t “puffy” and 20% isn’t chunky.
 */
import { memo, useId, useMemo } from 'react'

const DOT_PAGE_SPACING = 20
/** Preserve zoom-out stride threshold when many dots would crowd the viewport. */
const MAX_DOTS = 6500
/** Minimum distance between dot centers on screen — higher = calmer when zoomed out. */
const MIN_SCREEN_DOT_SPACING = 22
/** Dot radius as a fraction of on-screen spacing (stride×zoom); tuned so 200% zoom feels right. */
const DOT_RADIUS_FRAC = 0.031
const DOT_R_MIN = 0.42
const DOT_R_MAX = 1.28

function positiveMod(value, period) {
  return ((value % period) + period) % period
}

function computeDotPattern(cx, cy, zoom, viewportW, viewportH) {
  const z = Math.max(zoom, 1e-4)
  const vSpanX = Math.max(0, viewportW / z)
  const vSpanY = Math.max(0, viewportH / z)

  // 20px page grid is ~4px apart on screen at z=0.2 — enforce a floor in screen space.
  let stride = Math.max(
    DOT_PAGE_SPACING,
    Math.ceil(MIN_SCREEN_DOT_SPACING / z / DOT_PAGE_SPACING) * DOT_PAGE_SPACING,
  )
  while ((Math.ceil(vSpanX / stride) + 2) * (Math.ceil(vSpanY / stride) + 2) > MAX_DOTS && stride < 640) {
    stride += DOT_PAGE_SPACING
  }

  const tile = stride * z
  const dotR = Math.min(DOT_R_MAX, Math.max(DOT_R_MIN, tile * DOT_RADIUS_FRAC))
  const ox = positiveMod(cx * z, tile)
  const oy = positiveMod(cy * z, tile)
  return { tile, dotR, patX: ox - tile / 2, patY: oy - tile / 2 }
}

export const DotGridLayer = memo(function DotGridLayer({ camera, viewportW, viewportH }) {
  const { x: cx, y: cy, z: zoom } = camera
  const patternId = useId()
  const { tile, dotR, patX, patY } = useMemo(
    () => computeDotPattern(cx, cy, zoom, viewportW, viewportH),
    [cx, cy, zoom, viewportW, viewportH],
  )

  return (
    <svg
      className="nce-grid-layer nce-dot-grid-layer"
      style={{ position: 'absolute', top: 0, left: 0, width: viewportW, height: viewportH, pointerEvents: 'none' }}
      aria-hidden="true"
    >
      <defs>
        <pattern id={patternId} patternUnits="userSpaceOnUse" x={patX} y={patY} width={tile} height={tile}>
          <circle cx={tile / 2} cy={tile / 2} r={dotR} className="nce-grid-dot" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={viewportW} height={viewportH} fill={`url(#${patternId})`} />
    </svg>
  )
})
