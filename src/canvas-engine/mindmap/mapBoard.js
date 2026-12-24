/**
 * The board a mind-map rule reads and changes, passed as its first argument.
 *
 * The rules (graphCore.js, layoutCore.js, linksCore.js, treeEdgesCore.js,
 * lockedNodesCore.js, mapActions.js) work through this small holder, so the
 * same rule can change the live board of the window (liveMap.js) or a plain
 * board with no window (`mapOnBoard` below). `shapes` is always the map as it is
 * now, after every write so far.
 *
 * @typedef {object} MapBoard
 * @property {Record<string, object>} shapes  the board's shapes now, by id; replaced on a write, never changed in place
 * @property {(shapeData: object) => string} addShape  puts a new shape on the board and returns its id
 * @property {(id: string, patch: object) => void} updateShape
 * @property {(patches: Array<{ id: string }>) => void} updateShapes
 * @property {(ids: string[]) => void} deleteShapes
 * @property {(label: string, options?: { decision?: boolean }) => { w: number, h: number }} measureNodeSize  the box a label needs
 * @property {number} zoom  how far the view is zoomed in, 1 with no window (passed on when a new link's ends are worked out; it changes nothing there today)
 */
import { applyShapeDeletes, applyShapePatches, applyShapeRestores, newShapeOn } from '../core/boardRules.js'
import { estimatedNodeMeasure } from './measureCore.js'

/**
 * A MapBoard over a plain board, `{ shapes, currentPageId, selectedIds,
 * activeGroupId }`. The board given is not changed: `at.board` is the board
 * after every write so far. Each write is the board rule the store's action uses.
 * @returns {MapBoard & { board: object }}
 */
export function mapOnBoard(board, measureNodeSize = estimatedNodeMeasure.measureNodeSize) {
  const change = (next) => {
    if (next !== at.board) at.board = { ...at.board, ...next }
  }
  const at = {
    board,
    get shapes() { return at.board.shapes },
    addShape(shapeData) {
      const shape = newShapeOn(at.board, shapeData)
      change(applyShapeRestores(at.board, [shape]))
      return shape.id
    },
    updateShape: (id, patch) => change(applyShapePatches(at.board, [{ ...patch, id }])),
    updateShapes: (patches) => change(applyShapePatches(at.board, patches)),
    deleteShapes: (ids) => change(applyShapeDeletes(at.board, ids)),
    measureNodeSize,
    zoom: 1,
  }
  return at
}
