/**
 * A6 Canvas Engine — Em Mind-Map Actions
 *
 * Em is a peer, not a plugin (tenet 3): every Em capability routes through
 * the SAME mutation rules (graphCore.js) the human keyboard uses. There is no
 * Em-only side channel. These handlers are what a `mindmap` step of the board
 * engine runs when Em's tool sends one (core/boardEngine.js).
 *
 * Provenance (tenet 4): Em-created nodes are authored 'em' and, when
 * unsolicited, rendered as ghosts the human accepts (Tab) or dismisses (Esc).
 *
 * `read_map` is Em's primary "see": it returns the map as canonical D2 plus a
 * key→id table and, for a focused node, the ancestor path + siblings — so Em
 * reads context (continuity) before acting, not just the target node.
 *
 * These are the rules, which run without a window: every action takes the board
 * as its first argument, `at` (see mapBoard.js). The window makes the undo step
 * when it puts the engine's board on the screen (services/canvas-actions/batchActions.js).
 */
import {
  mm,
  isMindNode,
  labelOf,
  createMap,
  createNodes,
  updateNode,
  moveNode,
  setCollapsed,
  getAncestors,
  getSiblings,
  getChildren,
  createNode,
  getMapNodes,
  getMapIds,
  AUTHOR_EM,
  getLayoutMode,
  getMapGap,
  clampMapGap,
} from './graphCore.js'
import { applyLayout, layoutAfterStructuralChange, applyDirection, applyFlow, applySpacing, H_GAP } from './layoutCore.js'
import { syncTreeArrows } from './treeEdgesCore.js'
import { canLink, createLink, getMapLinks } from './linksCore.js'
import { parseDirection } from './direction.js'
import { exportD2, d2KeyTable } from './d2Core.js'
import { heldByLock, lockedError } from '../core/boardLocks.js'
import { deleteLeavingLocked, idsToDelete, keepLockedInPlace, lockedOf } from './lockedNodesCore.js'

const MAX_EXPAND = 7 // brief: never more than 7 children without being asked

// Flow is a layout mode, not a grow direction, but Em picks it in the same slot.
const isFlow = (direction) => String(direction || '').toLowerCase().trim() === 'flow'

function requireNode(at, nodeId) {
  const node = at.shapes[nodeId]
  if (!isMindNode(node)) throw new Error(`not a mind-node: ${nodeId}`)
  return node
}

/** The answer for an action on a locked node. */
const leftAlone = (id) => ({ error: lockedError([id]), locked: [id] })

function requireMovable(at, nodeId) {
  const node = requireNode(at, nodeId)
  if (mm(node).pinned) throw new Error(`pinned nodes cannot be moved: ${nodeId}`)
  return node
}

/**
 * read_map — Em's "see". Returns canonical D2 + a key→id/metadata table, and
 * (when a node is focused) that node's ancestor path and siblings for context.
 *
 * @param {{ mapId?: string, nodeId?: string, scope?: 'full'|'subtree' }} params
 */
export function readMap(at, { mapId, nodeId, scope = 'full' } = {}) {
  const map = at.shapes
  let effMapId = mapId
  if (!effMapId && nodeId) effMapId = mm(map[nodeId])?.mapId
  if (!effMapId) throw new Error('read_map: mapId or nodeId required')

  const subtreeRoot = scope === 'subtree' && nodeId ? nodeId : undefined
  const d2 = exportD2(map, effMapId, subtreeRoot ? { rootId: subtreeRoot } : {})
  const nodes = d2KeyTable(map, effMapId, subtreeRoot ? { rootId: subtreeRoot } : {})

  let focus
  if (nodeId && isMindNode(map[nodeId])) {
    focus = {
      nodeId,
      label: labelOf(map[nodeId]),
      ancestors: getAncestors(map, nodeId).map(labelOf),
      siblings: getSiblings(map, nodeId).map(labelOf),
      children: getChildren(map, nodeId).map(labelOf),
    }
  }
  return { mapId: effMapId, d2, nodes, focus }
}

