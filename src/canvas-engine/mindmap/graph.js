/**
 * A6 Canvas Engine — Mind-Map Graph, on the live board.
 *
 * The mind-map rules are in graphCore.js, which runs without a window. This is
 * the window's way in: the readers as they are, and each mutation function on
 * the live store (liveMap.js), with labels measured by a real canvas.
 */
import * as rules from './graphCore.js'
import { liveMap } from './liveMap.js'
import { measureNodeSize } from './measure'

export {
  MINDNODE_TYPE,
  NODE_W,
  NODE_H,
  NODE_MAX_W,
  AUTHOR_HUMAN,
  AUTHOR_EM,
  isMindNode,
  mm,
  isMindmapSuggestion,
  isQuestion,
  isDecisionNode,
  labelOf,
  getMapNodes,
  getMapIds,
  getRoots,
  childrenOf,
  childCountOf,
  directionOf,
  getChildren,
  getSiblings,
  getAncestors,
  getDepth,
  isHidden,
  getSubtreeIds,
  isSelfOrDescendant,
  isMapLayoutLocked,
  getLayoutMode,
  getDirection,
  MAP_GAP_MIN,
  MAP_GAP_MAX,
  clampMapGap,
  getMapGap,
} from './graphCore.js'

/** The box a node needs for a label, in its map's layout (a Flow decision is a diamond). */
export function nodeSizeFor(shapes, node, label) {
  return rules.nodeSizeFor({ shapes, measureNodeSize }, node, label)
}

// ── Mutation API on the live store (what each does: graphCore.js) ────────────

export function createMap(options) {
  return rules.createMap(liveMap, options)
}

export function createNode(options) {
  return rules.createNode(liveMap, options)
}

export function createNodes(parentId, labels, options) {
  return rules.createNodes(liveMap, parentId, labels, options)
}

export function updateNode(nodeId, patch) {
  return rules.updateNode(liveMap, nodeId, patch)
}

export function acceptNode(nodeId) {
  return rules.acceptNode(liveMap, nodeId)
}

export function moveNode(nodeId, newParentId, index) {
  return rules.moveNode(liveMap, nodeId, newParentId, index)
}

export function adoptSubtree(nodeId, newParentId, index) {
  return rules.adoptSubtree(liveMap, nodeId, newParentId, index)
}

export function convertShapeToNode(shapeId, parentId, index) {
  return rules.convertShapeToNode(liveMap, shapeId, parentId, index)
}

export function deleteSubtree(nodeId) {
  return rules.deleteSubtree(liveMap, nodeId)
}

export function setCollapsed(nodeId, collapsed) {
  return rules.setCollapsed(liveMap, nodeId, collapsed)
}

export function toggleCollapsed(nodeId) {
  return rules.toggleCollapsed(liveMap, nodeId)
}

export function setPinned(nodeId, pinned) {
  return rules.setPinned(liveMap, nodeId, pinned)
}

export function pin(nodeId) {
  return rules.pin(liveMap, nodeId)
}

export function unpin(nodeId) {
  return rules.unpin(liveMap, nodeId)
}

export function pinMovedMindNodes(ids) {
  return rules.pinMovedMindNodes(liveMap, ids)
}

export function lockMapLayout(mapId) {
  return rules.lockMapLayout(liveMap, mapId)
}

export function unlockMapLayout(mapId) {
  return rules.unlockMapLayout(liveMap, mapId)
}

export function setLayoutMode(mapId, mode) {
  return rules.setLayoutMode(liveMap, mapId, mode)
}

export function setDirection(mapId, direction) {
  return rules.setDirection(liveMap, mapId, direction)
}

export function setMapGap(mapId, gap) {
  return rules.setMapGap(liveMap, mapId, gap)
}
