/**
 * The live board, as the mind-map rules take it (see mapBoard.js).
 *
 * Shapes are read from the store each time they are asked for, and the writes
 * are the store's own actions, so a gesture writes as it always has.
 */
import { useCanvasStore } from '../core/store'
import { measureNodeSize } from './measure'

/** @type {import('./mapBoard.js').MapBoard} */
export const liveMap = {
  get shapes() { return useCanvasStore.getState().shapes },
  get addShape() { return useCanvasStore.getState().addShape },
  get updateShape() { return useCanvasStore.getState().updateShape },
  get updateShapes() { return useCanvasStore.getState().updateShapes },
  get deleteShapes() { return useCanvasStore.getState().deleteShapes },
  measureNodeSize,
  get zoom() { return useCanvasStore.getState().camera?.z ?? 1 },
}
