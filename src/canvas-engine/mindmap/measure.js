/**
 * Mind-map node sizing in the window: the rules in measureCore.js, measured
 * with a real canvas so sizes match what the browser draws.
 */
import { createNodeMeasure } from './measureCore.js'

export * from './measureCore.js'

let sharedCtx
function canvasCtx() {
  if (sharedCtx !== undefined) return sharedCtx
  sharedCtx = null
  if (typeof document !== 'undefined') {
    try {
      sharedCtx = document.createElement('canvas').getContext('2d') ?? null
    } catch {
      sharedCtx = null
    }
  }
  return sharedCtx
}

export const {
  measureTextWidth,
  measureDecisionSize,
  measureNodeSize,
} = createNodeMeasure(canvasCtx)
