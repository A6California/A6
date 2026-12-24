/**
 * The board's shape rules: what a change to shapes does to the board.
 *
 * Patches, deletes and restores, with what follows from them: a group carries
 * what it holds, refits around it, and dissolves when it holds fewer than two
 * things; a nested frame sits above its parent; a new shape gets its place in
 * the stack. The store (core/store.js) calls these for every write. They take
 * the board's state and return the next one, and need no window.
 */
import { nanoid } from '../utils/nanoid.js'
import {
  buildChildIndex,
  computeGroupBounds,
  dissolveGroupsWithReport,
  getAncestorIds,
  getContainerDescendants as containerDescendants,
  getGroupAncestors,
  getOutermostGroup,
  isGroup,
  planGroupMembers,
  refitGroupAncestors,
} from './groups.js'
import { maxPageZIndex, withFrameDescendants } from './zOrder.js'
import { inferArrowParentId } from '../utils/arrowFrameParent.js'

export const CELL_SIZE = 480      // 480px per grid cell (A1–L12)
export const GRID_COLS = 12       // A–L
export const GRID_ROWS = 12       // 1–12
export const CANVAS_W = CELL_SIZE * GRID_COLS  // 5760px
export const CANVAS_H = CELL_SIZE * GRID_ROWS  // 5760px

/**
 * Convert page pixel coordinates to A1-L12 grid address.
 * Returns e.g. "D-3" for a shape at x=1440, y=960.
 */
export function getGridAddress(x, y) {
  const col = Math.floor(x / CELL_SIZE)
  const row = Math.floor(y / CELL_SIZE)
  const colLetter = String.fromCharCode(65 + Math.max(0, Math.min(11, col))) // A-L
  const rowNum = Math.max(1, Math.min(12, row + 1))
  return `${colLetter}-${rowNum}`
}

/** Merge props patch; `undefined` in patch removes the key (spread alone cannot unset). */
function mergeShapeProps(prevProps, patch) {
  const merged = { ...prevProps }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete merged[k]
    else merged[k] = v
  }
  return merged
}

// ── Group lifecycle helpers ───────────────────────────────────────────────────
//
// A group's box is derived from what it holds, and a group left holding fewer
// than two things dissolves. Both happen here, inside the store's own writes,
// so every caller (drag, nudge, Em, undo) keeps groups true.
//
// Undo commands (core/history.js) snapshot only the ids they were given, so a
// group dissolved or a member deleted as a side effect would be lost on undo.
// The store remembers those side effects and puts them back when undo brings
// back the shape that caused them.

const MAX_GROUP_MEMORY = 200
/** Groups dissolved as a side effect: id → { group, promotedIds }. */
let dissolvedGroups = new Map()
/** Members deleted because their group was deleted: group id → shapes. */
let cascadedShapes = new Map()

function remember(memory, key, value) {
  memory.delete(key)
  memory.set(key, value)
  if (memory.size > MAX_GROUP_MEMORY) memory.delete(memory.keys().next().value)
}

export function forgetGroupMemory() {
  dissolvedGroups.clear()
  cascadedShapes.clear()
}

/**
 * Run `run` on a copy of what the rules remember for undo, and return what it
 * returns. For a trial run of steps on a board nobody keeps: it sees the same
 * memory a real run would, and what it reads, adds or pushes out is dropped
 * after, so it cannot bring a group back on another board or lose one that a
 * real undo needs. `run` must not be async.
 */
export function withTrialGroupMemory(run) {
  const kept = [dissolvedGroups, cascadedShapes]
  dissolvedGroups = new Map(dissolvedGroups)
  cascadedShapes = new Map(cascadedShapes)
  try {
    return run()
  } finally {
    [dissolvedGroups, cascadedShapes] = kept
  }
}

/** One shape with a patch merged in, as updateShape always has. */
function patchedShape(shape, patch) {
  const next = { ...shape, ...patch }
  if (patch.props) next.props = mergeShapeProps(shape.props, patch.props)
  if (patch.meta) next.meta = { ...shape.meta, ...patch.meta }
  if (patch.x !== undefined || patch.y !== undefined) {
    next.meta = { ...next.meta, gridAddress: getGridAddress(next.x, next.y) }
  }
  return next
}

