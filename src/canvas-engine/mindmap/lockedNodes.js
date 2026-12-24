/**
 * Locked mind-map nodes and Em, on the live board. The rules are in
 * lockedNodesCore.js, which runs without a window; this is the window's way in.
 */
import { liveMap } from './liveMap.js'
import * as rules from './lockedNodesCore.js'

export { idsToDelete } from './lockedNodesCore.js'

export const lockedOf = (ids) => rules.lockedOf(liveMap, ids)

export function deleteLeavingLocked(nodeId) {
  return rules.deleteLeavingLocked(liveMap, nodeId)
}

export function keepLockedInPlace(run) {
  return rules.keepLockedInPlace(liveMap, run)
}
