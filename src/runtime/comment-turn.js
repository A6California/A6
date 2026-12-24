import { isPinId, pinIdFromThread, pinThreadSurfaceId } from '../../shared/commentPins.js'
import { applyCommentToUserMessage, describeCommentPin, describePinnedItem } from '../../server/agent-v2/memory/commentContext.js'

/**
 * A turn sent from a comment pin's thread (`threadId: 'pin:<pinId>'` plus
 * `comment: { pinId, x, y, shapeId, glance }` from the Em panel).
 *
 * - The conversation is saved under the pin's own surface
 *   (`<board>.pin-<pinId>`), so the board's main chat is untouched.
 * - One factual line goes ahead of the user's words (describeCommentPin); on a
 *   shape, a line that the question is about it, then its text (describePinnedItem).
 * - `focus` makes the auto glance centre on the pin (first turn of the thread,
 *   or when the panel asks for it).
 * - `counts` is what the turn journal keeps: never the text or the place.
 *
 * Board-level state (board mark, edit ledger, task, Stop) stays on the board.
 * Returns null for an ordinary turn.
 */
export function commentTurn(body, surfaceId) {
  const comment = body?.comment && typeof body.comment === 'object' ? body.comment : null
  const pinId = pinIdFromThread(body?.threadId) || (isPinId(comment?.pinId) ? comment.pinId : null)
  if (!pinId) return null
  const x = Number(comment?.x)
  const y = Number(comment?.y)
  const point = Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : null
  const shapeId = typeof comment?.shapeId === 'string' && comment.shapeId ? comment.shapeId.slice(0, 200) : null
  return {
    pinId,
    threadSurfaceId: pinThreadSurfaceId(surfaceId, pinId),
    point,
    shapeId,
    glance: comment?.glance !== false,
  }
}

/** The pin line, then (on a shape) that the question is about it and its text. */
function pinLines(turn, shapeId, boardNow, storeState) {
  if (!turn.point) return ''
  const pin = describeCommentPin({ point: turn.point, shapeId, index: boardNow })
  const item = shapeId ? describePinnedItem(storeState?.shapes?.[shapeId], boardNow.shapes[shapeId]) : ''
  return item ? `${pin}\n${item}` : pin
}

/**
 * Resolve against the board as sent this turn: the line, the glance focus, the journal counts.
 * `storeState` (store-state.js) gives the pinned shape's full text; the index only has a label.
 */
export function describeCommentTurn(turn, boardNow, storeState = null) {
  if (!turn) return { line: '', focus: null, counts: null }
  const shapeId = turn.shapeId && boardNow?.shapes?.[turn.shapeId] ? turn.shapeId : null
  const line = pinLines(turn, shapeId, boardNow, storeState)
  return {
    line,
    focus: turn.point && turn.glance ? { point: turn.point, shapeId } : null,
    counts: { pin: true, anchored: shapeId ? 'shape' : 'point' },
  }
}

export { applyCommentToUserMessage }
