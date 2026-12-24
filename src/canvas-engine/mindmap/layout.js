/**
 * A6 Canvas Engine — Mind-Map Layout, on the live board.
 *
 * The layout rules are in layoutCore.js, which runs without a window. This is
 * the window's way in: the readers as they are, and each function that moves
 * nodes on the live store (liveMap.js).
 */
import * as rules from './layoutCore.js'
import { liveMap } from './liveMap.js'

export {
  H_GAP,
  V_GAP,
  ROOT_GAP,
  RADIAL_RING,
  FLOW_ROW_GAP,
  FLOW_MAX_ROW_STEPS,
  computeLayout,
  mapGapOpts,
  computeFlow,
  flowRowsOf,
  mapHasPinnedNode,
  isMapManuallyArranged,
} from './layoutCore.js'

// ── Layout on the live store (what each does: layoutCore.js) ─────────────────

export function applyLayout(mapId, opts) {
  return rules.applyLayout(liveMap, mapId, opts)
}

export function placeAddedNode(nodeId) {
  return rules.placeAddedNode(liveMap, nodeId)
}

export function layoutAfterStructuralChange(mapId, newNodeIds) {
  return rules.layoutAfterStructuralChange(liveMap, mapId, newNodeIds)
}

export function layoutAfterHumanAdd(mapId, newNodeId) {
  return rules.layoutAfterHumanAdd(liveMap, mapId, newNodeId)
}

export function applyDirection(mapId, direction) {
  return rules.applyDirection(liveMap, mapId, direction)
}

export function applySpacing(mapId, gap) {
  return rules.applySpacing(liveMap, mapId, gap)
}

export function applyFlow(mapId) {
  return rules.applyFlow(liveMap, mapId)
}
