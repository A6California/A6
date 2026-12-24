/**
 * Pixel eraser utilities for native draw shapes (point arrays + perfect-freehand).
 */

const DEFAULT_RUN_GAP = 8
export const DEFAULT_ERASER_SIZE = 16

/**
 * Convert eraser diameter (`size`) to radius (`size / 2`), falling back to default.
 */
export function eraserRadiusFromSize(size = DEFAULT_ERASER_SIZE) {
  const n = Number(size)
  return Number.isFinite(n) && n > 0 ? n / 2 : DEFAULT_ERASER_SIZE / 2
}

/**
 * Squared Euclidean distance from point (px, py) to segment (ax, ay) -> (bx, by).
 */
export function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const vx = bx - ax
  const vy = by - ay
  const lenSq = vx * vx + vy * vy
  if (lenSq === 0) {
    const dx = px - ax
    const dy = py - ay
    return dx * dx + dy * dy
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq))
  const cx = ax + t * vx
  const cy = ay + t * vy
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy
}

/**
 * Interpolate eraser centers from `from` to `to` with step <= max(1, radius * 0.5).
 */
export function interpolateEraserSegment(from, to, size = DEFAULT_ERASER_SIZE) {
  if (!from || !Number.isFinite(from.x) || !Number.isFinite(from.y)) {
    return [{ x: to.x, y: to.y }]
  }
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dist = Math.hypot(dx, dy)
  const step = Math.max(1, eraserRadiusFromSize(size) * 0.5)
  const count = Math.max(1, Math.ceil(dist / step))
  const samples = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    samples.push({ x: from.x + dx * t, y: from.y + dy * t })
  }
  return samples
}

function resolveSegmentOrigin(eraserX, eraserY, prev) {
  if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
    return { ax: prev.x, ay: prev.y }
  }
  return { ax: eraserX, ay: eraserY }
}

function splitKeptIndicesIntoRuns(pts, keptIndices) {
  const runs = [[pts[keptIndices[0]]]]
  for (let i = 1; i < keptIndices.length; i++) {
    if (keptIndices[i] !== keptIndices[i - 1] + 1) {
      runs.push([pts[keptIndices[i]]])
    } else {
      runs[runs.length - 1].push(pts[keptIndices[i]])
    }
  }
  return runs.filter((run) => run.length >= 2)
}

/**
 * Split points into contiguous runs when gap between neighbors exceeds maxGap (page px).
 * @param {Array<{x: number, y: number}>} points
 * @param {number} maxGap
 * @returns {Array<Array<{x: number, y: number}>>}
 */
export function splitPointsIntoRuns(points, maxGap = DEFAULT_RUN_GAP) {
  if (!points?.length) return []
  const runs = [[points[0]]]
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]
    const cur = points[i]
    const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y)
    if (dist > maxGap) runs.push([cur])
    else runs[runs.length - 1].push(cur)
  }
  return runs.filter((run) => run.length >= 2)
}

/**
 * Keep points whose page-space position is outside the eraser circle/segment.
 * `size` is the eraser diameter (radius is `size / 2`).
 */
export function filterPointsOutsideEraser(points, shapeX, shapeY, eraserX, eraserY, size, prev = null) {
  const radius = eraserRadiusFromSize(size)
  const r2 = radius * radius
  const { ax, ay } = resolveSegmentOrigin(eraserX, eraserY, prev)
  return points.filter((p) =>
    pointToSegmentDistSq(shapeX + p.x, shapeY + p.y, ax, ay, eraserX, eraserY) > r2
  )
}

function bboxFromPoints(points, shapeX, shapeY) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    const px = shapeX + p.x
    const py = shapeY + p.y
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
  }
  return { minX, minY, maxX, maxY, w: Math.max(maxX - minX, 1), h: Math.max(maxY - minY, 1) }
}

/**
 * Build draw shape records from a run of points in page space.
 */
export function drawShapeFromPagePoints(run, props, pageId, zIndex) {
  const { minX, minY, w, h } = bboxFromPoints(run, 0, 0)
  return {
    type: 'draw',
    x: minX,
    y: minY,
    w,
    h,
    pageId,
    zIndex,
    props: {
      ...props,
      points: run.map((p) => ({ ...p, x: p.x - minX, y: p.y - minY })),
    },
  }
}

/**
 * Apply pixel eraser to one draw shape.
 * Treats `size` as diameter (radius `size / 2`) and checks the swept segment
 * from `prev` (when provided) to `(eraserX, eraserY)` so fast swipes don't skip.
 * Uses index-based splitting: only splits where points were actually removed,
 * not at natural gaps from fast drawing (which can exceed distance thresholds).
 * @returns {{ unchanged: true } | { delete: true } | { replace: object[], deleteId: string }}
 */
export function pixelEraseDrawShape(shape, eraserX, eraserY, size, prev = null) {
  const pts = shape.props?.points
  if (!pts?.length) return { unchanged: true }

  const radius = eraserRadiusFromSize(size)
  const r2 = radius * radius
  const { ax, ay } = resolveSegmentOrigin(eraserX, eraserY, prev)
  const keptIndices = []
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    if (pointToSegmentDistSq(shape.x + p.x, shape.y + p.y, ax, ay, eraserX, eraserY) > r2) {
      keptIndices.push(i)
    }
  }

  if (keptIndices.length === pts.length) return { unchanged: true }
  if (keptIndices.length < 2) return { delete: true, deleteId: shape.id }

  // Split into runs at index discontinuities (where points were erased)
  const validRuns = splitKeptIndicesIntoRuns(pts, keptIndices)
  if (!validRuns.length) return { delete: true, deleteId: shape.id }

  const pageRuns = validRuns.map((run) =>
    run.map((p) => ({ ...p, x: shape.x + p.x, y: shape.y + p.y }))
  )

  const { tool, color, size: strokeSize, opacity, simulatePressure } = shape.props ?? {}
  const baseProps = {
    tool,
    color,
    size: strokeSize,
    opacity,
    ...(simulatePressure !== undefined ? { simulatePressure } : {}),
  }
  const replacements = pageRuns.map((run) =>
    drawShapeFromPagePoints(run, baseProps, shape.pageId, shape.zIndex)
  )

  if (replacements.length === 1 && replacements[0].props.points.length === pts.length) {
    return { unchanged: true }
  }

  return { replace: replacements, deleteId: shape.id }
}

/**
 * Find draw shapes on page whose bbox intersects eraser circle/segment (cheap prefilter).
 * `size` is the eraser diameter (radius is `size / 2`).
 */
export function drawShapesInEraserBounds(shapes, currentPageId, eraserX, eraserY, size, prev = null) {
  const pad = eraserRadiusFromSize(size)
  const { ax, ay } = resolveSegmentOrigin(eraserX, eraserY, prev)
  const minX = Math.min(ax, eraserX) - pad
  const maxX = Math.max(ax, eraserX) + pad
  const minY = Math.min(ay, eraserY) - pad
  const maxY = Math.max(ay, eraserY) + pad
  return Object.values(shapes).filter((s) => {
    if (s.type !== 'draw' || s.pageId !== currentPageId) return false
    return (
      maxX >= s.x &&
      minX <= s.x + s.w &&
      maxY >= s.y &&
      minY <= s.y + s.h
    )
  })
}
