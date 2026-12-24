/**
 * A6 Canvas Engine — Em Mind-Map Actions, on the live board.
 *
 * Em's own mind map actions do not come this way: her tool sends a `mindmap`
 * step to the board engine (core/boardEngine.js). `placedInView` is used on that
 * path. `executeEmMindmapAction` runs an action (mapActions.js) straight on the
 * live store (liveMap.js) as one undo step; only tests call it, in the browser
 * and beside it.
 */
import { useCanvasStore } from '../core/store'
import { withHistory } from './history'
import { liveMap } from './liveMap.js'
import { runMindmapAction } from './mapActions.js'

/**
 * A new map with neither x nor y goes to the current viewport center — a map
 * created at the origin can land entirely off-screen (UXR round-1 F1).
 */
export function placedInView(params) {
  if (typeof window === 'undefined' || params?.x != null || params?.y != null) return params
  if (!String(params?.label || '').trim()) return params // refused for its label, whatever the view
  const { x, y } = useCanvasStore.getState().getViewportCenter()
  return { ...params, x, y }
}

/**
 * Dispatch an Em mind-map action by name. A locked node keeps its place in all
 * of them, and `locked` names the ones left alone. Returns the handler result, or
 * `{ error }` on failure (never throws — the SSE loop keeps going).
 * @param {string} action
 * @param {object} params
 */
export function executeEmMindmapAction(action, params = {}) {
  try {
    const run = () => runMindmapAction(liveMap, action, action === 'create_map' ? placedInView(params) : params)
    // read_map is a pure query; everything else is one undoable action so the
    // human can Cmd+Z an Em change (tenet 3 — same history as human edits). A
    // failed action throws out of withHistory before it makes the undo step.
    return action === 'read_map' ? run() : withHistory(`Em: ${action}`, run)
  } catch (err) {
    // A lock that stopped the whole action names what it held (lockedNodesCore.js).
    return { error: err?.message || String(err), ...(err?.locked ? { locked: err.locked } : {}) }
  }
}
