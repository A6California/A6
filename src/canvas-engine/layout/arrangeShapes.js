/**
 * A6 Canvas Engine — deterministic shape arrangement.
 *
 * Align, distribute and lay out shapes using their rendered page bounds. No
 * LLM math involved: given a set of ids these produce exact positions.
 *
 * These functions were extracted from `src/utils/canvasActions.js`, which
 * imports the tldraw package at module scope. They call nothing but the editor
 * interface — `getShapePageBounds`, `getShape`, `updateShapes` — which both the
 * tldraw editor and the native adapter (`adapters/canvasActionsAdapter.js`)
 * implement, so keeping them here means the native engine no longer drags
 * tldraw into the bundle through its context menu and adapter.
 *
 * `canvasActions.js` re-exports them so existing callers are unaffected.
 *
 * @module canvas-engine/layout/arrangeShapes
 */

import { buildChildIndex, getContainerDescendants } from '../core/groups.js'
import { arrowPageBounds, withResolvedArrowBox } from '../utils/connectorGeometry.js'

function toPageBox(bounds) {
  if (!bounds) return null
  const w = bounds.w ?? bounds.width
  const h = bounds.h ?? bounds.height
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return null
  }
  return {
    x: bounds.x,
    y: bounds.y,
    w,
    h,
    width: w,
    height: h,
    minX: bounds.minX ?? bounds.x,
    minY: bounds.minY ?? bounds.y,
    maxX: bounds.maxX ?? bounds.x + w,
    maxY: bounds.maxY ?? bounds.y + h,
  }
}

function isLockedShape(shape) {
  return Boolean(shape?.isLocked || shape?.locked)
}

function bindingTargetId(binding) {
  if (!binding) return null
  if (typeof binding === 'string') return binding
  return binding.shapeId || binding.boundShapeId || null
}

function arrowBindingIds(shape) {
  if (shape?.type !== 'arrow') return []
  const props = shape.props || {}
  const startId = bindingTargetId(props.startBinding || props.start)
  const endId = bindingTargetId(props.endBinding || props.end)
  return [startId, endId].filter(Boolean)
}

function hasLiveBinding(shape, shapesMap) {
  return arrowBindingIds(shape).some((id) => Boolean(shapesMap[id]))
}

function indexDescendantsViaEditor(editor, rootId, map, seen) {
  if (seen.has(rootId) || typeof editor.getSortedChildIdsForParent !== 'function') return
  seen.add(rootId)
  const childIds = editor.getSortedChildIdsForParent(rootId) || []
  for (const childId of childIds) {
    if (!map[childId]) {
      const child = editor.getShape?.(childId)
      if (child) map[childId] = child
    }
    if (map[childId]) indexDescendantsViaEditor(editor, childId, map, seen)
  }
}

function collectPageShapesMap(editor, shapeIds) {
  const map = {}
  const pageShapes = typeof editor.getCurrentPageShapes === 'function' ? editor.getCurrentPageShapes() : null
  if (Array.isArray(pageShapes)) {
    for (const s of pageShapes) {
      if (s?.id) map[s.id] = s
    }
  }
  for (const id of shapeIds) {
    if (!map[id]) {
      const s = editor.getShape?.(id)
      if (s) map[id] = s
    }
  }
  if (!Array.isArray(pageShapes)) {
    const seen = new Set()
    for (const id of Object.keys(map)) {
      indexDescendantsViaEditor(editor, id, map, seen)
    }
  }
  return map
}

function hasSelectedAncestor(shape, selectedSet, shapesMap) {
  const seen = new Set([shape.id])
  let parentId = shape.parentId ?? null
  while (parentId != null && !seen.has(parentId)) {
    if (selectedSet.has(parentId)) return true
    seen.add(parentId)
    parentId = shapesMap[parentId]?.parentId ?? null
  }
  return false
}

function resolveShapeBox(editor, shape, shapesMap) {
  if (shape.type === 'arrow') {
    const resolved = toPageBox(arrowPageBounds(shape, shapesMap))
    if (resolved) return resolved
  }
  return toPageBox(editor.getShapePageBounds(shape.id))
}

