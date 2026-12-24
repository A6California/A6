/**
 * Shared executor for Em v2 canvas actions (SSE action_request + durable job queue).
 * Expects the native canvas adapter shape: createShape, getShape, updateShape, deleteShapes, etc.
 */
import { captureShapeIds } from './canvas-actions/shapeHistory.js'
import {
  MINDNODE_GENERIC_CREATE_ERROR,
  buildShapeFromConfig,
  createAction,
  isRawMindnodeCreateType,
} from './canvas-actions/createShape.js'
import { applyStandaloneUpdate } from './canvas-actions/updateShapeConfig.js'
import { manipulateAction } from './canvas-actions/manipulateActions.js'
import { batchAction } from './canvas-actions/batchActions.js'
import { captureShapesAction, navigateAction } from './canvas-actions/navigateActions.js'

export {
  captureShapeIds,
  MINDNODE_GENERIC_CREATE_ERROR,
  isRawMindnodeCreateType,
  buildShapeFromConfig,
}

// ---------------------------------------------------------------------------
// Em's actions in the window, one small function each (Em trim, step 4). The
// actions Em sends are capture_shapes_as_png, batch, create, update,
// manipulate and navigate. Arrows and lines go through create, a mind map
// action is a step of a batch.
// ---------------------------------------------------------------------------

const EM_CANVAS_ACTIONS = Object.freeze({
  capture_shapes_as_png: captureShapesAction,
  batch: batchAction,
  create: createAction,
  update: applyStandaloneUpdate,
  manipulate: manipulateAction,
  navigate: navigateAction,
})

/**
 * @param {object} editor - Native canvas adapter
 * @param {string} actionType - create | update | manipulate | navigate | batch | capture_shapes_as_png
 * @param {object} params
 */
export async function executeEmCanvasAction(editor, actionType, params) {
  const run = typeof actionType === 'string' && Object.hasOwn(EM_CANVAS_ACTIONS, actionType) ? EM_CANVAS_ACTIONS[actionType] : null
  if (run) return run(editor, params)
  console.warn('[EmCanvas] Unknown action type:', actionType)
  return { action: actionType, success: false }
}