/**
 * create_map — start a new mind-map: a root node plus optional first-level
 * children. Em-authored (rendered as Em provenance until the human edits).
 * The root goes to the requested x/y, else to the origin: the window fills in the
 * centre of the view before it comes here (services/canvas-actions/newMapPlace.js). layoutCore.js takes
 * over from there.
 */
export function createMapAction(at, { label, labels = [], x, y, direction }) {
  const rootLabel = String(label || '').trim()
  if (!rootLabel) throw new Error('create_map: label (root topic) is required')
  const flow = isFlow(direction)
  const { mapId, rootId } = createMap(at, { label: rootLabel, x, y, author: AUTHOR_EM, direction: flow ? 'right' : direction })
  const clean = (labels || []).map(l => String(l).trim()).filter(Boolean).slice(0, MAX_EXPAND)
  const ids = clean.length ? createNodes(at, rootId, clean, { author: AUTHOR_EM }) : []
  if (flow) applyFlow(at, mapId)
  else applyLayout(at, mapId)
  return { mapId, rootId, ids, ...(flow ? { layout: 'flow' } : {}) }
}

/** create_nodes — batch children under a parent (fast expansion). */
export function createNodesAction(at, { parentId, labels, ghost = false }) {
  requireNode(at, parentId)
  const clean = (labels || []).map(l => String(l).trim()).filter(Boolean).slice(0, MAX_EXPAND)
  const ids = createNodes(at, parentId, clean, { author: AUTHOR_EM, ghost })
  setCollapsed(at, parentId, false)
  layoutAfterStructuralChange(at, mm(at.shapes[parentId]).mapId, ids)
  return { ids }
}

/**
 * expand_node — Em-generated children of a node. Em supplies the labels
 * (the "one lateral child among the expected" lives in the prompt, not here).
 * Unsolicited expansions pass ghost:true so they render as suggestions.
 */
export function expandNode(at, { nodeId, labels, ghost = false }) {
  requireNode(at, nodeId)
  return createNodesAction(at, { parentId: nodeId, labels, ghost })
}

/**
 * restructure — regroup/reparent. Two forms:
 *  - moves: [{ nodeId, newParentId, index? }]  explicit reparenting
 *  - group: { nodeIds, parentId, label }       create a grouping node under
 *    `parentId` and move nodeIds beneath it ("cluster these by theme")
 */
export function restructure(at, { moves, group }) {
  return group ? groupUnderNewNode(at, group) : moveUnderParents(at, moves || [])
}

function groupUnderNewNode(at, { nodeIds = [], parentId, label }) {
  const { mapId } = mm(requireNode(at, parentId))
  const locked = lockedOf(at, nodeIds)
  const members = nodeIds.filter((id) => !locked.includes(id))
  if (locked.length && !members.length) return { error: lockedError(locked), locked }
  const groupId = createNode(at, { mapId, parentId, label: label || 'Group', author: AUTHOR_EM })
  for (const nid of members) {
    if (isMindNode(at.shapes[nid])) {
      requireMovable(at, nid)
      moveNode(at, nid, groupId)
    }
  }
  layoutAfterStructuralChange(at, mapId)
  return { groupId, ...(locked.length ? { locked } : {}) }
}

/** A locked node keeps its parent, and nothing moves onto a locked one (a person's drop there is refused too). */
function moveUnderParents(at, moves) {
  const locked = lockedOf(at, moves.flatMap((mv) => [mv.nodeId, mv.newParentId]))
  const open = moves.filter((mv) => !locked.includes(mv.nodeId) && !locked.includes(mv.newParentId))
  if (locked.length && !open.length) return { error: lockedError(locked), locked }
  let mapId
  for (const mv of open) {
    mapId = mm(requireMovable(at, mv.nodeId)).mapId
    moveNode(at, mv.nodeId, mv.newParentId, mv.index)
  }
  if (mapId) layoutAfterStructuralChange(at, mapId)
  return { moved: open.length, ...(locked.length ? { locked } : {}) }
}

/**
 * rename_node — change a node's label through the same mutation API the human
 * label editor uses (tenet 3: renames group in mind-map undo history instead
 * of falling back to generic update_shape).
 */
