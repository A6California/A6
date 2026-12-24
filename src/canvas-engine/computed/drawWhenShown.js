/**
 * A diagram made or changed while its board was not open is saved with the
 * mark `drawWhenShown` (src/runtime/closed-board-write.js): nothing could draw
 * it there. The window draws each one when it has opened the board, one after
 * the other, and takes the mark off. A mistake in the code then shows as any
 * failed render does.
 *
 * It runs after the board is open, not while it loads: a change made while a
 * board loads is not saved until the next one.
 */
import { buildComputedRenderPatch } from './renderComputed.js'

function withoutDrawMark(patch) {
  const { drawWhenShown: _done, ...computed } = patch.meta.computed
  return { ...patch, meta: { ...patch.meta, computed } }
}

async function drawOne(gs, shapeId) {
  const live = gs().shapes[shapeId]
  const mark = live?.meta?.computed?.drawWhenShown
  if (!mark) return
  const { lastSourceEditBy, createdBy } = live.meta.computed
  const result = await buildComputedRenderPatch(live, { actor: lastSourceEditBy || createdBy, fit: mark.fit !== false })
  // The person left this board meanwhile.
  const now = gs().shapes[shapeId]
  if (!now) return
  // Code changed while it was being drawn: the person owns it now, and renders it when they choose.
  const theirs = now.props.sourceRevision !== live.props.sourceRevision
  gs().updateShape(shapeId, withoutDrawMark(theirs ? { meta: now.meta } : result.patch))
}

/** Draws every diagram on the open board that still carries the mark. `gs` reads the board's store. */
export async function drawDiagramsLeftToDraw(gs) {
  if (gs().readonly) return
  for (const shapeId of Object.keys(gs().shapes)) {
    // A crash while drawing keeps the mark: the next opening tries again.
    await drawOne(gs, shapeId).catch(() => {})
  }
}
