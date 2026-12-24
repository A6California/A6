import { arrowPageBounds } from './connectorGeometry'

/** One A6 grid cell — keep neighbors mounted so pan does not pop. */
export const VIEWPORT_CULL_PAD = 480

const CELL_SIZE = 512
const SPATIAL_THRESHOLD = 128
const MAX_CELLS_PER_SHAPE = 16
const CELL_COORD_OFFSET = 33554432
const CELL_COORD_STRIDE = 67108864

const spatialGridCache = new WeakMap()

export function shapeIntersectsViewport(shape, viewport, pad = VIEWPORT_CULL_PAD) {
  if (!shape || !viewport) return true
  const x = Number(shape.x) || 0
  const y = Number(shape.y) || 0
  const w = Number(shape.w) || 0
  const h = Number(shape.h) || 0
  const left = viewport.x - pad
  const top = viewport.y - pad
  const right = viewport.x + viewport.w + pad
  const bottom = viewport.y + viewport.h + pad
  return !(x + w < left || y + h < top || x > right || y > bottom)
}

function cellKey(cx, cy) {
  if (
    cx >= -CELL_COORD_OFFSET
    && cx < CELL_COORD_OFFSET
    && cy >= -CELL_COORD_OFFSET
    && cy < CELL_COORD_OFFSET
  ) {
    return (cx + CELL_COORD_OFFSET) * CELL_COORD_STRIDE + (cy + CELL_COORD_OFFSET)
  }
  return `${cx},${cy}`
}

function recordShapeId(idToIndex, id, idx) {
  const existing = idToIndex.get(id)
  if (existing === undefined) {
    idToIndex.set(id, idx)
    return
  }
  if (Array.isArray(existing)) existing.push(idx)
  else idToIndex.set(id, [existing, idx])
}

function addIdxToCells(grid, minCx, maxCx, minCy, maxCy, idx) {
  if (minCx < grid.minCx) grid.minCx = minCx
  if (maxCx > grid.maxCx) grid.maxCx = maxCx
  if (minCy < grid.minCy) grid.minCy = minCy
  if (maxCy > grid.maxCy) grid.maxCy = maxCy
  for (let cy = minCy; cy <= maxCy; cy += 1) {
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      const key = cellKey(cx, cy)
      let bucket = grid.cells.get(key)
      if (!bucket) {
        bucket = []
        grid.cells.set(key, bucket)
      }
      bucket.push(idx)
    }
  }
}

/**
 * Return the spatial grid cell bounds `{ minCx, maxCx, minCy, maxCy }` covered
 * by `shape`, or `null` if invalid/oversized (stored in `grid.oversized`).
 */
export function shapeCellBounds(shape) {
  if (!shape) return null
  const x = Number(shape.x) || 0
  const y = Number(shape.y) || 0
  const w = Number(shape.w) || 0
  const h = Number(shape.h) || 0
  if (!Number.isFinite(x + y + w + h) || w < 0 || h < 0) return null
  const minCx = Math.floor(x / CELL_SIZE)
  const maxCx = Math.floor((x + w) / CELL_SIZE)
  const minCy = Math.floor(y / CELL_SIZE)
  const maxCy = Math.floor((y + h) / CELL_SIZE)
  const spanX = maxCx - minCx + 1
  const spanY = maxCy - minCy + 1
  if (spanX > MAX_CELLS_PER_SHAPE || spanY > MAX_CELLS_PER_SHAPE || spanX * spanY > MAX_CELLS_PER_SHAPE) {
    return null
  }
  return { minCx, maxCx, minCy, maxCy }
}

function insertShapeIntoGrid(grid, shape, idx) {
  if (!shape) {
    grid.oversized.push(idx)
    return
  }
  recordShapeId(grid.idToIndex, shape.id, idx)
  const bounds = shapeCellBounds(shape)
  if (!bounds) {
    grid.oversized.push(idx)
    return
  }
  addIdxToCells(grid, bounds.minCx, bounds.maxCx, bounds.minCy, bounds.maxCy, idx)
}

function sameShapeCellMembership(prev, next) {
  if (!prev || !next || prev.id !== next.id) return false
  const prevBounds = shapeCellBounds(prev)
  const nextBounds = shapeCellBounds(next)
  if (!prevBounds && !nextBounds) return true
  if (!prevBounds || !nextBounds) return false
  return (
    prevBounds.minCx === nextBounds.minCx
    && prevBounds.maxCx === nextBounds.maxCx
    && prevBounds.minCy === nextBounds.minCy
    && prevBounds.maxCy === nextBounds.maxCy
  )
}

/**
 * Reuse `prevShapes`'s cached spatial grid for `nextShapes` when every changed
 * shape at `changedIndices` kept the same id and spatial cell membership.
 */
export function transferSpatialGrid(prevShapes, nextShapes, changedIndices) {
  if (!prevShapes || !nextShapes || !changedIndices?.length) return false
  const prevGrid = spatialGridCache.get(prevShapes)
  if (!prevGrid || prevGrid.length !== nextShapes.length || prevShapes.length !== nextShapes.length) {
    return false
  }
  for (let i = 0; i < changedIndices.length; i += 1) {
    const idx = changedIndices[i]
    if (!sameShapeCellMembership(prevShapes[idx], nextShapes[idx])) return false
  }
  spatialGridCache.set(nextShapes, prevGrid)
  return true
}

function buildSpatialGrid(shapes) {
  const grid = {
    length: shapes.length,
    cells: new Map(),
    oversized: [],
    idToIndex: new Map(),
    minCx: Infinity,
    maxCx: -Infinity,
    minCy: Infinity,
    maxCy: -Infinity,
    seenStamp: new Uint32Array(shapes.length),
    stamp: 0,
  }
  for (let i = 0; i < shapes.length; i += 1) {
    insertShapeIntoGrid(grid, shapes[i], i)
  }
  return grid
}

