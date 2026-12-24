/**
 * A6 Canvas Engine — Mind-Map Graph
 *
 * The rules of the single mutation surface for mind-maps. Everything — human
 * keyboard, drag-reparent, and Em actions — flows through this module (in the
 * window by way of graph.js). It is the ONLY code allowed to write
 * `meta.mindmap` and mind-map structure.
 *
 * Design (see PLAN.md §2): there is no parallel object model. The shape store
 * IS the graph's persistence; `meta.mindmap.{parentId, order}` ARE the edges.
 * This module is a typed lens + mutation API + invariant enforcer over the
 * existing shapes.
 *
 * IMPORTANT: mind-map parentage lives in `meta.mindmap.parentId`, NOT the
 * shape's top-level `parentId` (which the engine overloads for frame
 * containment / move-children-with-frame). Keeping them separate avoids
 * entangling frames and maps.
 *
 * The pure traversal helpers take a plain `shapes` map so they are unit-testable
 * and reusable by layout.js, d2Core.js, and Em context building. The mutation
 * functions take the board they change as their first argument, `at` (see
 * mapBoard.js), so they need no window.
 */
import { nanoid } from '../utils/nanoid.js'
import { childSpawnPoint, normalizeDirection, parseDirection } from './direction.js'

// ── Constants ────────────────────────────────────────────────────────────────

export const MINDNODE_TYPE = 'mindnode'

export { NODE_W, NODE_H, NODE_MAX_W } from './measureCore.js'

export const AUTHOR_HUMAN = 'human'
export const AUTHOR_EM = 'muse'

/** Order values are spaced so nodes can be inserted between siblings without
 *  renumbering. When a gap closes, `orderForIndex` renormalizes the row. */
const ORDER_STEP = 1000

// ── Type guards & accessors ──────────────────────────────────────────────────

/** @returns {boolean} whether a shape is a mind-map node. */
export function isMindNode(shape) {
  return !!shape && shape.type === MINDNODE_TYPE && !!shape.meta?.mindmap
}

/** The mindmap meta bag for a node, or null. */
export function mm(shape) {
  return isMindNode(shape) ? shape.meta.mindmap : null
}

/**
 * True for an unaccepted Em suggestion: a translucent `ghost` node from an
 * idea the human did not ask for. Nodes Em made because the human asked are
 * settled on arrival: they look and behave like the human's own, and only
 * their `author` keeps the provenance. Context-menu "Accept suggestion" and
 * Tab-to-accept both use this — they must stay in sync.
 */
export function isMindmapSuggestion(meta) {
  return !!meta && meta.ghost === true
}

/** Each map's layout mode, per shapes object: the node renderer asks once per node. */
const modeCache = new WeakMap()

function cachedLayoutMode(shapes, mapId) {
  if (!shapes || typeof shapes !== 'object') return 'tree'
  let modes = modeCache.get(shapes)
  if (!modes) modeCache.set(shapes, (modes = new Map()))
  if (!modes.has(mapId)) modes.set(mapId, getLayoutMode(shapes, mapId))
  return modes.get(mapId)
}

/** Whether a label asks a question: a decision, when its map is a Flow. */
export const isQuestion = (label) => /\?\s*$/.test(String(label ?? ''))

/**
 * A step of a Flow map whose label asks a question ("Valid input?"). A6 draws
 * it as a decision diamond, sized so its words fit inside the diamond.
 */
export function isDecisionNode(shapes, node, label = labelOf(node)) {
  if (!isMindNode(node) || !isQuestion(label)) return false
  return cachedLayoutMode(shapes, mm(node).mapId) === 'flow'
}

/** The box a node needs for a label, in its map's layout (a Flow decision is a diamond). */
export function nodeSizeFor(at, node, label) {
  return at.measureNodeSize(label, { decision: isDecisionNode(at.shapes, node, label) })
}

/** Node label (plain text). */
export function labelOf(shape) {
  return (shape?.props?.content ?? '').trim()
}

// ── Pure traversal (operate on a plain shapes map) ───────────────────────────

function asArray(shapes) {
  return Array.isArray(shapes) ? shapes : Object.values(shapes)
}

const byOrder = (a, b) => (mm(a)?.order ?? 0) - (mm(b)?.order ?? 0)

/** All nodes belonging to a map, unsorted. */
export function getMapNodes(shapes, mapId) {
  return asArray(shapes).filter(s => isMindNode(s) && mm(s).mapId === mapId)
}

