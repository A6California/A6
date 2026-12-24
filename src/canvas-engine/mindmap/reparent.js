/**
 * A6 Canvas Engine — Mind-Map Drag-to-Reparent
 *
 * The human affordance for connecting nodes: drag a mind-node onto another
 * mind-node to make it a child (XMind/Whimsical ergonomics, tenet 6). Covers
 * adopting a floating/orphaned node into a tree (cross-map — its own mapId is
 * migrated), reparenting a subtree within a map, and promoting a plain note or
 * text shape into the tree by dropping it on a node.
 *
 * No arrow shapes are ever created — edges stay a render-only projection of
 * `meta.mindmap.parentId` (PLAN.md §6). All mutations go through graph.js, and
 * each drop is ONE undoable action via withHistory (position restore included,
 * so Cmd+Z puts the node back where the drag started).
 */
import { useCanvasStore } from '../core/store'
import {
  isMindNode,
  mm,
  isHidden,
  isSelfOrDescendant,
  getSubtreeIds,
  adoptSubtree,
  convertShapeToNode,
  setCollapsed,
  updateNode,
} from './graph'
import { applyLayout, isMapManuallyArranged } from './layout'
import { withHistory } from './history'

/** Page-units of slack around a target node's bbox for the drop hit test. */
export const DROP_TARGET_PAD = 6

/** Shape types that can be promoted into a mind-node by dropping on one. */
const PROMOTABLE_TYPES = new Set(['note', 'text'])

/** True when a non-mindnode shape can be promoted into the tree by a drop. */
export function canPromoteToNode(shape) {
  return !!shape && !shape.locked && PROMOTABLE_TYPES.has(shape.type) && !isMindNode(shape)
}

function pointInDropTarget(s, x, y) {
  return (
    x >= s.x - DROP_TARGET_PAD && x <= s.x + s.w + DROP_TARGET_PAD &&
    y >= s.y - DROP_TARGET_PAD && y <= s.y + s.h + DROP_TARGET_PAD
  )
}

/**
 * Find the mind-node under a page point that could become the dragged shape's
 * parent. Pure — operates on a plain shapes map.
 *
 * Excludes: the dragged shape's own subtree (cycle), its current parent (a
 * drop there would be structural noise), locked nodes, nodes hidden under a
 * collapsed ancestor, and nodes on other pages. Overlaps resolve topmost-wins
 * (zIndex, then insertion order), matching the visible stacking.
 *
 * @param {Record<string,object>} shapes
 * @param {{ pageId: string, x: number, y: number, excludeIds?: Set<string> }} q
 * @returns {object|null} the candidate parent shape, or null
 */
export function findMindDropTarget(shapes, { pageId, x, y, excludeIds = new Set() }) {
  let best = null
  let bestOrder = -1
  let order = -1
  for (const s of Object.values(shapes)) {
    order += 1
    if (!isMindNode(s) || s.locked || s.pageId !== pageId) continue
    if (excludeIds.has(s.id)) continue
    if (!pointInDropTarget(s, x, y)) continue
    if (isHidden(shapes, s.id)) continue
    if (!best || s.zIndex > best.zIndex || (s.zIndex === best.zIndex && order > bestOrder)) {
      best = s
      bestOrder = order
    }
  }
  return best
}

/**
 * Ids a dragged shape may not be dropped onto: itself + its subtree (for
 * mind-nodes, the cycle guard) and its current parent (no-op drop).
 * @returns {Set<string>}
 */
export function dropExcludeIds(shapes, shapeId) {
  const s = shapes[shapeId]
  if (!isMindNode(s)) return new Set([shapeId])
  const exclude = new Set(getSubtreeIds(shapes, shapeId))
  if (mm(s).parentId != null) exclude.add(mm(s).parentId)
  return exclude
}

/** Restore pre-drag positions so the history snapshot spans drag + structure. */
function restorePositions(store, origPositions = {}) {
  const updates = Object.entries(origPositions)
    .filter(([id]) => store.shapes[id])
    .map(([id, p]) => ({ id, x: p.x, y: p.y }))
  if (updates.length) store.updateShapes(updates)
}

function shiftSubtreeDescendants(nodeId, dx, dy) {
  if (dx === 0 && dy === 0) return
  const st = useCanvasStore.getState()
  const updates = []
  for (const id of getSubtreeIds(st.shapes, nodeId)) {
    if (id === nodeId) continue
    const s = st.shapes[id]
    if (s) updates.push({ id, x: s.x + dx, y: s.y + dy })
  }
  if (updates.length) st.updateShapes(updates)
}

/**
 * Commit a reparent drop: `nodeId` becomes a child of `targetId`, subtree in
 * tow, both maps re-laid-out, one undo step. The dragged node is unpinned so
 * layout tucks it under its new parent, and a collapsed target is expanded so
 * the adopted node stays visible.
 *
 * @param {{ nodeId: string, targetId: string, origPositions?: Record<string,{x:number,y:number}> }} args
 * @returns {boolean} whether the drop was committed
 */
export function performReparentDrop({ nodeId, targetId, origPositions }) {
  const store = useCanvasStore.getState()
  const node = store.shapes[nodeId]
  const target = store.shapes[targetId]
  if (!isMindNode(node) || !isMindNode(target) || target.locked) return false
  if (isSelfOrDescendant(store.shapes, nodeId, targetId)) return false
  if (mm(node).parentId === targetId) return false

  const sourceMapId = mm(node).mapId
  const targetMapId = mm(target).mapId
  restorePositions(store, origPositions)

  withHistory('Reparent node', () => {
    adoptSubtree(nodeId, targetId)
    if (mm(useCanvasStore.getState().shapes[nodeId])?.pinned) {
      updateNode(nodeId, { pinned: false })
    }
    if (mm(target).collapsed) setCollapsed(targetId, false)
    const beforeState = useCanvasStore.getState()
    const targetManual = isMapManuallyArranged(beforeState.shapes, targetMapId)
    const beforePos = beforeState.shapes[nodeId]
    applyLayout(targetMapId, { placeIds: [nodeId] })
    if (targetManual && beforePos) {
      const afterPos = useCanvasStore.getState().shapes[nodeId]
      if (afterPos) shiftSubtreeDescendants(nodeId, afterPos.x - beforePos.x, afterPos.y - beforePos.y)
    }
    if (sourceMapId !== targetMapId) applyLayout(sourceMapId)
  })
  return true
}

/**
 * Commit a promote drop: a plain note/text shape becomes a mind-node child of
 * `targetId` (same id, content preserved), one undo step.
 *
 * @param {{ shapeId: string, targetId: string, origPositions?: Record<string,{x:number,y:number}> }} args
 * @returns {boolean} whether the drop was committed
 */
export function performPromoteDrop({ shapeId, targetId, origPositions }) {
  const store = useCanvasStore.getState()
  const shape = store.shapes[shapeId]
  const target = store.shapes[targetId]
  if (!canPromoteToNode(shape) || !isMindNode(target) || target.locked) return false

  const targetMapId = mm(target).mapId
  restorePositions(store, origPositions)

  withHistory('Promote to mind-map node', () => {
    convertShapeToNode(shapeId, targetId)
    if (mm(target).collapsed) setCollapsed(targetId, false)
    applyLayout(targetMapId, { placeIds: [shapeId] })
  })
  return true
}