function resolveArrangeItems(editor, shapeIds) {
  const shapesMap = collectPageShapesMap(editor, shapeIds)
  const uniqueIds = [...new Set(shapeIds)]
  const eligible = []
  for (const id of uniqueIds) {
    const shape = shapesMap[id] || editor.getShape?.(id)
    if (!shape || isLockedShape(shape)) continue
    if (hasLiveBinding(shape, shapesMap)) continue
    eligible.push(shape)
  }
  const selectedSet = new Set(eligible.map((s) => s.id))
  const items = []
  for (const shape of eligible) {
    if (hasSelectedAncestor(shape, selectedSet, shapesMap)) continue
    const bounds = resolveShapeBox(editor, shape, shapesMap)
    if (bounds) items.push({ id: shape.id, bounds, shape, w: bounds.w, h: bounds.h })
  }
  return { items, shapesMap, selectedSet }
}

function pointInFrameBox(px, py, frame) {
  return px >= frame.x && px <= frame.x + frame.w && py >= frame.y && py <= frame.y + frame.h
}

function findFrameAtPoint(px, py, shapesMap, excludeIds) {
  const frames = Object.values(shapesMap)
    .filter((s) => s?.type === 'frame' && !excludeIds.has(s.id) && pointInFrameBox(px, py, s))
    .sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0))
  return frames[0]?.id ?? null
}

function arrowBoxUpdate(arrow, nextShapes) {
  const resolved = withResolvedArrowBox(arrow, nextShapes)
  return {
    id: arrow.id,
    type: arrow.type,
    x: resolved.x,
    y: resolved.y,
    w: resolved.w,
    h: resolved.h,
    props: {
      startX: resolved.props.startX,
      startY: resolved.props.startY,
      endX: resolved.props.endX,
      endY: resolved.props.endY,
    },
  }
}

function shiftMovedCoords(shape, bounds, targetX, targetY) {
  const dx = targetX - bounds.x
  const dy = targetY - bounds.y
  const baseX = Number.isFinite(shape.x) ? shape.x : bounds.x
  const baseY = Number.isFinite(shape.y) ? shape.y : bounds.y
  return { dx, dy, nx: baseX + dx, ny: baseY + dy }
}

function reparentIfLeftStaticFrame(shape, nextShapes, movedIds, nextX, nextY, bounds) {
  const parentId = shape.parentId ?? null
  if (!parentId || movedIds.has(parentId)) return undefined
  const parent = nextShapes[parentId]
  if (parent?.type !== 'frame') return undefined
  const cx = nextX + bounds.width / 2
  const cy = nextY + bounds.height / 2
  if (pointInFrameBox(cx, cy, parent)) return undefined
  return findFrameAtPoint(cx, cy, nextShapes, new Set([shape.id]))
}

function carrySelectedFrameDescendants(frame, dx, dy, shapesMap, childIndex, selectedSet, nextShapes, movedIds, updatesById) {
  if (frame.type !== 'frame' || (!dx && !dy)) return
  for (const desc of getContainerDescendants(shapesMap, frame.id, childIndex)) {
    if (!selectedSet.has(desc.id) || movedIds.has(desc.id) || isLockedShape(desc)) continue
    movedIds.add(desc.id)
    const nx = (Number.isFinite(desc.x) ? desc.x : 0) + dx
    const ny = (Number.isFinite(desc.y) ? desc.y : 0) + dy
    nextShapes[desc.id] = { ...desc, x: nx, y: ny }
    if (desc.type === 'arrow' && hasLiveBinding(desc, nextShapes)) continue
    updatesById.set(desc.id, { id: desc.id, type: desc.type, x: nx, y: ny })
  }
}

function trackGroupDescendants(group, dx, dy, shapesMap, childIndex, nextShapes, movedIds) {
  if (group.type !== 'group' || (!dx && !dy)) return
  for (const desc of getContainerDescendants(shapesMap, group.id, childIndex)) {
    if (movedIds.has(desc.id)) continue
    movedIds.add(desc.id)
    const nx = (Number.isFinite(desc.x) ? desc.x : 0) + dx
    const ny = (Number.isFinite(desc.y) ? desc.y : 0) + dy
    nextShapes[desc.id] = { ...desc, x: nx, y: ny }
  }
}

