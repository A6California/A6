/**
 * A6 Canvas Engine — Groups
 *
 * A group (`type: 'group'`) is a persistent container with no look of its own:
 * no background, no clipping, no drop-adoption. Its box is always the tight
 * union of what it holds, so it is derived, never edited directly. Members
 * point at it through `parentId`, exactly as frame children point at a frame.
 *
 * Every function here is pure: it reads a shapes map (`Record<id, shape>`)
 * and, when it changes anything, returns a new map. The store owns history,
 * selection and the active (drilled-into) group.
 */
import { arrowPageBounds } from '../utils/connectorGeometry.js'

export const GROUP_TYPE = 'group'

export function isGroup(shape) {
  return Boolean(shape && shape.type === GROUP_TYPE)
}

export function isContainer(shape) {
  return Boolean(shape && (shape.type === 'frame' || shape.type === GROUP_TYPE))
}

// ── Tree reading ──────────────────────────────────────────────────────────────

/** parentId → child shapes, built once so walks stay linear in the shape count. */
export function buildChildIndex(shapes) {
  const index = new Map()
  for (const shape of Object.values(shapes || {})) {
    const parentId = shape?.parentId
    if (parentId == null) continue
    if (!index.has(parentId)) index.set(parentId, [])
    index.get(parentId).push(shape)
  }
  return index
}

/** Direct children of a container, in zIndex order. */
export function getDirectChildren(shapes, containerId, index = buildChildIndex(shapes)) {
  return [...(index.get(containerId) || [])].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
}

/**
 * Every shape inside a frame or group, through nested frames and groups.
 * Parents come before their own children; a cycle cannot loop forever.
 */
export function getContainerDescendants(shapes, containerId, index = buildChildIndex(shapes)) {
  const out = []
  const seen = new Set([containerId])
  const walk = (id) => {
    for (const child of index.get(id) || []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      out.push(child)
      walk(child.id)
    }
  }
  walk(containerId)
  return out
}

/** Every ancestor id of a shape through any container, innermost first. */
export function getAncestorIds(shapes, shapeId) {
  const out = []
  const seen = new Set([shapeId])
  let parentId = shapes?.[shapeId]?.parentId
  while (parentId != null && shapes[parentId] && !seen.has(parentId)) {
    out.push(parentId)
    seen.add(parentId)
    parentId = shapes[parentId].parentId
  }
  return out
}

/** Ancestor group ids of a shape, innermost first; stops at a frame or the page. */
export function getGroupAncestors(shapes, shapeId) {
  const out = []
  for (const id of getAncestorIds(shapes, shapeId)) {
    if (!isGroup(shapes[id])) break
    out.push(id)
  }
  return out
}

/**
 * Enclosing frame id for a shape (including itself if it is a frame). Walks
 * through group ancestors only and stops at the immediate enclosing frame,
 * matching ShapeLayer clip resolution.
 */
export function getEnclosingFrameId(shapes, shapeId) {
  let cur = shapes?.[shapeId]
  if (!cur) return null
  if (cur.type === 'frame') return cur.id
  const seen = new Set([cur.id])
  cur = cur.parentId != null ? shapes[cur.parentId] : null
  while (isGroup(cur) && !seen.has(cur.id)) {
    seen.add(cur.id)
    cur = cur.parentId != null ? shapes[cur.parentId] : null
  }
  return cur?.type === 'frame' ? cur.id : null
}

function depthInSet(id, byId) {
  let depth = 0
  const seen = new Set([id])
  let parentId = byId.get(id)?.parentId ?? null
  while (parentId != null && byId.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId)
    depth += 1
    parentId = byId.get(parentId)?.parentId ?? null
  }
  return depth
}

/**
 * Order shape copies so parent containers present in `sourceList` precede
 * their descendants (stable by original index), and arrows follow non-arrows
 * so bound endpoints exist before arrow copies are added.
 */
export function orderContainersFirst(sourceList) {
  const list = Array.isArray(sourceList) ? sourceList.filter(Boolean) : []
  const byId = new Map(list.map((s) => [s.id, s]))
  return list
    .map((shape, index) => ({
      shape,
      index,
      isArrow: shape.type === 'arrow' ? 1 : 0,
      depth: depthInSet(shape.id, byId),
    }))
    .sort((a, b) => a.isArrow - b.isArrow || a.depth - b.depth || a.index - b.index)
    .map((entry) => entry.shape)
}