/** Put back a group dissolved as a side effect, with the members it promoted. Mutates `next`. */
function restoreDissolvedGroup(next, groupId) {
  const memory = dissolvedGroups.get(groupId)
  if (!memory || next[groupId]) return
  dissolvedGroups.delete(groupId)
  const { group, promotedIds } = memory
  const parentId = group.parentId ?? null
  if (parentId != null && !next[parentId]) restoreDissolvedGroup(next, parentId)
  next[groupId] = { ...group }
  for (const id of promotedIds) {
    const child = next[id]
    if (child && (child.parentId ?? null) === parentId) next[id] = { ...child, parentId: groupId }
  }
}

/** Put back members deleted with their group. Mutates `next`. */
function restoreCascadedShapes(next, groupId) {
  const shapes = cascadedShapes.get(groupId)
  if (!shapes) return
  cascadedShapes.delete(groupId)
  for (const shape of shapes) {
    if (!next[shape.id]) next[shape.id] = shape
  }
}

/** A shape coming back (undo) brings back the group side effects it caused. Mutates `next`. */
function restoreGroupMemory(next, id) {
  const parentId = next[id]?.parentId
  if (parentId != null && !next[parentId]) restoreDissolvedGroup(next, parentId)
  restoreCascadedShapes(next, id)
}

/** Deleting a group deletes what it holds; remember those for undo. Mutates `removed`. */
function cascadeGroupDeletes(shapes, removed) {
  const index = buildChildIndex(shapes)
  for (const id of [...removed]) {
    if (!isGroup(shapes[id])) continue
    const extra = containerDescendants(shapes, id, index).filter(d => !removed.has(d.id))
    if (!extra.length) continue
    remember(cascadedShapes, id, extra)
    for (const d of extra) removed.add(d.id)
  }
}

/** A group moved by x/y carries what it holds, unless those moved with it. Mutates `next`. */
function carryGroupMoves(prev, next, patchedIds) {
  const moved = new Set(patchedIds)
  for (const id of patchedIds) {
    const before = prev[id]
    const after = next[id]
    if (!isGroup(after) || !before) continue
    const dx = after.x - before.x
    const dy = after.y - before.y
    if (!dx && !dy) continue
    for (const d of containerDescendants(next, id)) {
      if (moved.has(d.id)) continue
      moved.add(d.id)
      next[d.id] = patchedShape(next[d.id], { x: d.x + dx, y: d.y + dy })
    }
  }
}

/** Old parent groups the touched shapes left (deleted, or reparented out). */
function groupsLeft(prev, next, ids) {
  const out = []
  for (const id of ids) {
    const oldParent = prev[id]?.parentId
    if (!isGroup(prev[oldParent])) continue
    if (next[id] && next[id].parentId === oldParent) continue
    out.push(oldParent)
  }
  return out
}

/** Every group a touched shape is, or sits inside, before or after the change. */
function groupsAround(prev, next, ids) {
  const out = new Set()
  const add = (shapes, id) => {
    if (isGroup(shapes[id])) out.add(id)
    for (const g of getGroupAncestors(shapes, id)) out.add(g)
  }
  for (const id of ids) {
    add(prev, id)
    add(next, id)
  }
  return out
}

/**
 * After shapes changed: dissolve groups something left with fewer than two
 * members, then refit every group around the change.
 */
function settleGroups(prev, next, touchedIds) {
  const left = groupsLeft(prev, next, touchedIds)
  const around = groupsAround(prev, next, touchedIds)
  if (!left.length && !around.size) return next
  const report = dissolveGroupsWithReport(next, left)
  for (const d of report.dissolved) remember(dissolvedGroups, d.group.id, d)
  const parents = report.dissolved.map(d => d.group.parentId)
  const alive = [...around, ...parents].filter(id => report.shapes[id])
  return refitGroupAncestors(report.shapes, alive)
}

/** Selection and active group after a shapes change: drop what no longer exists. */
function groupStateAfter(state, shapes, selectedIds = state.selectedIds) {
  const out = { shapes }
  const active = state.activeGroupId
  if (active != null && !isGroup(shapes[active])) out.activeGroupId = null
  // Only ids this change removed drop out; a selection is never rewritten otherwise.
  const ids = [...selectedIds]
  const gone = id => !shapes[id] && state.shapes[id]
  if (ids.some(gone)) out.selectedIds = new Set(ids.filter(id => !gone(id)))
  else if (selectedIds !== state.selectedIds) out.selectedIds = selectedIds
  return out
}