function refreshBoundArrows(nextShapes, movedIds, updatesById) {
  for (const shape of Object.values(nextShapes)) {
    if (shape?.type !== 'arrow') continue
    const bound = arrowBindingIds(shape)
    if (!bound.some((id) => movedIds.has(id))) continue
    updatesById.set(shape.id, arrowBoxUpdate(shape, nextShapes))
  }
}

function commitArrangedMoves(editor, moves, shapesMap, selectedSet) {
  const nextShapes = { ...shapesMap }
  const childIndex = buildChildIndex(shapesMap)
  const movedIds = new Set()
  const updatesById = new Map()
  const deltas = []

  for (const { id, bounds, shape, x: targetX, y: targetY } of moves) {
    const { dx, dy, nx, ny } = shiftMovedCoords(shape, bounds, targetX, targetY)
    movedIds.add(id)
    nextShapes[id] = { ...shape, x: nx, y: ny }
    deltas.push({ shape, dx, dy, nx, ny, bounds })
  }

  for (const { shape, dx, dy, nx, ny, bounds } of deltas) {
    if (shape.type === 'arrow') {
      const shiftedArrow = { ...shape, x: nx, y: ny }
      nextShapes[shape.id] = shiftedArrow
      updatesById.set(shape.id, arrowBoxUpdate(shiftedArrow, nextShapes))
      continue
    }
    const update = { id: shape.id, type: shape.type, x: nx, y: ny }
    const nextParent = reparentIfLeftStaticFrame(shape, nextShapes, movedIds, nx, ny, bounds)
    if (nextParent !== undefined) {
      update.parentId = nextParent
      nextShapes[shape.id] = { ...nextShapes[shape.id], parentId: nextParent }
    }
    updatesById.set(shape.id, update)
    carrySelectedFrameDescendants(shape, dx, dy, shapesMap, childIndex, selectedSet, nextShapes, movedIds, updatesById)
    trackGroupDescendants(shape, dx, dy, shapesMap, childIndex, nextShapes, movedIds)
  }

  refreshBoundArrows(nextShapes, movedIds, updatesById)
  editor.updateShapes([...updatesById.values()])
}

function computeAlignMetrics(items) {
  const minX = Math.min(...items.map((b) => b.bounds.x))
  const maxX = Math.max(...items.map((b) => b.bounds.maxX))
  const minY = Math.min(...items.map((b) => b.bounds.y))
  const maxY = Math.max(...items.map((b) => b.bounds.maxY))
  return { minX, maxX, minY, maxY, midX: (minX + maxX) / 2, midY: (minY + maxY) / 2 }
}

const ALIGN_COMPUTERS = {
  left: (b, m) => ({ x: m.minX, y: b.y }),
  right: (b, m) => ({ x: m.maxX - b.width, y: b.y }),
  center: (b, m) => ({ x: m.midX - b.width / 2, y: b.y }),
  top: (b, m) => ({ x: b.x, y: m.minY }),
  bottom: (b, m) => ({ x: b.x, y: m.maxY - b.height }),
  middle: (b, m) => ({ x: b.x, y: m.midY - b.height / 2 }),
}

export function alignShapes(editor, shapeIds, alignment) {
  if (!editor || !Array.isArray(shapeIds) || shapeIds.length < 2) {
    return { success: false, error: 'Need at least two shapes to align' }
  }
  const compute = ALIGN_COMPUTERS[alignment]
  if (!compute) return { success: false, error: 'Invalid alignment' }

  const { items, shapesMap, selectedSet } = resolveArrangeItems(editor, shapeIds)
  if (items.length < 2) {
    return { success: false, error: 'No valid shapes to align' }
  }

  const metrics = computeAlignMetrics(items)
  const moves = items.map((item) => ({ ...item, ...compute(item.bounds, metrics) }))
  commitArrangedMoves(editor, moves, shapesMap, selectedSet)
  return { success: true, aligned: moves.length }
}

