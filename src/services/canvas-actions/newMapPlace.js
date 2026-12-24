/**
 * Where a new mind map goes when nobody said: the middle of what the person
 * sees. The board engine has no view, so the window fills it in before the
 * engine runs (create_map in canvas-engine/core/boardSteps.js).
 */
import { placedInView } from '../../canvas-engine/mindmap/museActions.js'
import { getVisibleCanvasCenter } from '../museVisibleViewport.js'

/** The params of a create_map with its place filled in, where it had none. */
function placedForThePerson(editor, params) {
  if (params?.x != null && params?.y != null) return params
  const center = getVisibleCanvasCenter(editor)
  if (!center) return placedInView(params)
  return { ...params, x: params?.x ?? Math.round(center.x), y: params?.y ?? Math.round(center.y) }
}

const makesAMap = (step) => step?.actionType === 'mindmap' && step.params?.action === 'create_map'

/** The steps of a list, each new mind map in it with a place. */
export function withNewMapsInView(editor, operations) {
  return operations.map((step) => (makesAMap(step) ? { ...step, params: placedForThePerson(editor, step.params) } : step))
}
