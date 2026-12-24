/**
 * What Em's last reply moved or resized, from where to where.
 *
 * At the end of a turn the board as it was when the message arrived is
 * compared with Em's own copy of the board (client-bridge.js puts only her
 * edits into it), so every change found is hers. Where the copy says which
 * items her lists named (`namedByEm`), only those count: an item carried
 * along by a frame she moved, or a group that refit, is not listed. The next
 * turn hears it as a fact, so "No, I meant the blue ones" has a start position
 * to put the rest back to (Em Policy P4: a correction puts back what she got
 * wrong).
 */
import { buildBoardIndex } from '../../shared/boardIndex.js'

export const LAST_MOVES_MAX = 20
export const LAST_MOVES_HEADER = '[What your last reply moved or resized]'
const SLACK = 2

const box = (record) => ({ x: record.x, y: record.y, ...(record.w ? { w: record.w } : {}), ...(record.h ? { h: record.h } : {}) })
const differs = (a, b) => ['x', 'y', 'w', 'h'].some((key) => Math.abs((Number(a[key]) || 0) - (Number(b[key]) || 0)) > SLACK)

/** Items present at both ends of the turn whose place or size changed. */
export function movesThisTurn(startIndex, storeState) {
  const end = buildBoardIndex(storeState)
  const named = Array.isArray(storeState?.namedByEm) ? new Set(storeState.namedByEm) : null
  const moves = []
  for (const [id, before] of Object.entries(startIndex?.shapes || {})) {
    const after = end.shapes[id]
    if (!after || !differs(before, after)) continue
    if (named && !named.has(id)) continue
    moves.push({ id, label: String(before.label || after.label || '').slice(0, 48), from: box(before), to: box(after) })
    if (moves.length >= LAST_MOVES_MAX) break
  }
  return moves
}

function place(rect = {}) {
  const size = rect.w && rect.h ? ` ${rect.w}×${rect.h}` : ''
  return `pos(${rect.x},${rect.y})${size}`
}

/** The note lines for the next turn, from the saved ledger (or a list of moves); empty when nothing moved. */
export function describeLastMoves(ledgerOrMoves = []) {
  const moves = Array.isArray(ledgerOrMoves) ? ledgerOrMoves : ledgerOrMoves?.moves
  const list = Array.isArray(moves) ? moves.slice(0, LAST_MOVES_MAX) : []
  if (!list.length) return []
  return [
    LAST_MOVES_HEADER,
    ...list.map((move) => `- ${move.label ? `"${move.label}"` : move.id} (${move.id}): from ${place(move.from)} to ${place(move.to)}`),
  ]
}
