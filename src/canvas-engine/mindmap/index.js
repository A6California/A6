/**
 * A6 Canvas Engine — Mind-Map public API.
 *
 * The single mutation surface (graph.js) plus layout. Human keyboard, drag, and
 * Em all go through these. D2 serialization (d2.js) lands in M2.
 */
export {
  MINDNODE_TYPE,
  NODE_W,
  NODE_H,
  AUTHOR_HUMAN,
  AUTHOR_EM,
  // mutations
  createMap,
  createNode,
  createNodes,
  updateNode,
  acceptNode,
  moveNode,
  adoptSubtree,
  convertShapeToNode,
  deleteSubtree,
  setCollapsed,
  toggleCollapsed,
  setPinned,
  pin,
  unpin,
  pinMovedMindNodes,
  lockMapLayout,
  unlockMapLayout,
  isMapLayoutLocked,
  getLayoutMode,
  setLayoutMode,
  getDirection,
  setDirection,
  // traversal / lens
  isMindNode,
  isMindmapSuggestion,
  mm,
  labelOf,
  getMapNodes,
  getMapIds,
  getRoots,
  getChildren,
  childrenOf,
  getSiblings,
  getAncestors,
  getDepth,
  isHidden,
  getSubtreeIds,
  isSelfOrDescendant,
} from './graph'

export {
  H_GAP,
  V_GAP,
  ROOT_GAP,
  RADIAL_RING,
  computeLayout,
  applyLayout,
  mapHasPinnedNode,
  isMapManuallyArranged,
  placeAddedNode,
  layoutAfterHumanAdd,
  layoutAfterStructuralChange,
  applyDirection,
  applyFlow,
  computeFlow,
  FLOW_ROW_GAP,
} from './layout'

export { getMapLinks, isConnected, canLink, createLink } from './links'

export {
  GROW_RIGHT,
  GROW_DOWN,
  GROW_UP,
  GROW_DIRECTIONS,
  GROW_LABEL,
  parseDirection,
  normalizeDirection,
  isVerticalDirection,
  navKeysForDirection,
  childSpawnPoint,
} from './direction'

export { handleMindmapKey, tryAcceptSuggestionFromOutside } from './keymap'

export { remapPastedMindNodes } from './paste'

export {
  DROP_TARGET_PAD,
  canPromoteToNode,
  findMindDropTarget,
  dropExcludeIds,
  performReparentDrop,
  performPromoteDrop,
} from './reparent'

export { buildMindmapContext } from './museContext'

export {
  exportD2,
  importD2,
  parseD2,
  walkMap,
  d2KeyTable,
  exportOutline,
} from './d2'