/**
 * Expand any unexpanded group in `sources` (a group whose direct children are
 * absent from `sources`) with all of its live descendants from `liveShapes`.
 */
export function expandGroupSources(sources, liveShapes) {
  if (!Array.isArray(sources) || !sources.length || !liveShapes) return sources || []
  const included = new Set(sources.map((s) => s?.id).filter(Boolean))
  const parentSet = new Set(sources.map((s) => s?.parentId).filter(Boolean))
  const needsExpand = sources.some((s) => isGroup(s) && liveShapes[s.id] && !parentSet.has(s.id))
  if (!needsExpand) return sources
  const index = buildChildIndex(liveShapes)
  const out = [...sources]
  for (const source of sources) {
    if (!isGroup(source) || !liveShapes[source.id] || parentSet.has(source.id)) continue
    for (const child of getContainerDescendants(liveShapes, source.id, index)) {
      if (included.has(child.id)) continue
      included.add(child.id)
      out.push(child)
    }
  }
  return out
}

/**
 * The id a single click on `shapeId` selects. Inside groups that is the
 * outermost group (never crossing a frame). With `activeGroupId` drilled into
 * and holding the shape, it is the direct child of that group instead.
 */
export function getOutermostGroup(shapes, shapeId, activeGroupId = null) {
  if (!shapes?.[shapeId]) return shapeId
  const chain = [shapeId, ...getGroupAncestors(shapes, shapeId)]
  const activeAt = activeGroupId == null ? -1 : chain.indexOf(activeGroupId)
  if (activeAt > 0) return chain[activeAt - 1]
  if (activeAt === 0) return shapeId
  return chain[chain.length - 1]
}

// ── Membership ────────────────────────────────────────────────────────────────

function mindMapIdOf(shape) {
  return shape?.type === 'mindnode' ? (shape.meta?.mindmap?.mapId ?? null) : null
}

/** A mind-map node stands for its whole map: grouping never splits one. */
function withWholeMindMaps(shapes, ids) {
  const mapIds = new Set(ids.map((id) => mindMapIdOf(shapes[id])).filter(Boolean))
  if (!mapIds.size) return ids
  const out = [...ids]
  for (const shape of Object.values(shapes)) {
    if (mapIds.has(mindMapIdOf(shape))) out.push(shape.id)
  }
  return out
}

/** Drop ids whose ancestor is also listed: the top-level item stands for both. */
function topLevelOnly(shapes, ids) {
  const set = new Set(ids)
  return ids.filter((id) => !getAncestorIds(shapes, id).some((a) => set.has(a)))
}

function uniqueExisting(shapes, ids) {
  return [...new Set((ids || []).filter((id) => shapes?.[id]))]
}

function bindingId(binding) {
  if (!binding) return null
  if (typeof binding === 'string') return binding
  return binding.shapeId || binding.boundShapeId || null
}

/** Every id the members cover: themselves and all they hold. */
function coveredIds(shapes, members, index) {
  const covered = new Set(members)
  for (const id of members) {
    for (const d of getContainerDescendants(shapes, id, index)) covered.add(d.id)
  }
  return covered
}

/** Arrows with both ends bound inside the covered set that are not already in it. */
function internalArrows(shapes, covered) {
  const out = []
  for (const shape of Object.values(shapes)) {
    if (shape.type !== 'arrow' || covered.has(shape.id)) continue
    const start = bindingId(shape.props?.startBinding)
    const end = bindingId(shape.props?.endBinding)
    if (start && end && covered.has(start) && covered.has(end)) out.push(shape.id)
  }
  return out
}

/**
 * What grouping `ids` would gather: `members` are the top-level items (whole
 * mind maps, nested picks folded into their top item); `arrows` are bound
 * arrows whose two ends both sit inside the members.
 */
export function planGroupMembers(shapes, ids) {
  const picked = uniqueExisting(shapes, ids)
  const members = topLevelOnly(shapes, uniqueExisting(shapes, withWholeMindMaps(shapes, picked)))
  const index = buildChildIndex(shapes)
  const arrows = internalArrows(shapes, coveredIds(shapes, members, index))
  return { members, arrows }
}

/** planGroupMembers as one flat id list: members first, then their arrows. */
export function expandGroupMembers(shapes, ids) {
  const { members, arrows } = planGroupMembers(shapes || {}, ids)
  return [...members, ...arrows]
}