function distributeAlongAxis(items, axis, spacing) {
  const isX = axis === 'horizontal'
  const posKey = isX ? 'x' : 'y'
  const sizeKey = isX ? 'width' : 'height'
  const maxKey = isX ? 'maxX' : 'maxY'
  const sorted = [...items].sort((a, b) => a.bounds[posKey] - b.bounds[posKey])
  const start = sorted[0].bounds[posKey]
  const end = sorted[sorted.length - 1].bounds[maxKey]
  const totalSize = sorted.reduce((sum, it) => sum + it.bounds[sizeKey], 0)
  const gapSize = typeof spacing === 'number' ? spacing : (end - start - totalSize) / (sorted.length - 1)
  let cursor = start
  return sorted.map((it) => {
    const move = isX
      ? { ...it, x: cursor, y: it.bounds.y }
      : { ...it, x: it.bounds.x, y: cursor }
    cursor += it.bounds[sizeKey] + gapSize
    return move
  })
}

export function distributeShapes(editor, shapeIds, axis = 'horizontal', spacing) {
  if (!editor || !Array.isArray(shapeIds) || shapeIds.length < 3) {
    return { success: false, error: 'Need at least three shapes to distribute' }
  }
  if (axis !== 'horizontal' && axis !== 'vertical') {
    return { success: false, error: 'Invalid axis' }
  }

  const { items, shapesMap, selectedSet } = resolveArrangeItems(editor, shapeIds)
  if (items.length < 3) {
    return { success: false, error: 'No valid shapes to distribute' }
  }

  const moves = distributeAlongAxis(items, axis, spacing)
  commitArrangedMoves(editor, moves, shapesMap, selectedSet)
  return { success: true, distributed: moves.length }
}

function rowMoves(items, originX, originY, gap) {
  let cursorX = originX
  return items.map((item) => {
    const move = { ...item, x: cursorX, y: originY }
    cursorX += item.w + gap
    return move
  })
}

function columnMoves(items, originX, originY, gap) {
  let cursorY = originY
  return items.map((item) => {
    const move = { ...item, x: originX, y: cursorY }
    cursorY += item.h + gap
    return move
  })
}

function gridMoves(items, originX, originY, columns, gap) {
  const cols = Math.max(1, Math.min(columns, items.length))
  const rows = []
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols))

  const colWidths = new Array(cols).fill(0)
  for (const row of rows) {
    row.forEach((item, colIdx) => {
      colWidths[colIdx] = Math.max(colWidths[colIdx], item.w)
    })
  }
  const colX = [originX]
  for (let c = 1; c < cols; c++) colX.push(colX[c - 1] + colWidths[c - 1] + gap)

  const moves = []
  let cursorY = originY
  for (const row of rows) {
    const rowHeight = Math.max(...row.map((item) => item.h))
    row.forEach((item, colIdx) => {
      const xOffset = (colWidths[colIdx] - item.w) / 2
      moves.push({ ...item, x: colX[colIdx] + xOffset, y: cursorY })
    })
    cursorY += rowHeight + gap
  }
  return moves
}

/**
 * Layout shapes in a grid, row, or column using actual rendered bounds.
 * Deterministic pixel-perfect positioning — no LLM math required.
 *
 * @param {object} editor - Canvas editor (tldraw editor or native adapter)
 * @param {string[]} shapeIds - Shape IDs in desired reading order (left→right, top→bottom)
 * @param {object} options
 * @param {'grid'|'row'|'column'} options.layout - Layout type
 * @param {number} options.columns - Number of columns (grid only, default 3)
 * @param {number} options.gap - Gap between shapes in px (default 40)
 */
export function layoutShapes(editor, shapeIds, options = {}) {
  if (!editor || !Array.isArray(shapeIds) || shapeIds.length === 0) {
    return { success: false, error: 'Need at least one shape to layout' }
  }

  const { layout = 'grid', columns = 3, gap = 40 } = options
  const { items, shapesMap, selectedSet } = resolveArrangeItems(editor, shapeIds)
  if (items.length === 0) {
    return { success: false, error: 'No valid shapes found' }
  }

  const { x: originX, y: originY } = items[0].bounds
  const moves = layout === 'row'
    ? rowMoves(items, originX, originY, gap)
    : layout === 'column'
      ? columnMoves(items, originX, originY, gap)
      : gridMoves(items, originX, originY, columns, gap)

  commitArrangedMoves(editor, moves, shapesMap, selectedSet)
  return { success: true, laid_out: moves.length, layout }
}
