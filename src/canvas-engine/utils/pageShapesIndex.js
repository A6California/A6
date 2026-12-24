import { transferSpatialGrid } from './viewportCull'

function partitionPageShapes(allShapes) {
  const shapes = []
  const arrows = []
  const lines = []
  const allIdxById = new Map()
  const shapeIdxById = new Map()
  const arrowIdxById = new Map()
  const lineIdxById = new Map()
  let hasDuplicateIds = false
  for (let i = 0; i < allShapes.length; i += 1) {
    const sh = allShapes[i]
    if (allIdxById.has(sh.id)) hasDuplicateIds = true
    allIdxById.set(sh.id, i)
    if (sh.type === 'arrow') {
      arrowIdxById.set(sh.id, arrows.length)
      arrows.push(sh)
    } else {
      shapeIdxById.set(sh.id, shapes.length)
      shapes.push(sh)
      if (sh.type === 'line') {
        lineIdxById.set(sh.id, lines.length)
        lines.push(sh)
      }
    }
  }
  return {
    hasDuplicateIds,
    allShapes,
    shapes,
    arrows,
    lines,
    allIdxById,
    shapeIdxById,
    arrowIdxById,
    lineIdxById,
  }
}

function buildFullPageShapes(shapesMap, currentPageId) {
  const map = shapesMap || {}
  const allShapes = []
  let totalCount = 0
  for (const id in map) {
    if (!Object.hasOwn(map, id)) continue
    totalCount += 1
    const sh = map[id]
    if (sh && sh.pageId === currentPageId) allShapes.push(sh)
  }
  allShapes.sort((a, b) => a.zIndex - b.zIndex)
  return {
    shapesMap,
    currentPageId,
    totalCount,
    ...partitionPageShapes(allShapes),
  }
}

function shapeKeptBucketAndOrder(prevShape, nextShape) {
  return Boolean(
    prevShape
    && nextShape
    && prevShape.id === nextShape.id
    && prevShape.pageId === nextShape.pageId
    && prevShape.type === nextShape.type
    && prevShape.zIndex === nextShape.zIndex,
  )
}

function collectInPlaceChanges(prev, shapesMap) {
  const prevMap = prev.shapesMap
  const changedOnPage = []
  let count = 0
  for (const id in shapesMap) {
    if (!Object.hasOwn(shapesMap, id)) continue
    count += 1
    const nextShape = shapesMap[id]
    const prevShape = prevMap[id]
    if (nextShape === prevShape) {
      if (prevShape === undefined && !Object.hasOwn(prevMap, id)) return null
      continue
    }
    if (!Object.hasOwn(prevMap, id) || !shapeKeptBucketAndOrder(prevShape, nextShape)) return null
    if (nextShape.pageId === prev.currentPageId) changedOnPage.push(nextShape)
  }
  return count === prev.totalCount ? changedOnPage : null
}

function patchBucketItem(prevArr, curArr, idx, shape) {
  const target = curArr === prevArr ? prevArr.slice() : curArr
  target[idx] = shape
  return target
}

function patchPageShapes(prev, shapesMap, changedOnPage) {
  if (changedOnPage.length === 0) return { ...prev, shapesMap }
  const nextAllShapes = prev.allShapes.slice()
  let nextShapes = prev.shapes
  let nextArrows = prev.arrows
  let nextLines = prev.lines
  const changedShapeIndices = []
  for (let i = 0; i < changedOnPage.length; i += 1) {
    const sh = changedOnPage[i]
    const allIdx = prev.allIdxById.get(sh.id)
    if (allIdx === undefined) return null
    nextAllShapes[allIdx] = sh
    if (sh.type === 'arrow') {
      const arrowIdx = prev.arrowIdxById.get(sh.id)
      if (arrowIdx === undefined) return null
      nextArrows = patchBucketItem(prev.arrows, nextArrows, arrowIdx, sh)
    } else {
      const shapeIdx = prev.shapeIdxById.get(sh.id)
      if (shapeIdx === undefined) return null
      nextShapes = patchBucketItem(prev.shapes, nextShapes, shapeIdx, sh)
      changedShapeIndices.push(shapeIdx)
      if (sh.type === 'line') {
        const lineIdx = prev.lineIdxById.get(sh.id)
        if (lineIdx === undefined) return null
        nextLines = patchBucketItem(prev.lines, nextLines, lineIdx, sh)
      }
    }
  }
  if (nextShapes !== prev.shapes) {
    transferSpatialGrid(prev.shapes, nextShapes, changedShapeIndices)
  }
  return {
    ...prev,
    shapesMap,
    allShapes: nextAllShapes,
    shapes: nextShapes,
    arrows: nextArrows,
    lines: nextLines,
  }
}

/**
 * Derive z-sorted page shape arrays (`allShapes`, `shapes`, `arrows`, `lines`)
 * incrementally on move/resize/prop-edit frames without re-sorting or rebuilding
 * unchanged buckets, falling back to a full scan+sort on structural/zIndex edits.
 */
export function derivePageShapes(prev, shapesMap, currentPageId) {
  if (!shapesMap) return buildFullPageShapes(shapesMap, currentPageId)
  if (prev && prev.currentPageId === currentPageId) {
    if (prev.shapesMap === shapesMap) return prev
    if (!prev.hasDuplicateIds) {
      const changedOnPage = collectInPlaceChanges(prev, shapesMap)
      if (changedOnPage) {
        const patched = patchPageShapes(prev, shapesMap, changedOnPage)
        if (patched) return patched
      }
    }
  }
  return buildFullPageShapes(shapesMap, currentPageId)
}

function compareByIndexOrZ(allIdxById) {
  if (allIdxById) {
    return (a, b) => (allIdxById.get(a.id) ?? 0) - (allIdxById.get(b.id) ?? 0)
  }
  return (a, b) => a.zIndex - b.zIndex
}

/**
 * Derive z-sorted selected shapes for the current page in O(|selectedIds|).
 */
export function deriveSelectedShapes(shapesMap, selectedIds, currentPageId, allIdxById = null) {
  if (!shapesMap || !selectedIds) return []
  const result = []
  for (const id of selectedIds) {
    if (!Object.hasOwn(shapesMap, id)) continue
    const sh = shapesMap[id]
    if (sh && sh.pageId === currentPageId) result.push(sh)
  }
  if (result.length > 1) {
    result.sort(compareByIndexOrZ(allIdxById))
  }
  return result
}