export function renameNode(at, { nodeId, label }) {
  if (heldByLock(at.shapes, requireNode(at, nodeId).id)) return leftAlone(nodeId)
  const clean = String(label || '').trim()
  if (!clean) throw new Error('rename_node: label is required')
  updateNode(at, nodeId, { label: clean })
  // The rename may have resized the node (labels auto-size). Reflow siblings
  // only while the map is still auto-laid-out; a pinned map stays put.
  layoutAfterStructuralChange(at, mm(at.shapes[nodeId]).mapId)
  return { ok: true, label: clean }
}

/** annotate — attach an Em observation without changing structure. */
export function annotate(at, { nodeId, note }) {
  if (heldByLock(at.shapes, requireNode(at, nodeId).id)) return leftAlone(nodeId)
  updateNode(at, nodeId, { note: String(note || '').trim() || undefined })
  return { ok: true }
}

/**
 * summarize_subtree — persist an Em-written gist on the node and optionally
 * collapse it (collapse-with-gist). The summary text itself comes from Em.
 */
export function summarizeSubtree(at, { nodeId, gist, collapse = false }) {
  if (heldByLock(at.shapes, requireNode(at, nodeId).id)) return leftAlone(nodeId)
  updateNode(at, nodeId, { summary: String(gist || '').trim() || undefined })
  if (collapse) {
    setCollapsed(at, nodeId, true)
    layoutAfterStructuralChange(at, mm(at.shapes[nodeId]).mapId)
  }
  return { ok: true }
}

/**
 * propose_delete — Em may PROPOSE a subtree deletion; a human confirms.
 * Marks the subtree pending (visual) and returns the ids — it does NOT delete.
 */
export function proposeDelete(at, { nodeId }) {
  if (heldByLock(at.shapes, requireNode(at, nodeId).id)) return leftAlone(nodeId)
  const { ids, locked, stopped } = idsToDelete(at.shapes, nodeId)
  if (stopped) return { error: lockedError(locked), locked }
  at.updateShapes(ids.map(id => ({
    id,
    meta: { mindmap: { ...mm(at.shapes[id]), pendingDelete: true } },
  })))
  return { ids, requiresConfirmation: true, ...(locked.length ? { locked } : {}) }
}

/**
 * set_direction — grow the tidy tree right (Map), down (Tree), or up (Roots),
 * or lay the map out as a Flow (left to right around its links).
 * Explicit structure change: the map reflows even if the human had arranged it.
 */
export function setDirectionAction(at, { mapId, nodeId, direction }) {
  let id = mapId
  if (!id && nodeId) {
    requireNode(at, nodeId)
    id = mm(at.shapes[nodeId]).mapId
  }
  if (!id) throw new Error('set_direction: mapId or nodeId required')
  if (isFlow(direction)) {
    applyFlow(at, id)
    return { mapId: id, layout: 'flow' }
  }
  const grow = parseDirection(direction)
  if (!grow) throw new Error('set_direction: direction must be flow, right (map), down (tree), or up (roots)')
  applyDirection(at, id, grow)
  return { mapId: id, direction: grow }
}

/** The map a set_spacing names, by mapId or by one of its nodes. */
function spacingMapId(at, mapId, nodeId) {
  if (mapId) {
    if (!getMapNodes(at.shapes, mapId).length) throw new Error(`set_spacing: no map ${mapId}`)
    return mapId
  }
  if (nodeId) return mm(requireNode(at, nodeId)).mapId
  throw new Error('set_spacing: mapId or nodeId required')
}

/**
 * set_spacing — more (or less) room between the steps of a map. The map is
 * re-tidied in its own layout: nodes move in place, nothing is deleted or
 * re-made, and every arrow stays bound to the same two nodes in the same
 * direction. `gap` is px between one step and the next; null resets it.
 * Returns the gap before and after and how many nodes moved, so the receipt
 * says what changed.
 */
