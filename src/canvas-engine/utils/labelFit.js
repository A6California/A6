/**
 * Label fitting in the window: the rules in labelFitCore.js, measured with a
 * real canvas so sizes match what the browser draws.
 */
import { createLabelFit } from './labelFitCore.js'

export * from './labelFitCore.js'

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
  measureLabelWidth,
  fitEditingLabelFontSize,
  fitLabelFontSize,
  wrapLabelLines,
  fitUniformLabelFontSize,
} = createLabelFit(canvasCtx)