/** Distinct map ids present in the shapes. */
export function getMapIds(shapes) {
  const ids = new Set()
  for (const s of asArray(shapes)) {
    if (isMindNode(s)) ids.add(mm(s).mapId)
  }
  return [...ids]
}

/** Root nodes of a map (parentId === null), ordered. */
export function getRoots(shapes, mapId) {
  return getMapNodes(shapes, mapId)
    .filter(s => mm(s).parentId === null)
    .sort(byOrder)
}

/** Direct children of a parent within a map, ordered. Pass parentId=null for roots. */
export function childrenOf(shapes, mapId, parentId) {
  return getMapNodes(shapes, mapId)
    .filter(s => mm(s).parentId === parentId)
    .sort(byOrder)
}

// ── Indexed reads for render paths ───────────────────────────────────────────
//
// Every mounted mind-node component asks "how many children do I have?" and
// "which way does my map grow?" from a store selector, and a selector runs on
// every store update — each pan step and each pointer move included. Answering
// with childrenOf() / getDirection() walks the whole board per node per update,
// so a 316-node map on a 1,800-shape board spent about 350 ms per pan step here.
//
// These build one index per shapes object and answer from it, the same way
// cachedLayoutMode above does. The index is keyed by the object's identity, so
// ONLY pass a map that is replaced, never mutated in place — i.e. the store's
// `shapes`. Everything else keeps using the plain traversal helpers.

const renderIndexCache = new WeakMap()

function renderIndex(shapes) {
  let index = renderIndexCache.get(shapes)
  if (index) return index
  const childCounts = new Map()
  const primaryRoots = new Map()
  for (const s of asArray(shapes)) {
    if (!isMindNode(s)) continue
    const meta = mm(s)
    const key = `${meta.mapId}\u0000${meta.parentId}`
    childCounts.set(key, (childCounts.get(key) ?? 0) + 1)
    if (meta.parentId !== null) continue
    // Same pick as getRoots()[0]: lowest order, earliest wins a tie.
    const best = primaryRoots.get(meta.mapId)
    if (!best || byOrder(s, best) < 0) primaryRoots.set(meta.mapId, s)
  }
  index = { childCounts, primaryRoots }
  renderIndexCache.set(shapes, index)
  return index
}

/** `childrenOf(shapes, mapId, parentId).length`, from the per-board index. */
export function childCountOf(shapes, mapId, parentId) {
  return renderIndex(shapes).childCounts.get(`${mapId}\u0000${parentId}`) ?? 0
}

/** `getDirection(shapes, mapId)`, from the per-board index. */
export function directionOf(shapes, mapId) {
  return normalizeDirection(mm(renderIndex(shapes).primaryRoots.get(mapId))?.direction)
}

/** Direct children of a node (looks up the node's mapId), ordered. */
export function getChildren(shapes, nodeId) {
  const map = asMap(shapes)
  const node = map[nodeId]
  if (!isMindNode(node)) return []
  return childrenOf(shapes, mm(node).mapId, nodeId)
}

/** Ordered siblings of a node, including itself. */
export function getSiblings(shapes, nodeId) {
  const map = asMap(shapes)
  const node = map[nodeId]
  if (!isMindNode(node)) return []
  return childrenOf(shapes, mm(node).mapId, mm(node).parentId)
}

/** Ancestor path from the node's parent up to the root (nearest first). */
export function getAncestors(shapes, nodeId) {
  const map = asMap(shapes)
  const out = []
  let cur = map[nodeId]
  const seen = new Set()
  while (cur && mm(cur) && mm(cur).parentId != null) {
    const pid = mm(cur).parentId
    if (seen.has(pid)) break // defensive: never loop on a corrupt cycle
    seen.add(pid)
    const parent = map[pid]
    if (!isMindNode(parent)) break
    out.push(parent)
    cur = parent
  }
  return out
}

/** Depth of a node (root = 0). */
export function getDepth(shapes, nodeId) {
  return getAncestors(shapes, nodeId).length
}

/**
 * Whether a node is hidden by a collapsed ancestor. A collapsed node stays
 * visible (it shows the child-count badge); everything beneath it is hidden.
 * Used by both rendering (ShapeLayer) and the edge projection (MindEdgeLayer).
 */
export function isHidden(shapes, nodeId) {
  return getAncestors(shapes, nodeId).some(a => mm(a).collapsed)
}

