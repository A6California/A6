/**
 * When a daily board is given its calendar leaf, and where the leaf goes.
 *
 * A board gets its leaf once, the first time it is opened on its own day,
 * whether or not something was already on it. The board file keeps a
 * `dailyLeaf: true` mark from then on, so a leaf the person deleted stays
 * gone. A board from before the mark counts as given while a leaf is on it.
 * When the person starts their days with nothing (Settings → Canvas), the
 * board gets no leaf and no mark, so it can still get one later that day.
 *
 * Board core: no store and no page. The load (persistenceController.js) saves
 * what this returns and puts it on the board.
 */
import { LEAF_H, LEAF_ORIGIN, LEAF_W, dailyLeafShapes } from '../utils/dailyLeaf.js'
import { findClearPlacement, obstacleRects } from '../utils/clearPlacement.js'
import { arrowPageBounds } from '../utils/connectorGeometry.js'
import { CANVAS_H, CANVAS_W, applyGroupPlan, applyShapeRestores, newShapeOn, planGroupShapes } from './boardRules.js'

/** Comment pins float above the board; everything else is something the leaf must not cover. */
const LEAF_MAY_COVER = new Set(['comment'])
/** Steps of 40px that reach across the whole board from any spot on it. */
const SEARCH_RINGS = Math.ceil(Math.max(CANVAS_W, CANVAS_H) / 40)

/** True when this copy of a board (a vault document or a snapshot) was given its leaf. */
export function wasGivenLeaf(copy) {
  if (copy?.dailyLeaf === true) return true
  return Object.values(copy?.shapes || {}).some((shape) => Boolean(shape?.meta?.dailyLeaf))
}

/** The usual spot when it is free, else the nearest free one. */
export function leafOrigin(board) {
  const drawn = Object.values(board.shapes).map((shape) => (
    shape?.type === 'arrow' ? { ...shape, ...arrowPageBounds(shape, board.shapes) } : shape
  ))
  return findClearPlacement(
    obstacleRects(drawn, board.currentPageId, LEAF_MAY_COVER),
    { w: LEAF_W, h: LEAF_H },
    { x: LEAF_ORIGIN.x + LEAF_W / 2, y: LEAF_ORIGIN.y + LEAF_H / 2 },
    { maxRings: SEARCH_RINGS, within: { x: 0, y: 0, w: CANVAS_W, h: CANVAS_H } },
  )
}

/** The leaf for `date` as shapes that fit this board: its parts and the group around them. */
export function leafOnBoard(board, date) {
  let next = { ...board, selectedIds: new Set(), activeGroupId: null }
  const ids = []
  for (const part of dailyLeafShapes(date, leafOrigin(board))) {
    const shape = newShapeOn(next, part)
    next = { ...next, ...applyShapeRestores(next, [shape]) }
    ids.push(shape.id)
  }
  const plan = planGroupShapes(next, ids, {})
  if (plan) next = { ...next, ...applyGroupPlan(next, plan) }
  return Object.values(next.shapes).filter((shape) => !board.shapes[shape.id])
}

/**
 * The leaf to put on a board that is being opened, or [] when it gets none.
 *
 * @param {{ date: string, today: string, dailyStart?: string, vaultCopy: object | null, board: object }} opening
 *   `dailyStart` is the person's choice (DAILY_START_OPTIONS in src/lib/canvas-defaults.js),
 *   `vaultCopy` is the board file (null when there is none yet), `board` what the window is about to show.
 */
export function leafDueOnOpen({ date, today, dailyStart = 'calendar', vaultCopy, board }) {
  if (dailyStart !== 'calendar') return []
  if (!date || date !== today) return []
  if (wasGivenLeaf(vaultCopy) || wasGivenLeaf(board)) return []
  return leafOnBoard(board, date)
}