function lowestZAbove(shapes, pageId, parentZ, parentId, excludeId) {
  let aboveMin = Infinity
  for (const s of Object.values(shapes)) {
    if (!s || s.id === excludeId || s.id === parentId) continue
    if (pageId && s.pageId !== pageId) continue
    const z = s.zIndex ?? 0
    if (z > parentZ && z < aboveMin) aboveMin = z
  }
  return aboveMin
}

/**
 * Z-index for a frame nested inside another frame: strictly above its parent
 * frame (so it paints over the parent background) and strictly below existing
 * content above the parent (so adopted content stays visible above it).
 */
function zIndexForNestedFrame(shapes, pageId, parentId, excludeId = null) {
  const parent = parentId ? shapes[parentId] : null
  if (!parent || (parent.pageId && pageId && parent.pageId !== pageId)) return null
  const parentZ = parent.zIndex ?? 0
  const aboveMin = lowestZAbove(shapes, pageId, parentZ, parentId, excludeId)
  return Number.isFinite(aboveMin) ? (parentZ + aboveMin) / 2 : parentZ + 1
}

/** Compute the default zIndex for a newly added shape on `pageId`. */
function computeNewShapeZIndex(shapes, pageId, shapeData) {
  if (shapeData.zIndex != null) return shapeData.zIndex
  const isBackgroundFrame = shapeData.type === 'frame' && shapeData.meta?.zIndexHint !== 'content'
  if (isBackgroundFrame && shapeData.parentId) {
    const nestedZ = zIndexForNestedFrame(shapes, pageId, shapeData.parentId)
    if (nestedZ != null) return nestedZ
  }
  const pageShapes = Object.values(shapes).filter(s => s.pageId === pageId)
  if (shapeData.meta?.zIndexHint === 'background' || isBackgroundFrame) {
    const minZ = pageShapes.reduce((min, s) => Math.min(min, s.zIndex ?? 0), Infinity)
    return pageShapes.length ? minZ - 1 : 1
  }
  const maxZ = pageShapes.reduce((m, s) => Math.max(m, s.zIndex ?? 0), 0)
  return maxZ + 1
}

/** Ensure any reparented nested frame sits strictly above its parent frame. */
function raiseNestedFrames(next, touched) {
  for (const id of touched) {
    const s = next[id]
    if (!s || s.type !== 'frame' || !s.parentId) continue
    const parent = next[s.parentId]
    if (!parent || parent.type !== 'frame') continue
    if ((s.zIndex ?? 0) > (parent.zIndex ?? 0)) continue
    const z = zIndexForNestedFrame(next, s.pageId, s.parentId, id)
    if (z != null) next[id] = { ...s, zIndex: z }
  }
}

/** updateShape / updateShapes / setParent: merge patches, carry group moves, settle groups. */
export function applyShapePatches(state, updates) {
  const prev = state.shapes
  const next = { ...prev }
  const touched = new Set()
  for (const { id, ...patch } of updates || []) {
    if (!next[id]) continue
    next[id] = patchedShape(next[id], patch)
    touched.add(id)
  }
  if (!touched.size) return state
  // Undo of a reparent-out names a group that dissolved: bring it back.
  for (const id of touched) restoreGroupMemory(next, id)
  raiseNestedFrames(next, touched)
  carryGroupMoves(prev, next, touched)
  return groupStateAfter(state, settleGroups(prev, next, touched))
}

/** The board after each of `ids` flips its own lock: a mixed selection stays mixed, the other way round. */
export function lockFlipped(state, ids) {
  const known = ids.filter(id => state.shapes[id])
  return applyShapePatches(state, known.map(id => ({ id, locked: !state.shapes[id].locked })))
}

// ── What a drop joins ─────────────────────────────────────────────────────────

/**
 * Drop adoption (dragging onto a frame) never swallows shapes into groups and
 * never pulls a group member out of its group: membership is structural, set
 * only by ⌘G / ⇧⌘G. Returns false for shapes that must keep their parent.
 */
