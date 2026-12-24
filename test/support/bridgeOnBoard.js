/**
 * Em's bridge on a real board: every request goes to the window's own code
 * (executeLocalAction on the canvas store), with nothing standing in for it.
 */
import { createCanvasAdapter } from '../../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../../src/canvas-engine/core/store.js'
import { resolvePendingAction } from '../../src/runtime/action-registry.js'
import { createClientBridge } from '../../src/runtime/client-bridge.js'
import { buildStoreState } from '../../src/runtime/store-state.js'
import { executeLocalAction } from '../../src/services/museLocalClient.js'

/** A value as it arrives over HTTP. */
export const onWire = (value) => JSON.parse(JSON.stringify(value))

/** Start over with a board that holds just these items. */
export function seedBoard(shapes = []) {
  useCanvasStore.getState().reset()
  history.clear()
  for (const shape of shapes) useCanvasStore.getState().addShape(structuredClone(shape))
}

/** The board as a turn starts from it. In a window collectCanvasContext sends the store's own shapes; here there is no window. */
export const boardForEm = () => onWire(buildStoreState({ shapes: useCanvasStore.getState().shapes }))

/**
 * The bridge, Em's `copy` of the board as it is now, what was `sent` to the
 * window and what it `answers`. `window` may change what the window is asked,
 * to stand in for one that sends no items. `hears` says which requests the
 * window gets: it never answers the others.
 */
export function bridgeOnBoard({ window = (params) => params, hears = () => true } = {}) {
  const editor = createCanvasAdapter(null)
  const copy = boardForEm()
  const answers = []
  const sent = []
  const sse = {
    write({ actionId, actionType, params }) {
      sent.push(actionType)
      if (!hears(params)) return
      executeLocalAction(editor, actionType, window(params)).then((result) => {
        answers.push(onWire(result))
        // As museLocalClient.js and boardLink.js post it: an error of the whole answer goes beside it.
        return resolvePendingAction(actionId, onWire(result), result?.error || null)
      })
    },
  }
  return { bridge: createClientBridge(sse, () => copy, { actionTimeoutMs: 500, batchTimeoutMs: 500 }), copy, answers, sent }
}
