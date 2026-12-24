/**
 * Clearing a page or tray before it is drawn again.
 *
 * What A6 drew goes in a step with a `replace-…` reason, which the approval
 * counts as a change: the page is revised in place. A part that is the
 * person's by now (their edit, their copy; core/ownership.js) goes in a plain
 * delete, so it counts as one of their items, also when the new page takes
 * over its id. What stays on the board keeps its id to itself (withFreeIds).
 */
import { heldByLock, lockedError } from '../../../src/canvas-engine/core/boardLocks.js'
import { isPersonsWork } from '../../../src/canvas-engine/core/ownership.js'

/** One batch operation that removes shapes. */
const deleteOp = (id, targets, reason) => ({ id, actionType: 'manipulate', params: { operation: 'delete', targets, params: { reason } } })

/**
 * Of the ids to clear, the ones that really go. A locked item stays, and so
 * does what a locked frame or group among them holds, as when a person
 * deletes the page (boardLocks.js).
 */
export function idsThatGo(ids, shapes = {}) {
  const cleared = new Set(ids)
  const stays = (id, seen = new Set()) => {
    if (heldByLock(shapes, id)) return true
    const { parentId } = shapes[id] || {}
    return cleared.has(parentId) && !seen.has(parentId) && stays(parentId, seen.add(parentId))
  }
  return ids.filter((id) => !stays(id))
}

/** Why these pages or trays cannot be drawn again, or null: a lock leaves the page itself alone. */
export function lockedRedraw(shapes = {}, pageIds = []) {
  const held = pageIds.filter((id) => heldByLock(shapes, id))
  return held.length ? lockedError(held) : null
}

/**
 * The delete steps for `ids`. `redrawn` names the page frames themselves: the
 * ask was to redraw those, so they are never counted as lost.
 *
 * The person's items go first, so the card names them. One that holds other
 * items goes last: deleting it first would take A6's parts in it along.
 */
export function clearForRedraw({ id, ids, shapes = {}, reason, redrawn = [] }) {
  const going = new Set(idsThatGo(ids, shapes))
  // A locked item is still named, so the board's answer says it was left alone.
  const named = ids.filter((each) => going.has(each) || heldByLock(shapes, each))
  const theirs = new Set(named.filter((each) => !redrawn.includes(each) && isPersonsWork(shapes[each]) && going.has(each)))
  const holders = new Set(ids.map((each) => shapes[each]?.parentId))
  const loose = [...theirs].filter((each) => !holders.has(each))
  const holding = [...theirs].filter((each) => holders.has(each))
  return [
    deleteOp(`${id}-theirs`, loose, 'redraw-takes-persons-items'),
    deleteOp(id, named.filter((each) => !theirs.has(each)), reason),
    deleteOp(`${id}-theirs-holding`, holding, 'redraw-takes-persons-items'),
  ].filter((op) => op.params.targets.some((each) => going.has(each)))
}

const isCreate = (op) => op.actionType === 'create'

/** The first of `id-2`, `id-3`, … that is not taken. */
function nextFreeId(id, taken) {
  let n = 2
  while (taken.has(`${id}-${n}`)) n += 1
  return `${id}-${n}`
}

/** A step with its new item's id, and the frame its item goes in, by their final ids. */
function withIds(op, idOf) {
  const config = op.params?.config
  if (!config) return op
  const ids = { ...(isCreate(op) ? { id: idOf(config.id) } : {}), ...(config.parentId ? { parentId: idOf(config.parentId) } : {}) }
  return { ...op, params: { ...op.params, config: { ...config, ...ids } } }
}

/**
 * The steps with a free id for each new part whose id is in use on the board.
 * Parts get ids from their page's prefix and their slot, and an item that was
 * dragged out, locked, or adopted still has the id of its old slot. A new part
 * under that id would replace it.
 *
 * `going` are the ids that really go before the new parts are drawn
 * (idsThatGo). `kept` maps a new part to the old part's id it takes over.
 * `idOf` gives the final id of a planned one, for whatever else names it.
 */
export function withFreeIds(operations, shapes = {}, going = [], kept = new Map()) {
  const free = new Set(going)
  const planned = operations.filter(isCreate).map((op) => op.params.config.id)
  const inUse = new Set([...Object.keys(shapes).filter((id) => !free.has(id)), ...kept.values()])
  const taken = new Set([...inUse, ...planned])
  const final = new Map(kept)
  for (const id of planned) {
    if (final.has(id) || !inUse.has(id)) continue
    final.set(id, nextFreeId(id, taken))
    taken.add(final.get(id))
  }
  const idOf = (id) => final.get(id) || id
  return { operations: final.size ? operations.map((op) => withIds(op, idOf)) : operations, idOf }
}
