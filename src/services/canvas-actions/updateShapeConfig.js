/**
 * The window's update of one item, sent on its own: the board engine applies
 * it as its own undo step.
 */
import { commitOneStep } from './engineCommit.js'

/** update: one item changed, its own undo step. The board engine changes it. */
export function applyStandaloneUpdate(editor, params) {
  const shapeId = params.id || params.config?.id
  if (!shapeId) {
    console.warn('[EmCanvas] update missing shape id')
    return { action: 'update', success: false }
  }
  const { line, undoable } = commitOneStep(editor, { actionType: 'update', params }, 'Em update shape')
  if (line.success === false) return { action: 'update', id: shapeId, success: false, refused: true, error: line.error }
  // Words the board would not take: the change landed, but it is not all done.
  const ignored = line.ignored ? { ignored: line.ignored, looks: line.looks, confirmed: false, partial: true, error: line.error } : {}
  return { action: 'update', id: shapeId, success: true, ...ignored, undo: { available: undoable } }
}
