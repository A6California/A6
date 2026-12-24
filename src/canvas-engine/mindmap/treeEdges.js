/**
 * A6 Canvas Engine — Mind-Map main-path lines in Flow, on the live board.
 *
 * The rules for these lines are in treeEdgesCore.js, which runs without a
 * window. This is the window's way in: the readers as they are, each function
 * that changes the lines on the live store (liveMap.js), and the person's
 * delete of a line as one undo step.
 */
import { useCanvasStore } from '../core/store'
import { withItemsInside } from '../core/boardEngine.js'
import { viewOf } from '../core/history'
import { isMindNode } from './graph'
import { withHistory } from './history'
import { applyLayout } from './layout'
import { liveMap } from './liveMap.js'
import * as rules from './treeEdgesCore.js'
import { isTreeArrow } from './treeEdgesCore.js'

export { isTreeArrow, treeArrowsByChild } from './treeEdgesCore.js'

export function syncTreeArrows(mapId) {
  return rules.syncTreeArrows(liveMap, mapId)
}

export function alignTreeArrowSides(mapId, rows) {
  return rules.alignTreeArrowSides(liveMap, mapId, rows)
}

export function unhookDeletedTreeArrows(ids) {
  return rules.unhookDeletedTreeArrows(liveMap, ids)
}

/** A main-path line that goes while its child stays on the board. */
function leavesChildBehind(shapes, line, going) {
  if (!isTreeArrow(line)) return false
  const childId = line.meta.mindEdge.childId
  return isMindNode(shapes[childId]) && !going.includes(childId)
}

/**
 * Delete shapes, and what is inside them, as one undo step. When any of them
 * is a Flow main-path line, or a frame takes such a line from a child that
 * stays, the child is unhooked first and the map re-tidies. Undo of a delete
 * that took a frame also puts the selection back, as deleteShapesCommand does.
 *
 * @returns {boolean} false when none of `ids` is a main-path line and no frame
 *   among them takes one from a child that stays: nothing was deleted, and the
 *   caller deletes the usual way
 */
export function deleteWithTreeArrows(ids) {
  const board = useCanvasStore.getState()
  const { shapes } = board
  const going = withItemsInside(board, ids)
  if (!ids.some(id => isTreeArrow(shapes[id])) && !going.some(id => leavesChildBehind(shapes, shapes[id], going))) return false
  const view = going.some(id => shapes[id]?.type === 'frame') ? viewOf(board) : null
  withHistory('Delete line', () => {
    const maps = unhookDeletedTreeArrows(going)
    useCanvasStore.getState().deleteWithContents(ids)
    for (const mapId of maps) applyLayout(mapId)
  }, { view })
  return true
}