/**
 * IDs of a node and all its descendants (pre-order). Safe against cycles.
 * @returns {string[]}
 */
export function getSubtreeIds(shapes, nodeId) {
  const map = asMap(shapes)
  const root = map[nodeId]
  if (!isMindNode(root)) return []
  const out = []
  const seen = new Set()
  const walk = (id) => {
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
    for (const child of childrenOf(shapes, mm(root).mapId, id)) walk(child.id)
  }
  walk(nodeId)
  return out
}

/** True if `maybeAncestorId` is `nodeId` or an ancestor of it (cycle guard helper). */
export function isSelfOrDescendant(shapes, nodeId, maybeDescendantId) {
  return getSubtreeIds(shapes, nodeId).includes(maybeDescendantId)
}

function asMap(shapes) {
  if (!Array.isArray(shapes)) return shapes
  const m = {}
  for (const s of shapes) m[s.id] = s
  return m
}

// ── Ordering ─────────────────────────────────────────────────────────────────

/** Order value to append after the last of `siblings`. */
function nextOrder(siblings) {
  if (!siblings.length) return ORDER_STEP
  return (mm(siblings[siblings.length - 1]).order ?? 0) + ORDER_STEP
}

/**
 * Compute an order value that places a node at `index` among `siblings`
 * (siblings excludes the node being placed). Returns { order, renormalize }
 * where `renormalize` is a list of { id, order } updates if the row had to be
 * respaced because no gap remained.
 */
function orderForIndex(siblings, index) {
  const n = siblings.length
  const i = Math.max(0, Math.min(index, n))
  const before = i > 0 ? mm(siblings[i - 1]).order : null
  const after = i < n ? mm(siblings[i]).order : null

  if (before == null && after == null) return { order: ORDER_STEP, renormalize: [] }
  if (before == null) return { order: after - ORDER_STEP, renormalize: [] }
  if (after == null) return { order: before + ORDER_STEP, renormalize: [] }
  if (after - before > 1) return { order: Math.floor((before + after) / 2), renormalize: [] }

  // No gap — respace the whole row and drop the new node into slot i.
  const renormalize = siblings.map((s, k) => ({
    id: s.id,
    order: (k < i ? k : k + 1) * ORDER_STEP + ORDER_STEP,
  }))
  return { order: (i + 1) * ORDER_STEP, renormalize }
}

// ── Mutation API (the single write surface) ────────────────────────────────

/**
 * Create a new mind-map with a single root node.
 * @returns {{ mapId: string, rootId: string }}
 */
export function createMap(at, { label = 'Central idea', x = 0, y = 0, author = AUTHOR_HUMAN, direction } = {}) {
  const mapId = `map-${nanoid()}`
  const rootId = createNode(at, { mapId, parentId: null, label, author, x, y })
  const grow = parseDirection(direction)
  if (grow && grow !== 'right') updateNode(at, rootId, { direction: grow })
  return { mapId, rootId }
}

/** Where a new node of `size` goes when x or y is not given. */
function newNodeSpot(at, { mapId, parentId, x, y }, size) {
  if (x != null && y != null) return { x, y }
  // Spawn near the parent so pre-layout frames don't flash at the origin.
  const parent = parentId ? at.shapes[parentId] : null
  const spawn = parent ? childSpawnPoint(parent, getDirection(at.shapes, mapId), size) : { x: 0, y: 0 }
  return { x: x ?? spawn.x, y: y ?? spawn.y }
}

/**
 * Create a node. Position is optional — layout.js normally derives it, but
 * callers may pass x/y (e.g. to spawn near the parent before relayout).
 * @returns {string} new node id
 */
export function createNode(at, {
  mapId,
  parentId = null,
  label = '',
  author = AUTHOR_HUMAN,
  pinned = false,
  ghost = false,
  x,
  y,
  id,
}) {
  if (!mapId) throw new Error('createNode: mapId is required')
  const now = Date.now()
  const siblings = childrenOf(at.shapes, mapId, parentId)
  const order = nextOrder(siblings)

  const { w, h } = nodeSizeFor(at, { type: MINDNODE_TYPE, meta: { mindmap: { mapId } } }, label)

  const { x: px, y: py } = newNodeSpot(at, { mapId, parentId, x, y }, { w, h })
  return at.addShape({
    id: id ?? `${MINDNODE_TYPE}-${nanoid()}`,
    type: MINDNODE_TYPE,
    x: px,
    y: py,
    w,
    h,
    props: { content: label },
    meta: {
      mindmap: {
        mapId,
        parentId,
        order,
        pinned,
        author,
        ghost,
        collapsed: false,
        createdAt: now,
        updatedAt: now,
      },
    },
  })
}

