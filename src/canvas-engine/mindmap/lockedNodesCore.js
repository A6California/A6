/**
 * Locked mind-map nodes and Em: she leaves them alone, as she does every
 * locked item (core/boardLocks.js), and each action names the ones it left. A
 * node in a locked group counts as locked.
 *
 * - A locked node keeps its place and size when an action lays the map out again.
 * - Deleting a branch leaves a locked node in it on the board, with what hangs
 *   under it, as a starting point of its own in the same map.
 * - An action that would take a locked line, link or other locked item off the
 *   board is not done at all, and names it. A Flow's lines go when the map is
 *   turned into a tree or a branch is collapsed; a locked one stops that.
 *
 * These are the rules, which run without a window: the board is the first
 * argument, `at` (see mapBoard.js). The window reaches them by way of
 * lockedNodes.js.
 */
import { heldByLock, lockedError } from '../core/boardLocks.js'
import { arrowsBoundTo, deleteSubtree, getAncestors, getSubtreeIds, isMindNode, mm, moveNode } from './graphCore.js'
import { syncTreeArrows } from './treeEdgesCore.js'

/** The locked ones of these ids, once each. */
export const lockedOf = (at, ids) => [...new Set(ids)].filter((id) => heldByLock(at.shapes, id))

/**
 * What deleting this branch takes, and the locked nodes in it that stay (each
 * keeps what hangs under it). A line or link goes with the node it hangs on,
 * so a locked one stops the whole delete: then `ids` is empty, `locked` names
 * those lines and `stopped` is true. The approval count reads `ids` too
 * (src/runtime/bulk-approval.js), so a delete that is not done asks nobody.
 */
export function idsToDelete(all, nodeId) {
  const branch = getSubtreeIds(all, nodeId)
  const locked = branch.filter((id) => heldByLock(all, id))
  const kept = new Set(locked.flatMap((id) => getSubtreeIds(all, id)))
  const ids = branch.filter((id) => !kept.has(id))
  const lines = arrowsBoundTo(all, new Set(ids)).filter((id) => heldByLock(all, id))
  return lines.length ? { ids: [], locked: lines, stopped: true } : { ids, locked }
}

/** Delete a branch without its locked nodes. The node itself is not locked. */
export function deleteLeavingLocked(at, nodeId) {
  const all = at.shapes
  const { locked } = idsToDelete(all, nodeId)
  // A locked node under another locked one stays where it hangs.
  for (const id of locked) {
    if (!getAncestors(all, id).some((above) => locked.includes(above.id))) moveNode(at, id, null)
  }
  return { deleted: deleteSubtree(at, nodeId), locked }
}

/** Where a locked node goes back to, or null when it did not move. */
function placeBefore({ x, y, w, h }, after) {
  const place = { x, y, w, h }
  return Object.keys(place).some((key) => after[key] !== place[key]) ? { id: after.id, ...place } : null
}

/**
 * Fail an action that took a locked item off the board. The error carries
 * `locked`, the items by id; the caller drops what the action wrote.
 */
function refuseLockedGone(before, after) {
  const gone = Object.keys(before).filter((id) => !after[id] && heldByLock(before, id))
  if (gone.length) throw Object.assign(new Error(lockedError(gone)), { locked: gone })
}

/**
 * Run an action, then put back every locked node that its layout moved. The
 * result's `locked` names them too. Throws when the action took a locked item
 * off the board.
 */
export function keepLockedInPlace(at, run) {
  const before = at.shapes
  const result = run()
  refuseLockedGone(before, at.shapes)
  const back = Object.values(at.shapes)
    .filter((node) => isMindNode(node) && heldByLock(before, node.id))
    .map((node) => placeBefore(before[node.id], node))
    .filter(Boolean)
  if (!back.length) return result
  at.updateShapes(back)
  for (const mapId of new Set(back.map(({ id }) => mm(at.shapes[id]).mapId))) syncTreeArrows(at, mapId)
  return { ...result, locked: [...new Set([...(result?.locked || []), ...back.map(({ id }) => id)])] }
}