export function setSpacingAction(at, { mapId, nodeId, gap }) {
  const id = spacingMapId(at, mapId, nodeId)
  const next = gap == null ? null : clampMapGap(gap)
  if (gap != null && next == null) throw new Error('set_spacing: gap must be a number of px between steps')
  const before = getMapGap(at.shapes, id) ?? H_GAP
  const all = at.shapes
  applySpacing(at, id, next)
  // A locked node goes back to its place after this, so it does not count.
  const moved = getMapNodes(at.shapes, id).filter((n) => !heldByLock(all, n.id) && (n.x !== all[n.id].x || n.y !== all[n.id].y)).length
  return { mapId: id, gapBefore: before, gap: next ?? H_GAP, moved }
}

/** One link: a new arrow, or the one that is there with the new label. A locked arrow keeps its label. */
function linkOne(at, { fromId, toId, label }) {
  const { mapId } = mm(requireNode(at, fromId))
  const b = requireNode(at, toId)
  if (mm(b).mapId !== mapId) throw new Error(`link: ${fromId} and ${toId} are in different maps`)
  if (mm(b).parentId === fromId) throw new Error(`link: ${toId} is already a child of ${fromId} (the tree edge joins them)`)
  const existing = getMapLinks(at.shapes, mapId).find(l => l.from === fromId && l.to === toId)
  if (existing && heldByLock(at.shapes, existing.id)) return { locked: existing.id }
  const id = existing?.id ?? (canLink(at.shapes, fromId, toId) ? createLink(at, fromId, toId) : null)
  if (!id) throw new Error(`link: cannot link ${fromId} to ${toId}`)
  const text = label == null ? null : String(label).trim()
  if (text != null) {
    const arrow = at.shapes[id]
    at.updateShape(id, { props: { ...arrow.props, label: text } })
  }
  return { mapId, link: { id, fromId, toId, ...(text ? { label: text } : {}), ...(existing ? { existed: true } : {}) } }
}

/**
 * link — join ideas of one map with link arrows: a merge (two paths into one
 * step) or a loop back (a later step feeding an earlier one). The same arrows
 * the human draws by dragging +, so they re-aim when layout moves nodes. An
 * existing from → to link keeps its arrow and takes the new label.
 */
export function linkAction(at, { links }) {
  const list = (links || []).slice(0, MAX_EXPAND)
  if (!list.length) throw new Error('link: links [{ fromId, toId, label? }] required')
  const out = list.map((one) => linkOne(at, one))
  const done = out.filter((one) => one.link)
  const locked = out.flatMap((one) => one.locked || [])
  if (!done.length) return { error: lockedError(locked), locked }
  for (const mapId of new Set(done.map((one) => one.mapId))) {
    if (getLayoutMode(at.shapes, mapId) === 'flow') applyLayout(at, mapId)
  }
  return { links: done.map((one) => one.link), ...(locked.length ? { locked } : {}) }
}

function resolveMoveMapId(at, all, mapId, nodeId) {
  if (mapId) return mapId
  if (nodeId) {
    requireNode(at, nodeId)
    return mm(all[nodeId]).mapId
  }
  const ids = getMapIds(all)
  return ids.length === 1 ? ids[0] : null
}

function measureMapBounds(nodes) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    const nx = n.x ?? 0
    const ny = n.y ?? 0
    minX = Math.min(minX, nx)
    minY = Math.min(minY, ny)
    maxX = Math.max(maxX, nx + (n.w ?? 0))
    maxY = Math.max(maxY, ny + (n.h ?? 0))
  }
  return { minX, minY, w: Math.round(maxX - minX), h: Math.round(maxY - minY) }
}

/** How far to move along one axis: by a distance, or to a place. */
function shiftTo(distance, place, from) {
  if (distance != null) return Number(distance)
  return place != null ? Number(place) - from : 0
}

/**
 * move_map — translate every node of a mind-map that is not locked together as one rigid unit
 * (one atomic undo step) so moving a map never tears the root away from its
 * children. Moves the map's bounding-box top-left to (x, y), or shifts by (dx, dy).
 */