/**
 * Create several children of a parent in one batch (Em fast-expansion path).
 * @returns {string[]} new node ids in order
 */
export function createNodes(at, parentId, labels, { author = AUTHOR_HUMAN, ghost = false } = {}) {
  const parent = at.shapes[parentId]
  if (!isMindNode(parent)) throw new Error('createNodes: parent is not a mind-node')
  const mapId = mm(parent).mapId
  return labels.map(label => createNode(at, { mapId, parentId, label, author, ghost }))
}

/** Update a node's label and/or arbitrary mindmap meta fields. */
export function updateNode(at, nodeId, { label, ...metaPatch } = {}) {
  const node = at.shapes[nodeId]
  if (!isMindNode(node)) return
  const patch = {}
  if (label !== undefined) {
    patch.props = { content: label }
    // Auto-size to the new label (width up to NODE_MAX_W, then wrap + grow h).
    const { w, h } = nodeSizeFor(at, node, label)
    if (w !== node.w) patch.w = w
    if (h !== node.h) patch.h = h
  }
  const mindmapPatch = { updatedAt: Date.now(), ...metaPatch }
  patch.meta = { mindmap: { ...mm(node), ...mindmapPatch } }
  at.updateShape(nodeId, patch)
}

/**
 * Mark an Em-authored (or ghost) node as accepted by the human — provenance
 * flips to human "on touch" (tenet 4). Called on human edit of a em node.
 */
export function acceptNode(at, nodeId) {
  const node = at.shapes[nodeId]
  if (!isMindNode(node)) return
  if (mm(node).author === AUTHOR_HUMAN && !mm(node).ghost) return
  updateNode(at, nodeId, { author: AUTHOR_HUMAN, ghost: false })
}

const PRIMARY_ROOT_META_KEYS = ['layoutMode', 'direction', 'gap', 'layoutLocked', 'linkSidesMarked']

function copyPrimaryRootMeta(at, fromRoot, toRootId) {
  const from = mm(fromRoot)
  if (!from) return
  const patch = {}
  for (const key of PRIMARY_ROOT_META_KEYS) {
    if (from[key] !== undefined) patch[key] = from[key]
  }
  if (Object.keys(patch).length) updateNode(at, toRootId, patch)
}

function preservePrimaryRootMeta(at, map, mapId, leavingRootId) {
  const roots = getRoots(map, mapId)
  if (roots.length < 2 || roots[0].id !== leavingRootId) return
  copyPrimaryRootMeta(at, roots[0], roots[1].id)
}

/**
 * Reparent and/or reorder a node. Enforces the no-cycle invariant: a node may
 * not become a descendant of itself.
 * @param {string} nodeId
 * @param {string|null} newParentId  target parent (null = make it a root)
 * @param {number} [index]           position among the target's children (default: append)
 */
export function moveNode(at, nodeId, newParentId, index) {
  const map = at.shapes
  const node = map[nodeId]
  if (!isMindNode(node)) return
  const mapId = mm(node).mapId

  if (newParentId != null) {
    const parent = map[newParentId]
    if (!isMindNode(parent) || mm(parent).mapId !== mapId) return // cross-map / invalid
    if (isSelfOrDescendant(map, nodeId, newParentId)) return // cycle guard
  }

  const prevPrimary = getRoots(map, mapId)[0]
  // Siblings at the destination, excluding the node itself.
  const dest = childrenOf(map, mapId, newParentId).filter(s => s.id !== nodeId)
  const { order, renormalize } = orderForIndex(dest, index == null ? dest.length : index)

  if (renormalize.length) {
    at.updateShapes(renormalize.map(r => ({
      id: r.id,
      meta: { mindmap: { ...mm(map[r.id]), order: r.order } },
    })))
  }
  updateNode(at, nodeId, { parentId: newParentId, order })
  const nextPrimary = getRoots(at.shapes, mapId)[0]
  if (prevPrimary && nextPrimary && prevPrimary.id !== nextPrimary.id) {
    copyPrimaryRootMeta(at, prevPrimary, nextPrimary.id)
  }
}

