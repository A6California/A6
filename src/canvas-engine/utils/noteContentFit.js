/**
 * Note fitting in the window: the rules in noteContentFitCore.js, measured with
 * a real canvas so sizes match what the browser draws.
 */
import { createNoteFit } from './noteContentFitCore.js'

export * from './noteContentFitCore.js'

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
  fitNoteToContent,
  noteTextOverflows,
  applyNoteContentFit,
  snugNoteHeight,
} = createNoteFit(canvasCtx)