export function mayAdoptOnDrop(shapes, shape) {
  if (!shape || shape.type === 'frame') return false
  return !isGroup(shapes[shape.parentId])
}

/**
 * The topmost frame on the current page at (x, y) that `dropped` can join, or
 * null. A frame inside the dropped item is left out: a group that holds a frame
 * has its centre over that frame, and joining it would make each the other's parent.
 */
function frameAt({ shapes, currentPageId }, x, y, dropped) {
  return Object.values(shapes)
    .filter(s => s.pageId === currentPageId && s.type === 'frame')
    .filter(s => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h)
    .filter(s => !getAncestorIds(shapes, s.id).includes(dropped))
    .sort((a, b) => b.zIndex - a.zIndex)[0] ?? null
}

/**
 * Which of the dropped `ids` change parent, as patches for applyShapePatches.
 * An item joins the topmost frame under its centre, or the page when there is
 * none. An item whose parent stays the same is left out.
 */
export function parentsAfterDrop(state, ids) {
  const patches = []
  let shapes = state.shapes
  for (const id of ids) {
    const s = shapes[id]
    if (!mayAdoptOnDrop(shapes, s)) continue
    const parentId = frameAt({ ...state, shapes }, s.x + s.w / 2, s.y + s.h / 2, id)?.id ?? null
    if (s.parentId === parentId) continue
    patches.push({ id, parentId })
    // The next item sees this one in its new frame, so two groups dropped together cannot take each other in.
    shapes = { ...shapes, [id]: { ...s, parentId } }
  }
  return patches
}

/** deleteShape / deleteShapes: a group takes what it holds, groups left behind settle. */
export function applyShapeDeletes(state, ids) {
  const prev = state.shapes
  const removed = new Set(ids)
  cascadeGroupDeletes(prev, removed)
  const next = { ...prev }
  const sel = new Set(state.selectedIds)
  for (const id of removed) {
    delete next[id]
    sel.delete(id)
  }
  const framing = removed.has(state.imageFramingShapeId) ? null : state.imageFramingShapeId
  const settled = settleGroups(prev, next, removed)
  return { ...groupStateAfter(state, settled, sel), imageFramingShapeId: framing }
}

/** Shapes put back (an added shape, an undo restore): restore side effects, settle groups. */
export function applyShapeRestores(state, shapeList) {
  const prev = state.shapes
  const next = { ...prev }
  const ids = []
  for (const shape of shapeList) {
    if (!shape?.id) continue
    next[shape.id] = shape
    ids.push(shape.id)
  }
  for (const id of ids) restoreGroupMemory(next, id)
  return groupStateAfter(state, settleGroups(prev, next, ids))
}

/** deletePage: the page goes with every shape on it. The last page stays. */
export function applyPageDelete(state, pageId) {
  if (Object.keys(state.pages).length <= 1) return state
  const pages = { ...state.pages }
  delete pages[pageId]
  const shapes = { ...state.shapes }
  for (const id of Object.keys(shapes)) {
    if (shapes[id].pageId === pageId) delete shapes[id]
  }
  const currentPageId = state.currentPageId === pageId ? Object.keys(pages)[0] : state.currentPageId
  return { pages, shapes, currentPageId }
}

// ── Group / ungroup ───────────────────────────────────────────────────────────

/** The one parent every id shares, or null when they differ or it is gone. */
function sharedParentId(shapes, ids) {
  const parents = new Set(ids.map(id => shapes[id].parentId ?? null))
  if (parents.size !== 1) return null
  const [parentId] = parents
  return parentId != null && shapes[parentId] ? parentId : null
}

/** Grouping every member of a group again would only wrap it twice. */
function wrapsWholeGroup(shapes, parentId, memberIds) {
  if (!isGroup(shapes[parentId])) return false
  const members = new Set(memberIds)
  return Object.values(shapes)
    .filter(s => s.parentId === parentId && s.type !== 'arrow')
    .every(s => members.has(s.id))
}

