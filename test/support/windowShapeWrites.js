/**
 * The window's step-by-step writes from before the board engine: deleting,
 * and bringing along what sits inside a frame that moved. Only the old batch
 * code in this folder uses them now (windowBatchBeforeEngine.js).
 *
 * The deliberate changes since it was frozen are listed in that file: a group's
 * items are carried once, not twice, a locked item is left alone, that holds
 * for updates, styles, stacking and creates that would replace it too, and the
 * details of what a lock holds and what a moved or deleted item takes along.
 */
import { getAncestorIds, getContainerDescendants, isGroup } from '../../src/canvas-engine/core/groups.js'
import {
  cloneShape,
  restoreShape,
  snapshotShapes,
  uniqueIds,
  updateShape,
} from '../../src/services/canvas-actions/shapeHistory.js'

export { cloneShape, restoreShape, snapshotShapes, uniqueIds, updateShape }

/** The items directly inside one item, on its own page (deliberate change 4), lowest first. */
function heldDirectlyBy(shapes, id, openPage) {
  const page = shapes[id] ? shapes[id].pageId : openPage
  return Object.values(shapes).filter((shape) => shape.parentId === id && shape.pageId === page).sort((a, b) => a.zIndex - b.zIndex)
}

/** The ids and everything inside them. */
export function frameDescendantIds(editor, targets = []) {
  const { shapes, currentPageId } = editor.readBoard()
  const ids = uniqueIds(targets)
  for (const id of ids) for (const kid of heldDirectlyBy(shapes, id, currentPageId)) if (!ids.includes(kid.id)) ids.push(kid.id)
  return ids
}

// Operations that move items. Shapes sit in page coordinates, so a frame (or
// group) that moves must take what is inside it along, as dragging it does.
export const MOVING_OPERATIONS = new Set(['move', 'align', 'distribute', 'layout'])

export function deleteShapes(editor, ids) {
  if (typeof editor.deleteShapes === 'function') {
    editor.deleteShapes(ids)
    return
  }
  for (const id of ids) editor.deleteShape?.(id)
}

/** Is this item inside a group that is also a target? The store carries it with that group. */
export function ridesWithTargetGroup(editor, targets, id) {
  const { shapes } = editor.readBoard()
  return getAncestorIds(shapes, id).some((above) => targets.includes(above) && isGroup(shapes[above]))
}

/**
 * Where each target frame that holds items sits now: id → { x, y }. Groups,
 * and frames inside a target group, are left out: the store carries their items.
 */
export function hostPositions(editor, targets = []) {
  // Native A6 keeps children in page coordinates; an editor with parent-relative
  // children moves them itself.
  if (!editor?._isNativeEngine) return new Map()
  const hosts = new Set(Object.values(editor.readBoard().shapes).map((shape) => shape.parentId).filter(Boolean))
  const at = new Map()
  for (const id of uniqueIds(targets)) {
    if (!hosts.has(id) || ridesWithTargetGroup(editor, targets, id)) continue
    const shape = editor.getShape?.(id)
    if (shape && !isGroup(shape)) at.set(id, { x: shape.x || 0, y: shape.y || 0 })
  }
  return at
}

// ── Locked items (deliberate change 2 in windowBatchBeforeEngine.js) ──────────

const AUTO_LAYOUTS = ['stack', 'grid', 'multiples']

/** Does an auto-layout frame decide where this item sits? */
function placedByItsFrame(shapes, id) {
  const { type, props, parentId } = shapes[id]
  const frame = shapes[parentId]
  return frame?.type === 'frame' && AUTO_LAYOUTS.includes(frame.props?.layout?.mode) && type !== 'arrow' && !props?.layoutItem?.ignore
}

/** Does an item inside the host go along with it whole, everything it holds included? Asked upwards, from the item to the host. */
function goesWhole(shapes, hostId, id) {
  if (id === hostId) return isGroup(shapes[id])
  return comesAlong(shapes, hostId, id) && (isGroup(shapes[id]) || shapes[id].locked || goesWhole(shapes, hostId, shapes[id].parentId))
}

/** Does this item, somewhere inside the host, go along when the host moves? (Deliberate changes 2 and 4.) */
function comesAlong(shapes, hostId, id) {
  if (id === hostId) return true
  const { locked, parentId } = shapes[id]
  if (placedByItsFrame(shapes, id)) return comesAlong(shapes, hostId, parentId)
  return !locked || goesWhole(shapes, hostId, parentId)
}

/** Is it locked, or in a locked group? (Deliberate change 4.) */
export function lockHolds(shapes, id) {
  if (shapes[id]?.locked) return true
  const above = shapes[shapes[id]?.parentId]
  return isGroup(above) && lockHolds(shapes, above.id)
}