function getSpatialGrid(shapes) {
  let grid = spatialGridCache.get(shapes)
  if (!grid || grid.length !== shapes.length) {
    grid = buildSpatialGrid(shapes)
    spatialGridCache.set(shapes, grid)
  }
  return grid
}

function linearFilterVisibleShapes(shapes, viewport, pad, keepIds) {
  const keep = keepIds instanceof Set ? keepIds : keepIds ? new Set(keepIds) : null
  const hasKeep = Boolean(keep && keep.size > 0)
  const out = []
  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i]
    if ((hasKeep && shape && keep.has(shape.id)) || shapeIntersectsViewport(shape, viewport, pad)) {
      out.push(shape)
    }
  }
  return out
}

function nextQueryStamp(grid) {
  grid.stamp += 1
  if (grid.stamp >= 0xffffffff) {
    grid.seenStamp.fill(0)
    grid.stamp = 1
  }
  return grid.stamp
}

function addMatchedIndex(idx, seenStamp, stamp, matched) {
  if (seenStamp[idx] === stamp) return
  seenStamp[idx] = stamp
  matched.push(idx)
}

function collectKeepMatches(grid, keepIds, stamp, matched) {
  if (!keepIds) return
  for (const id of keepIds) {
    const entry = grid.idToIndex.get(id)
    if (entry === undefined) continue
    if (typeof entry === 'number') {
      addMatchedIndex(entry, grid.seenStamp, stamp, matched)
    } else {
      for (let i = 0; i < entry.length; i += 1) {
        addMatchedIndex(entry[i], grid.seenStamp, stamp, matched)
      }
    }
  }
}

function collectBucketMatches(bucket, shapes, viewport, pad, seenStamp, stamp, matched) {
  for (let i = 0; i < bucket.length; i += 1) {
    const idx = bucket[i]
    if (seenStamp[idx] === stamp) continue
    seenStamp[idx] = stamp
    if (shapeIntersectsViewport(shapes[idx], viewport, pad)) {
      matched.push(idx)
    }
  }
}

function viewportCellRange(grid, shapesCount, viewport, pad) {
  const left = viewport.x - pad
  const top = viewport.y - pad
  const right = viewport.x + viewport.w + pad
  const bottom = viewport.y + viewport.h + pad
  if (!Number.isFinite(left + top + right + bottom) || right < left || bottom < top) return null
  if (grid.cells.size === 0) return { empty: true }
  const qMinCx = Math.floor(left / CELL_SIZE)
  const qMaxCx = Math.floor(right / CELL_SIZE)
  const qMinCy = Math.floor(top / CELL_SIZE)
  const qMaxCy = Math.floor(bottom / CELL_SIZE)
  if (qMinCx <= grid.minCx && qMaxCx >= grid.maxCx && qMinCy <= grid.minCy && qMaxCy >= grid.maxCy) {
    return null
  }
  const minCx = Math.max(qMinCx, grid.minCx)
  const maxCx = Math.min(qMaxCx, grid.maxCx)
  const minCy = Math.max(qMinCy, grid.minCy)
  const maxCy = Math.min(qMaxCy, grid.maxCy)
  if (minCx > maxCx || minCy > maxCy) return { empty: true }
  if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > shapesCount) return null
  return { empty: false, minCx, maxCx, minCy, maxCy }
}

function scanCellRange(grid, range, shapes, viewport, pad, stamp, matched) {
  const { minCx, maxCx, minCy, maxCy } = range
  for (let cy = minCy; cy <= maxCy; cy += 1) {
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      const bucket = grid.cells.get(cellKey(cx, cy))
      if (bucket) collectBucketMatches(bucket, shapes, viewport, pad, grid.seenStamp, stamp, matched)
    }
  }
}

function querySpatialGrid(grid, shapes, viewport, pad, keepIds) {
  const range = viewportCellRange(grid, shapes.length, viewport, pad)
  if (!range) return linearFilterVisibleShapes(shapes, viewport, pad, keepIds)
  const stamp = nextQueryStamp(grid)
  const matched = []
  collectKeepMatches(grid, keepIds, stamp, matched)
  collectBucketMatches(grid.oversized, shapes, viewport, pad, grid.seenStamp, stamp, matched)
  if (!range.empty) {
    scanCellRange(grid, range, shapes, viewport, pad, stamp, matched)
  }
  matched.sort((a, b) => a - b)
  const out = new Array(matched.length)
  for (let i = 0; i < matched.length; i += 1) out[i] = shapes[matched[i]]
  return out
}

export function filterVisibleShapes(shapes, viewport, { pad = VIEWPORT_CULL_PAD, keepIds } = {}) {
  if (!shapes || shapes.length === 0) return []
  if (!viewport) return shapes.slice()
  if (shapes.length < SPATIAL_THRESHOLD) {
    return linearFilterVisibleShapes(shapes, viewport, pad, keepIds)
  }
  return querySpatialGrid(getSpatialGrid(shapes), shapes, viewport, pad, keepIds)
}

/**
 * Cull an arrow by where it is drawn: its resolved ends (bound shapes win over
 * the stored placeholder geometry). The pad covers elbow and curve bulge.
 */
export function arrowIntersectsViewport(arrow, viewport, pad = VIEWPORT_CULL_PAD, shapesMap = null) {
  if (!arrow || !viewport) return true
  return shapeIntersectsViewport(arrowPageBounds(arrow, shapesMap), viewport, pad)
}