/**
 * Adopt a node (and its subtree) under a parent that may live in a DIFFERENT
 * map — the drag-to-reparent surface. A floating/orphaned node is a root of its
 * own map, so adopting it means migrating the whole subtree's `mapId` to the
 * target's map before reparenting. Same-map calls reduce to `moveNode`.
 *
 * Shares moveNode's invariants: no cycles (a node cannot become its own
 * descendant), target must be a mind-node.
 *
 * @param {string} nodeId
 * @param {string} newParentId
 * @param {number} [index]  position among the target's children (default: append)
 * @returns {boolean} whether the adoption happened
 */
export function adoptSubtree(at, nodeId, newParentId, index) {
  const map = at.shapes
  const node = map[nodeId]
  const parent = map[newParentId]
  if (!isMindNode(node) || !isMindNode(parent)) return false
  if (isSelfOrDescendant(map, nodeId, newParentId)) return false // cycle guard (covers self)

  const sourceMapId = mm(node).mapId
  const targetMapId = mm(parent).mapId
  if (sourceMapId !== targetMapId) {
    preservePrimaryRootMeta(at, map, sourceMapId, nodeId)
    const cur = at.shapes
    const now = Date.now()
    at.updateShapes(getSubtreeIds(cur, nodeId).map(id => ({
      id,
      meta: { mindmap: { ...mm(cur[id]), mapId: targetMapId, updatedAt: now } },
    })))
  }
  moveNode(at, nodeId, newParentId, index)
  return mm(at.shapes[nodeId])?.parentId === newParentId
}

/**
 * Convert an existing non-mindnode shape (note, text) into a mind-node child of
 * `parentId`, in place — same shape id, content preserved as the label. This is
 * the "promote a plain note into the tree" flow: the shape becomes a node, the
 * edge appears as a projection of the new parentage.
 *
 * @param {string} shapeId  a non-mindnode shape with text content
 * @param {string} parentId target mind-node
 * @param {number} [index]  position among the target's children (default: append)
 * @returns {boolean} whether the conversion happened
 */
export function convertShapeToNode(at, shapeId, parentId, index) {
  const map = at.shapes
  const s = map[shapeId]
  const parent = map[parentId]
  if (!s || isMindNode(s) || !isMindNode(parent)) return false

  const mapId = mm(parent).mapId
  const dest = childrenOf(map, mapId, parentId)
  const { order, renormalize } = orderForIndex(dest, index == null ? dest.length : index)
  if (renormalize.length) {
    at.updateShapes(renormalize.map(r => ({
      id: r.id,
      meta: { mindmap: { ...mm(map[r.id]), order: r.order } },
    })))
  }

  const label = String(s.props?.content ?? s.props?.text ?? '').trim()
  const now = Date.now()
  const { w, h } = at.measureNodeSize(label)
  at.updateShape(shapeId, {
    type: MINDNODE_TYPE,
    w,
    h,
    rotation: 0,
    parentId: null, // top-level parentId = frame containment; a node belongs to the map
    props: { content: label },
    meta: {
      mindmap: {
        mapId,
        parentId,
        order,
        pinned: false,
        author: AUTHOR_HUMAN,
        ghost: false,
        collapsed: false,
        createdAt: now,
        updatedAt: now,
      },
    },
  })
  return true
}

/** Delete a node and its entire subtree. Returns the deleted ids. */
export function deleteSubtree(at, nodeId) {
  const map = at.shapes
  const node = map[nodeId]
  if (isMindNode(node)) preservePrimaryRootMeta(at, map, mm(node).mapId, nodeId)
  const cur = at.shapes
  const ids = getSubtreeIds(cur, nodeId)
  // Arrows bound to a node that goes (its main-path lines and links) go with
  // it: an arrow with a missing end is a line to nowhere on the board.
  if (ids.length) at.deleteShapes([...ids, ...arrowsBoundTo(cur, new Set(ids))])
  return ids
}

/** Ids of arrows with either end bound to one of `nodeIds`. */
export function arrowsBoundTo(map, nodeIds) {
  const end = (b) => b?.shapeId || b?.boundShapeId || null
  return Object.values(map)
    .filter(s => s?.type === 'arrow' && (nodeIds.has(end(s.props?.startBinding)) || nodeIds.has(end(s.props?.endBinding))))
    .map(s => s.id)
}