export function moveMapAction(at, { mapId, nodeId, x, y, dx, dy } = {}) {
  const all = at.shapes
  const id = resolveMoveMapId(at, all, mapId, nodeId)
  if (!id) throw new Error('move_map: mapId or nodeId required')

  const nodes = getMapNodes(all, id)
  if (!nodes.length) throw new Error(`move_map: no nodes found for map ${id}`)

  const box = measureMapBounds(nodes)
  const shiftX = shiftTo(dx, x, box.minX)
  const shiftY = shiftTo(dy, y, box.minY)
  if (!Number.isFinite(shiftX) || !Number.isFinite(shiftY)) {
    throw new Error('move_map: coordinates must be finite numbers')
  }

  const locked = lockedOf(at, nodes.map((n) => n.id))
  const free = nodes.filter((n) => !locked.includes(n.id))
  if (!free.length) return { error: lockedError(locked), locked }

  const updates = free.map((n) => ({ id: n.id, x: Math.round((n.x ?? 0) + shiftX), y: Math.round((n.y ?? 0) + shiftY) }))
  at.updateShapes(updates)
  syncTreeArrows(at, id)
  return {
    mapId: id,
    moved: updates.length,
    bounds: { x: Math.round(box.minX + shiftX), y: Math.round(box.minY + shiftY), w: box.w, h: box.h },
    ...(locked.length ? { locked } : {}),
  }
}

/** confirm_delete — human-confirmed removal of a proposed subtree. */
export function confirmDelete(at, { nodeId }) {
  const node = at.shapes[nodeId]
  if (!isMindNode(node)) return { deleted: [] }
  if (heldByLock(at.shapes, nodeId)) return leftAlone(nodeId)
  const held = idsToDelete(at.shapes, nodeId)
  if (held.stopped) return { error: lockedError(held.locked), locked: held.locked }
  const mapId = mm(node).mapId
  const [parent] = getAncestors(at.shapes, nodeId)
  const { deleted, locked } = deleteLeavingLocked(at, nodeId)
  if (parent) layoutAfterStructuralChange(at, mapId)
  return { deleted, ...(locked.length ? { locked } : {}) }
}

const HANDLERS = {
  read_map: readMap,
  create_map: createMapAction,
  create_nodes: createNodesAction,
  expand_node: expandNode,
  restructure,
  rename_node: renameNode,
  annotate,
  summarize_subtree: summarizeSubtree,
  propose_delete: proposeDelete,
  confirm_delete: confirmDelete,
  set_direction: setDirectionAction,
  link: linkAction,
  move_map: moveMapAction,
  set_spacing: setSpacingAction,
}

export const MINDMAP_ACTIONS = Object.keys(HANDLERS)

/**
 * Run one mind-map action by name. A locked node keeps its place in all of them,
 * and `locked` names the ones left alone. Returns the handler result. Throws when
 * the action is unknown or fails, and what it had written by then stays on `at`:
 * the window needs the throw, so that a failed action makes no undo step.
 * @param {import('./mapBoard.js').MapBoard} at
 * @param {string} action
 * @param {object} params
 */
export function runMindmapAction(at, action, params = {}) {
  // Only an action's own name finds it: not a name every object has
  // ("constructor"), and not a list that happens to read as a name.
  const fn = typeof action === 'string' && Object.hasOwn(HANDLERS, action) ? HANDLERS[action] : null
  if (!fn) throw new Error(`unknown mindmap action: ${action}`)
  // read_map is a pure query: there is nothing to put back.
  if (action === 'read_map') return fn(at, params) ?? { ok: true }
  return keepLockedInPlace(at, () => fn(at, params)) ?? { ok: true }
}

/**
 * runMindmapAction with `{ error }` for an action that is unknown or fails (never
 * throws). Such an action may have written a part of its work to `at`: on a plain
 * board (mapOnBoard) the caller keeps the board from before and drops `at.board`.
 * @param {import('./mapBoard.js').MapBoard} at
 * @param {string} action
 * @param {object} params
 */
export function applyMindmapAction(at, action, params = {}) {
  try {
    return runMindmapAction(at, action, params)
  } catch (err) {
    // A lock that stopped the whole action names what it held (lockedNodesCore.js).
    return { error: err?.message || String(err), ...(err?.locked ? { locked: err.locked } : {}) }
  }
}