/** What groupShapes would do, or null when it should refuse. Pure. */
export function planGroupShapes(state, ids, opts) {
  const { shapes, currentPageId } = state
  const onPage = id => shapes[id]?.pageId === currentPageId
  const { members, arrows } = planGroupMembers(shapes, (ids || []).filter(onPage))
  const memberIds = members.filter(onPage)
  if (memberIds.length < 2) return null
  const parentId = sharedParentId(shapes, memberIds)
  if (wrapsWholeGroup(shapes, parentId, memberIds)) return null
  const groupId = opts.id && !shapes[opts.id] ? opts.id : `group-${nanoid()}`
  const label = typeof opts.label === 'string' && opts.label ? opts.label : null
  return { groupId, parentId, memberIds, arrowIds: arrows.filter(onPage), label, pageId: currentPageId }
}

/** A z just behind the lowest of `ids`, between it and whatever sits below. */
function zIndexBehind(shapes, pageId, ids) {
  const covered = new Set(ids)
  const index = buildChildIndex(shapes)
  for (const id of ids) for (const d of containerDescendants(shapes, id, index)) covered.add(d.id)
  const minZ = Math.min(...[...covered].map(id => shapes[id]?.zIndex ?? 0))
  const below = Object.values(shapes)
    .filter(s => s.pageId === pageId && !covered.has(s.id) && (s.zIndex ?? 0) < minZ)
    .reduce((m, s) => Math.max(m, s.zIndex ?? 0), -Infinity)
  return below === -Infinity ? minZ - 1 : (minZ + below) / 2
}

function newGroupShape(shapes, plan) {
  return {
    id: plan.groupId,
    type: 'group',
    pageId: plan.pageId,
    parentId: plan.parentId,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    rotation: 0,
    locked: false,
    zIndex: zIndexBehind(shapes, plan.pageId, [...plan.memberIds, ...plan.arrowIds]),
    props: plan.label ? { label: plan.label } : {},
    meta: {},
  }
}

export function applyGroupPlan(state, plan) {
  const prev = state.shapes
  const next = { ...prev }
  const moved = [...plan.memberIds, ...plan.arrowIds]
  for (const id of moved) next[id] = { ...next[id], parentId: plan.groupId }
  const group = newGroupShape(prev, plan)
  next[plan.groupId] = group
  Object.assign(group, computeGroupBounds(next, plan.groupId) || {})
  group.meta.gridAddress = getGridAddress(group.x, group.y)
  const settled = settleGroups(prev, next, new Set([...moved, plan.groupId]))
  const active = isGroup(settled[plan.parentId]) ? plan.parentId : null
  return { ...groupStateAfter(state, settled, new Set([plan.groupId])), activeGroupId: active }
}

/** The group an ungroup of `id` takes apart: the group itself, or the one around it. */
export function ungroupTargetFor(shapes, id, activeGroupId) {
  const shape = shapes[id]
  if (!shape) return null
  if (isGroup(shape)) return id
  const top = getOutermostGroup(shapes, id, activeGroupId)
  if (isGroup(shapes[top])) return top
  return isGroup(shapes[shape.parentId]) ? shape.parentId : null
}

export function applyUngroup(state, targets) {
  const prev = state.shapes
  const next = { ...prev }
  const promoted = []
  const touched = new Set()
  for (const groupId of targets) {
    const group = next[groupId]
    if (!isGroup(group)) continue
    for (const child of Object.values(next).filter(s => s.parentId === groupId)) {
      next[child.id] = { ...child, parentId: group.parentId ?? null }
      promoted.push(child.id)
      touched.add(child.id)
    }
    delete next[groupId]
    touched.add(groupId)
  }
  const settled = settleGroups(prev, next, touched)
  const promotedIds = promoted.filter(id => settled[id])
  return { patch: groupStateAfter(state, settled, new Set(promotedIds)), promotedIds }
}

// ── New shapes and stacking ───────────────────────────────────────────────────

/**
 * The parent a new shape starts with. An arrow given none is adopted by the
 * frame both its ends sit in, so it clips with the frame and moves with it.
 * Render-time infer covers older snapshots that were saved without a parentId.
 */
function newShapeParentId(state, shapeData, id, pageId) {
  const parentId = shapeData.parentId ?? null
  if (parentId != null || shapeData.type !== 'arrow') return parentId
  const arrow = { ...shapeData, id, pageId, props: shapeData.props ?? {} }
  return inferArrowParentId(arrow, state.shapes) ?? null
}