/** The targets of a delete and what is inside them, without the locked items inside and what those hold. */
export function deletableIds(editor, targets) {
  const { shapes } = editor.readBoard()
  const underLocked = (id) => {
    for (let at = id; at && !targets.includes(at); at = shapes[at]?.parentId) if (shapes[at]?.locked) return true
    return false
  }
  return frameDescendantIds(editor, targets).filter((id) => !underLocked(id))
}

/** Take the locked items out of what is about to be deleted, so they stay on the board. */
export function setLockedFree(editor, goingIds) {
  for (const shape of Object.values(editor.readBoard().shapes)) {
    if (shape.locked && goingIds.includes(shape.parentId) && !goingIds.includes(shape.id)) updateShape(editor, shape.id, { parentId: null })
  }
}

const samePlace = (a, b) => a.x === b.x && a.y === b.y

/** Add to a step's answer the locked items it left alone: its own targets, then the ones inside what it deleted or moved. */
export function withLockedNamed(editor, before, result, targets = []) {
  const after = editor.readBoard().shapes
  const deleted = result.deletedIds || []
  const names = [...targets]
  for (const shape of Object.values(before)) {
    if (shape.locked && deleted.includes(shape.parentId) && after[shape.id]) names.push(shape.id)
  }
  for (const id of [...(result.manipulatedIds || []), ...(result.updatedIds || [])]) {
    if (!before[id] || !after[id] || samePlace(before[id], after[id])) continue
    for (const item of getContainerDescendants(before, id)) {
      if (item.locked && after[item.id] && samePlace(item, after[item.id])) names.push(item.id)
    }
  }
  return names.length ? { ...result, locked: uniqueIds(names) } : result
}

/** Run a step that moves or removes items without its locked targets. A move of a group still takes a locked item in it along. */
export function withoutLockedTargets(editor, { operation, targets }, run) {
  const before = editor.readBoard().shapes
  // The targets above it that take it along. One that goes with a group is still a target; one that a frame brings is not.
  const broughtBy = (id) => (MOVING_OPERATIONS.has(operation) ? getAncestorIds(before, id) : [])
    .filter((above) => targets.includes(above) && !lockHolds(before, above) && comesAlong(before, above, id))
  const held = uniqueIds(targets).filter((id) => lockHolds(before, id))
  const left = held.filter((id) => !broughtBy(id).length)
  const rest = targets.filter((id) => !held.includes(id) || broughtBy(id).some((above) => isGroup(before[above])))
  const nothingLeft = left.length > 0 && !rest.some((id) => before[id])
  const result = nothingLeft ? null : run(rest)
  if (left.length && editor.readBoard().shapes === before) {
    return { action: operation, success: false, error: `Locked, so left alone: ${left.join(', ')}`, locked: left }
  }
  return withLockedNamed(editor, before, result, left)
}

// ── Deliberate change 3 in windowBatchBeforeEngine.js ─────────────────────────

/** Why a create that names the id of a locked item is refused, or null. */
export function replacesLocked(editor, params) {
  const id = params.config ? params.config.id : params.id
  const { shapes } = editor.readBoard()
  if (!lockHolds(shapes, id)) return null
  let group = shapes[id].parentId
  while (!shapes[id].locked && !shapes[group].locked) group = shapes[group].parentId
  const where = shapes[id].locked ? 'on the board and locked' : `in the locked group "${group}"`
  return `"${id}" is ${where}, so a new item cannot replace it. Create it with another id.`
}

function shiftHostDescendants(editor, hostId, dx, dy, moved) {
  const { shapes, currentPageId } = editor.readBoard()
  const inside = (id) => heldDirectlyBy(shapes, id, currentPageId)
  const stack = inside(hostId)
  const seen = new Set([hostId])
  while (stack.length) {
    const kid = stack.pop()
    if (seen.has(kid.id) || moved.has(kid.id)) continue
    seen.add(kid.id)
    const kids = inside(kid.id)
    stack.push(...kids)
    // A group's box follows its items; writing it would make the store carry them again.
    if (comesAlong(shapes, hostId, kid.id) && !(isGroup(kid) && kids.length)) updateShape(editor, kid.id, { x: (kid.x || 0) + dx, y: (kid.y || 0) + dy })
  }
}

/**
 * After targets moved: shift everything inside each moved host by the host's
 * move, through nested frames. An item that was itself a target (or sits in
 * one) keeps the place its own move gave it.
 */
export function carryChildren(editor, targets, before) {
  if (!before?.size) return
  const moved = new Set(uniqueIds(targets))
  for (const [id, was] of before) {
    const now = editor.getShape?.(id)
    if (!now) continue
    const dx = (now.x || 0) - was.x
    const dy = (now.y || 0) - was.y
    if (!dx && !dy) continue
    shiftHostDescendants(editor, id, dx, dy, moved)
  }
}

/** Run a move of targets, then bring what is inside the moved frames along. */
export function movingWithChildren(editor, targets, run) {
  const before = hostPositions(editor, targets)
  const result = run()
  carryChildren(editor, targets, before)
  return result
}
