/**
 * The window's create: the board core's shape builders (core/boardCreate.js)
 * with notes fitted by a real canvas, and the standalone create action.
 */
import { applyNoteContentFit } from '../../canvas-engine/utils/noteContentFit.js'
import {
  MINDNODE_GENERIC_CREATE_ERROR,
  buildShapeFromConfig as coreBuildShapeFromConfig,
  createRefusal,
  imageCreateRefusal,
  isRawMindnodeCreateType,
} from '../../canvas-engine/core/boardCreate.js'
import { getVisibleCanvasCenter } from '../museVisibleViewport.js'
import { commitOneStep } from './engineCommit.js'

export { MINDNODE_GENERIC_CREATE_ERROR, imageCreateRefusal, isRawMindnodeCreateType }

/** Build a shape object from a create config. */
export function buildShapeFromConfig(type, config) {
  return coreBuildShapeFromConfig(type, config, applyNoteContentFit)
}

/**
 * If coordinates are missing, snap to the human-visible viewport center
 * rather than canvas hidden beneath navigation or Em itself.
 */
function atVisibleCenter(editor, config) {
  if (config.x != null && config.y != null) return config
  const center = getVisibleCanvasCenter(editor)
  if (!center) return config
  return {
    ...config,
    x: config.x ?? Math.round(center.x - 150),
    y: config.y ?? Math.round(center.y - 100),
  }
}

/** create: one new item, its own undo step. The board engine makes it. */
export function createAction(editor, params) {
  const config = params.config || params
  const type = params.type || config.type || 'note'
  const effectiveConfig = atVisibleCenter(editor, config)
  // A line with too few points: the engine's create does not check this.
  const refusal = isRawMindnodeCreateType(type) ? null : createRefusal(editor, type, effectiveConfig)
  if (refusal) return { action: 'create', type, success: false, error: refusal }
  // copyOf belongs to change_board's duplicate; this action never read it.
  const { copyOf: _copyOf, ...plain } = effectiveConfig
  const { line } = commitOneStep(editor, { actionType: 'create', params: { type, config: plain } }, 'Em create shape')
  if (line.success === false) return { action: 'create', type, success: false, error: line.error }
  return { action: 'create', id: line.createdIds[0], type, success: true, undo: { available: true } }
}