/** A new shape's box: where it was put, at the size given, else 200 by 100. */
function newShapeBox(shapeData) {
  return {
    x: shapeData.x ?? 0,
    y: shapeData.y ?? 0,
    w: shapeData.w ?? shapeData.props?.w ?? 200,
    h: shapeData.h ?? shapeData.props?.h ?? 100,
  }
}

/** The shape addShape puts on the board for `shapeData`: its id, page, parent, box and place in the stack. */
export function newShapeOn(state, shapeData) {
  const id = shapeData.id || `${shapeData.type}-${nanoid()}`
  const pageId = shapeData.pageId || state.currentPageId
  // Z-index strategy: frames/backgrounds behind everything (nested frames strictly
  // above their parent frame); other new shapes on top of the current page stack.
  const zIndex = computeNewShapeZIndex(state.shapes, pageId, shapeData)
  const parentId = newShapeParentId(state, shapeData, id, pageId)
  const shape = {
    id,
    type: shapeData.type,
    pageId,
    parentId,
    ...newShapeBox(shapeData),
    rotation: shapeData.rotation ?? 0,
    locked: shapeData.locked ?? false,
    zIndex,
    props: shapeData.props ?? {},
    meta: shapeData.meta ?? {},
  }
  // Embed grid address in meta automatically
  shape.meta.gridAddress = getGridAddress(shape.x, shape.y)
  return shape
}

/** The shapes after `ids` are lifted above everything on the current page. */
export function shapesBroughtToFront(state, ids) {
  const pageId = state.currentPageId
  const pageShapes = Object.values(state.shapes).filter(s => s.pageId === pageId)
  const maxZ = maxPageZIndex(pageShapes)
  // Carry frame children with their frame so a frame stays below its own
  // children (children must paint above the frame background).
  const toLift = withFrameDescendants(state.shapes, ids)
  const next = { ...state.shapes }
  let z = maxZ + 1
  for (const id of toLift) {
    if (next[id]) next[id] = { ...next[id], zIndex: z++ }
  }
  return next
}

/** The shapes after `ids` drop below everything on the current page. */
export function shapesSentToBack(state, ids) {
  const pageId = state.currentPageId
  const pageShapes = Object.values(state.shapes).filter(s => s.pageId === pageId)
  const minZ = pageShapes.reduce((m, s) => Math.min(m, s.zIndex), Infinity)
  const toLower = withFrameDescendants(state.shapes, ids)
  const next = { ...state.shapes }
  let z = minZ - toLower.length
  for (const id of toLower) {
    if (next[id]) next[id] = { ...next[id], zIndex: z++ }
  }
  return next
}

/**
 * Each of `ids` trades places with its nearest neighbour that is not in `ids`.
 * `towards` lists the page's shapes in the direction of travel, and
 * `isPast(a, b)` says whether `a` is further that way than `b`. Neighbours are
 * looked up in the order the shapes had before the step.
 */
function shapesStepped(shapes, ids, towards, isPast) {
  const idSet = new Set(ids)
  const next = { ...shapes }
  // The shape furthest along steps first.
  for (const shape of [...towards].reverse()) {
    if (!idSet.has(shape.id)) continue
    const neighbour = towards.find(s => isPast(s.zIndex, shape.zIndex) && !idSet.has(s.id))
    if (!neighbour) continue
    next[shape.id] = { ...next[shape.id], zIndex: neighbour.zIndex }
    next[neighbour.id] = { ...next[neighbour.id], zIndex: shape.zIndex }
  }
  return next
}

/** The current page's shapes, lowest in the stack first. */
function pageShapesBottomUp(state) {
  return Object.values(state.shapes)
    .filter(s => s.pageId === state.currentPageId)
    .sort((a, b) => a.zIndex - b.zIndex)
}

/** The shapes after each of `ids` goes one step up the current page's stack. */
export function shapesBroughtForward(state, ids) {
  return shapesStepped(state.shapes, ids, pageShapesBottomUp(state), (a, b) => a > b)
}

/** The shapes after each of `ids` goes one step down the current page's stack. */
export function shapesSentBackward(state, ids) {
  return shapesStepped(state.shapes, ids, pageShapesBottomUp(state).reverse(), (a, b) => a < b)
}