/** Collapse or expand a node (hides/shows its subtree in rendering + layout). */
export function setCollapsed(at, nodeId, collapsed) {
  updateNode(at, nodeId, { collapsed: !!collapsed })
}

/** Toggle collapse state. */
export function toggleCollapsed(at, nodeId) {
  const node = at.shapes[nodeId]
  if (!isMindNode(node)) return
  setCollapsed(at, nodeId, !mm(node).collapsed)
}

/** Pin a node so layout leaves its position untouched (tenet 5). */
export function setPinned(at, nodeId, pinned) {
  updateNode(at, nodeId, { pinned: !!pinned })
}

export function pin(at, nodeId) { setPinned(at, nodeId, true) }
export function unpin(at, nodeId) { setPinned(at, nodeId, false) }

/**
 * Pin mind-nodes the human just dragged so a later structural relayout
 * cannot snap them back (tenet 5 — respect spatial intent). Already-pinned
 * nodes are left as-is. Also locks the map's auto-layout (first move wins).
 * Returns the ids that became pinned.
 */
export function pinMovedMindNodes(at, ids) {
  const pinnedIds = []
  const mapIds = new Set()
  for (const id of ids) {
    const node = at.shapes[id]
    if (!isMindNode(node)) continue
    mapIds.add(mm(node).mapId)
    if (mm(node).pinned) continue
    pin(at, id)
    pinnedIds.push(id)
  }
  for (const mapId of mapIds) lockMapLayout(at, mapId)
  return pinnedIds
}

/**
 * First human spatial move owns the map. Persisted on the primary root so it
 * survives a later unpin / reparent of the node that was dragged.
 */
export function isMapLayoutLocked(shapeMap, mapId) {
  const root = getRoots(shapeMap, mapId)[0]
  return !!mm(root)?.layoutLocked
}

export function lockMapLayout(at, mapId) {
  const root = getRoots(at.shapes, mapId)[0]
  if (!root || mm(root).layoutLocked) return false
  updateNode(at, root.id, { layoutLocked: true })
  return true
}

export function unlockMapLayout(at, mapId) {
  const root = getRoots(at.shapes, mapId)[0]
  if (!root || !mm(root).layoutLocked) return false
  updateNode(at, root.id, { layoutLocked: false })
  return true
}

// ── Per-map layout mode ──────────────────────────────────────────────────────
// Stored on the (primary) root node's meta so it round-trips with the map.

/** The map's layout mode: 'tree' (default) | 'radial' | 'flow'. */
export function getLayoutMode(shapes, mapId) {
  const root = getRoots(shapes, mapId)[0]
  return mm(root)?.layoutMode ?? 'tree'
}

/** Set the map's layout mode (persisted on the root). */
export function setLayoutMode(at, mapId, mode) {
  const root = getRoots(at.shapes, mapId)[0]
  if (root) updateNode(at, root.id, { layoutMode: mode })
}

/**
 * Which way the tidy tree grows: 'right' | 'down' | 'up'.
 * Ignored while layoutMode is 'radial' (flow always grows right). Missing meta → 'right'.
 */
export function getDirection(shapes, mapId) {
  const root = getRoots(shapes, mapId)[0]
  return normalizeDirection(mm(root)?.direction)
}

/** Persist grow direction on the primary root. */
export function setDirection(at, mapId, direction) {
  const root = getRoots(at.shapes, mapId)[0]
  if (!root) return
  updateNode(at, root.id, { direction: normalizeDirection(direction) })
}

/** Smallest and largest gap between steps a map takes, in px. */
export const MAP_GAP_MIN = 24
export const MAP_GAP_MAX = 480

/** A gap clamped to the range a map takes, or null when it is not a number. */
export function clampMapGap(gap) {
  const n = Number(gap)
  if (!Number.isFinite(n)) return null
  return Math.round(Math.min(MAP_GAP_MAX, Math.max(MAP_GAP_MIN, n)))
}

/**
 * The gap between one step and the next along a map's path, in px, when the
 * map has its own (persisted on the primary root). Null means the default.
 */
export function getMapGap(shapes, mapId) {
  const root = getRoots(shapes, mapId)[0]
  return clampMapGap(mm(root)?.gap)
}

/** Persist a map's gap between steps on the primary root. */
export function setMapGap(at, mapId, gap) {
  const root = getRoots(at.shapes, mapId)[0]
  if (!root) return
  updateNode(at, root.id, { gap: clampMapGap(gap) })
}
