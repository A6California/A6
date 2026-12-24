/**
 * A6 Canvas Engine — Mind-Map History (transactional undo/redo)
 *
 * Mind-map mutations touch several shapes at once (create-child relays a layout;
 * delete removes a subtree; restructure reparents and re-lays-out). Rather than
 * wrap every graph primitive, we wrap a whole logical action in `withHistory`,
 * which snapshots exactly the shapes that changed and pushes ONE entry onto the
 * shared history stack — so a single Cmd+Z reverts the whole action.
 *
 * How it detects changes cheaply: the Zustand store updates immutably (every
 * changed shape gets a new object reference; untouched shapes keep identity), so
 * a shallow `before[id] !== after[id]` scan finds precisely the touched ids.
 *
 * Selection/editing changes are invisible here (they don't touch the shapes map),
 * so wrapping loosely never produces spurious undo steps.
 */
import { useCanvasStore } from '../core/store'
import { history } from '../core/history'

function clone(v) {
  try { return JSON.parse(JSON.stringify(v)) }
  catch { return { ...v, props: { ...(v.props || {}) }, meta: { ...(v.meta || {}) } } }
}

/**
 * Restore a set of shape snapshots, fully replacing (not merging) each shape.
 * Entries are either a full shape or a `{ __deleted, __id }` tombstone.
 * `view` as in the store's restoreShapes.
 */
function restore(snaps, view = null) {
  const store = useCanvasStore.getState()
  const deletes = []
  const upserts = []
  for (const s of snaps) {
    if (s.__deleted) deletes.push(s.__id)
    else upserts.push(s)
  }
  if (deletes.length) store.deleteShapes(deletes)
  if (upserts.length) store.restoreShapes(upserts.map(clone), view)
}

/**
 * Run `fn` as one undoable action. Snapshots the shapes it changes and pushes a
 * single history entry. Returns fn's result (e.g. a new node id).
 *
 * @template T
 * @param {string} label
 * @param {() => T} fn
 * @param {{ view?: object | null }} [options] `view`: what undo selects and opens again (viewOf in core/history.js)
 * @returns {T}
 */
export function withHistory(label, fn, { view = null } = {}) {
  const before = useCanvasStore.getState().shapes
  const result = fn()
  const after = useCanvasStore.getState().shapes
  if (before === after) return result // nothing touched the shapes map

  const ids = new Set([...Object.keys(before), ...Object.keys(after)])
  const beforeSnap = []
  const afterSnap = []
  for (const id of ids) {
    if (before[id] === after[id]) continue
    beforeSnap.push(before[id] ? clone(before[id]) : { __deleted: true, __id: id })
    afterSnap.push(after[id] ? clone(after[id]) : { __deleted: true, __id: id })
  }
  if (!beforeSnap.length) return result

  history.push({
    label,
    apply: () => restore(afterSnap),
    revert: () => restore(beforeSnap, view),
  })
  return result
}
