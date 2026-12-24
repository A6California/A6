/**
 * The window's door for Em's mind map actions, as it ran before the door
 * switched to the board engine, whole: the app's own copy of this code is gone. It is kept
 * as the second program the engine's mindmap step is compared against
 * (src/canvas-engine/core/boardEngine.mindmap.compare.test.js), and a list with
 * one mindmap step is held to it in test/em-mindmap-through-engine.test.js.
 *
 * It runs the action on the live store, one store write at a time, as one undo
 * step of the mind map history (withHistory), and puts the board back when the
 * action failed after it had written a part of its work.
 *
 * It is frozen. A change made here on purpose is listed here.
 *  - `runOnTheLiveBoard` and `placedInView` moved in here, word for word, from
 *    src/canvas-engine/mindmap/museActions.js, when the app stopped using them this way.
 *  - A failed action also answers `locked` when a lock stopped it whole (an action
 *    that would take a locked line off the board), as the engine's step does.
 */
import { useCanvasStore } from '../../src/canvas-engine/core/store.js'
import { withHistory } from '../../src/canvas-engine/mindmap/history.js'
import { liveMap } from '../../src/canvas-engine/mindmap/liveMap.js'
import { runMindmapAction } from '../../src/canvas-engine/mindmap/mapActions.js'
import { writeBoardAsEm } from '../../src/services/canvas-actions/engineCommit.js'
import { getVisibleCanvasCenter } from '../../src/services/museVisibleViewport.js'

/** A new map with neither x nor y goes to the middle of the view. */
function placedInView(params) {
  if (typeof window === 'undefined' || params?.x != null || params?.y != null) return params
  if (!String(params?.label || '').trim()) return params // refused for its label, whatever the view
  const { x, y } = useCanvasStore.getState().getViewportCenter()
  return { ...params, x, y }
}

/** One action on the live store as one undo step; read_map makes none. A failed action answers `{ error }`. */
function runOnTheLiveBoard(action, params = {}) {
  try {
    const run = () => runMindmapAction(liveMap, action, action === 'create_map' ? placedInView(params) : params)
    return action === 'read_map' ? run() : withHistory(`Em: ${action}`, run)
  } catch (err) {
    // Changed after the switch, on purpose: a lock that stopped the whole action names what it held (lockedNodesCore.js).
    return { error: err?.message || String(err), ...(err?.locked ? { locked: err.locked } : {}) }
  }
}

export function mindmapActionBeforeEngine(editor, actionType, params) {
  let effectiveParams = params
  if (actionType === 'create_map' && (params?.x == null || params?.y == null)) {
    const center = getVisibleCanvasCenter(editor)
    if (center) {
      effectiveParams = {
        ...params,
        x: params?.x ?? Math.round(center.x),
        y: params?.y ?? Math.round(center.y),
      }
    }
  }
  const result = allOrNothing(editor, () => runOnTheLiveBoard(actionType, effectiveParams))
  return { action: actionType, success: !result?.error, ...result }
}

function allOrNothing(editor, run) {
  const before = editor?.readBoard?.()
  const result = run()
  if (before && result?.error && editor.readBoard().shapes !== before.shapes) writeBoardAsEm(editor, before)
  return result
}
