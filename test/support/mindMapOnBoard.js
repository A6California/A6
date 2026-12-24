/**
 * Em's mind map tool on the real bridge and a real board (bridgeOnBoard.js):
 * what a test needs to call it, and what it sent.
 */
import { bridgeOnBoard, seedBoard } from './bridgeOnBoard.js'

/** The one step of a list. */
const only = (batch) => batch.operations[0]

/**
 * Start over with a board that holds `shapes`, and give the tool's context on it.
 * `sent` is each mind map action the tool sent, as `[action, params, how long it
 * waits]`, and `steps` every step it sent, a colour too. `state` is Em's copy of
 * the board. `hears(action)` says which mind map actions the window gets: it
 * never answers the others.
 */
export function mindMapOnBoard(shapes = {}, { hears = () => true, ...ctx } = {}) {
  seedBoard(Object.values(shapes))
  const { bridge, copy: state } = bridgeOnBoard({ hears: ({ batch }) => hears(only(batch).params.action) })
  const sent = []
  const steps = []
  const applyCanvasBatch = async (batch) => {
    const { actionType, params: { action, ...params } } = only(batch)
    steps.push(only(batch))
    if (actionType === 'mindmap') sent.push([action, params, batch.timeoutMs])
    return bridge.applyCanvasBatch(batch)
  }
  return { ctx: { getStoreState: () => state, clientBridge: { ...bridge, applyCanvasBatch }, ...ctx }, state, sent, steps }
}