// ── Bounds ────────────────────────────────────────────────────────────────────

function finiteBox(box) {
  if (!box) return null
  const { x, y, w, h } = box
  if (![x, y, w, h].every(Number.isFinite)) return null
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) }
}

/** A shape's drawn box: an arrow by its resolved ends, everything else by x/y/w/h. */
function shapeBox(shape, shapes) {
  if (shape.type !== 'arrow') return finiteBox(shape)
  try {
    return finiteBox(arrowPageBounds(shape, shapes))
  } catch {
    return finiteBox(shape)
  }
}

function unionBox(a, b) {
  if (!a) return b
  if (!b) return a
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/**
 * Box of what a container holds. Nested groups count by their own contents
 * (their stored box may be stale); a frame counts by its own box, because it
 * clips what it holds.
 */
function contentBox(shapes, containerId, index, seen) {
  let box = null
  for (const child of index.get(containerId) || []) {
    if (seen.has(child.id)) continue
    seen.add(child.id)
    const childBox = isGroup(child)
      ? contentBox(shapes, child.id, index, seen)
      : shapeBox(child, shapes)
    box = unionBox(box, childBox)
  }
  return box
}

/** Tight `{ x, y, w, h }` around everything in the group, or null when it holds nothing. */
export function computeGroupBounds(shapes, groupId, index = buildChildIndex(shapes)) {
  if (!shapes?.[groupId]) return null
  return contentBox(shapes, groupId, index, new Set([groupId]))
}

function sameBox(shape, box) {
  return shape.x === box.x && shape.y === box.y && shape.w === box.w && shape.h === box.h
}

/** Each listed id that is a group, plus every group above each listed id. */
function groupChains(shapes, ids) {
  const out = new Set()
  for (const id of ids || []) {
    if (isGroup(shapes[id])) out.add(id)
    for (const g of getGroupAncestors(shapes, id)) out.add(g)
  }
  return out
}

/**
 * Recompute the box of every group in `groupIds` and all groups above them.
 * Returns the same map when nothing moved, a new one otherwise. A group that
 * holds nothing keeps its box (it may be waiting for members).
 */
export function refitGroupAncestors(shapes, groupIds) {
  const targets = groupChains(shapes, groupIds)
  if (!targets.size) return shapes
  const index = buildChildIndex(shapes)
  let next = shapes
  for (const id of targets) {
    const box = computeGroupBounds(shapes, id, index)
    if (!box || sameBox(next[id], box)) continue
    if (next === shapes) next = { ...shapes }
    next[id] = { ...next[id], ...box }
  }
  return next
}

// ── Dissolving ────────────────────────────────────────────────────────────────

function holdsTooFew(children) {
  return children.filter((c) => c.type !== 'arrow').length < 2
}

/** Promote a group's direct children to its parent and remove it. Mutates `next`. */
function dissolveOne(next, group, children) {
  const parentId = group.parentId ?? null
  for (const child of children) next[child.id] = { ...child, parentId }
  delete next[group.id]
  return children.map((c) => c.id)
}

/**
 * dissolveUnderpopulatedGroups with a report of what it did:
 * `{ shapes, dissolved: [{ group, promotedIds }] }` (group is the removed shape).
 */
export function dissolveGroupsWithReport(shapes, candidateGroupIds) {
  const queue = [...new Set(candidateGroupIds || [])]
  const dissolved = []
  let next = shapes
  while (queue.length) {
    const group = next[queue.shift()]
    if (!isGroup(group)) continue
    const children = Object.values(next).filter((s) => s.parentId === group.id)
    if (!holdsTooFew(children)) continue
    if (next === shapes) next = { ...shapes }
    dissolved.push({ group, promotedIds: dissolveOne(next, group, children) })
    if (isGroup(next[group.parentId])) queue.push(group.parentId)
  }
  return { shapes: next, dissolved }
}

/**
 * Remove each candidate group left with fewer than two direct non-arrow
 * children, promoting what it still holds to its own parent, then check that
 * parent group too. Returns the shapes map (the same one when nothing changed).
 * Call it only after something left a group, never for a group just created.
 */
export function dissolveUnderpopulatedGroups(shapes, candidateGroupIds) {
  return dissolveGroupsWithReport(shapes, candidateGroupIds).shapes
}
