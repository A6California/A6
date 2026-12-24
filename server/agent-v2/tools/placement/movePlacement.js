/**
 * Universal move planning for change_board:
 *  - Auto-expands any mindnode target to its entire mind-map so moving a map
 *    through change_board never tears the root away from its children.
 *  - Auto-expands an item inside a group to its outermost group and all of
 *    the group's items, so moving one grouped item moves the whole group
 *    (an item inside a frame still moves alone: frames are places, not groups).
 *  - Excludes bound arrows when moving alongside their shapes (and refuses
 *    moving a bound arrow alone, since bound arrows follow their endpoints).
 *  - Resolves spatial moves (`side` + optional `anchor`/`beside`) through
 *    findLandingSpot so notes, docs, images, frames, groups, diagrams,
 *    primitives, and mind-maps all land cleanly in clear space without
 *    hand-computed x/y.
 */
import { carriedBy } from '../../../../src/canvas-engine/core/boardLocks.js'
import { buildChildIndex, getGroupAncestors } from '../../../../src/canvas-engine/core/groups.js'
import { normalizeRect, occupiedRects, unionRects } from './geometry.js'
import { findLandingSpot, normalizeSide } from './findLandingSpot.js'

const MOVE_GAP = 48

const isMindNode = (s) => !!s && s.type === 'mindnode' && !!s.meta?.mindmap?.mapId
const isBoundArrow = (s) => s?.type === 'arrow' && Boolean(s.props?.startBinding || s.props?.endBinding)
const isArrow = (s) => s?.type === 'arrow'
const isGroup = (s) => s?.type === 'group'

function shapeRect(shape) {
  if (!shape || !Number.isFinite(shape.x) || !Number.isFinite(shape.y)) return null
  const w = shape.w ?? shape.width ?? 0
  const h = shape.h ?? shape.height ?? 0
  return w > 0 && h > 0 ? { x: shape.x, y: shape.y, w, h } : null
}

/** The roots and everything inside them (frames and groups, nested), as a Set of ids. */
export function containerDescendants(roots, shapes) {
  const byParent = new Map()
  for (const s of Object.values(shapes || {})) {
    if (!s?.parentId) continue
    const list = byParent.get(s.parentId) || []
    list.push(s.id)
    byParent.set(s.parentId, list)
  }
  const covered = new Set(roots)
  const queue = [...roots]
  while (queue.length) {
    const id = queue.shift()
    for (const childId of byParent.get(id) || []) {
      if (covered.has(childId)) continue
      covered.add(childId)
      queue.push(childId)
    }
  }
  return covered
}

/**
 * The outermost group an item sits in, climbing through nested groups only
 * (a frame on the way stops the climb). Null when its parent is not a group.
 */
export function outermostGroupOf(id, shapes = {}) {
  let found = null
  let parentId = shapes[id]?.parentId
  const seen = new Set([id])
  while (parentId && !seen.has(parentId) && isGroup(shapes[parentId])) {
    found = parentId
    seen.add(parentId)
    parentId = shapes[parentId].parentId
  }
  return found
}

/** A group and every item in it except bound arrows (they follow their ends), group first. */
function groupMembers(groupId, shapes) {
  return [...containerDescendants([groupId], shapes)].filter((id) => id === groupId || !isBoundArrow(shapes[id]))
}

/**
 * A group, or an item inside one: adds the outermost group with all its
 * items. Items the model named itself, or that came with a group it named,
 * are not counted as expanded. False when `id` is neither.
 */
function addWholeGroup(id, targets, shapes, add) {
  const outer = outermostGroupOf(id, shapes)
  if (!outer && !isGroup(shapes[id])) return false
  const asked = !outer || targets.includes(outer)
  for (const member of groupMembers(outer || id, shapes)) add(member, asked || targets.includes(member) ? null : 'group')
  return true
}

/** Every node of the mind-map `shape` belongs to. */
function mindmapNodes(shape, shapes) {
  const mapId = shape.meta.mindmap.mapId
  return Object.values(shapes).filter((s) => isMindNode(s) && s.meta.mindmap.mapId === mapId)
}

/**
 * Expand `targets` so any mind-map node carries its entire map, any grouped
 * item (or group) carries its whole group, and strip bound arrows that
 * follow their connected shapes automatically.
 */
export function expandMoveTargets(targets, shapes = {}) {
  const seen = new Set()
  const expanded = []
  const mapNodeIds = new Set()
  const counts = { mindmap: 0, group: 0 }
  let droppedBoundArrows = 0
  const add = (id, kind = null) => {
    if (seen.has(id)) return
    seen.add(id)
    expanded.push(id)
    if (kind) counts[kind] += 1
  }

  for (const id of targets) {
    const shape = shapes[id]
    if (addWholeGroup(id, targets, shapes, add)) continue
    if (isBoundArrow(shape)) {
      droppedBoundArrows += 1
      continue
    }
    if (isMindNode(shape)) {
      for (const n of mindmapNodes(shape, shapes)) {
        mapNodeIds.add(n.id)
        add(n.id, n.id !== id ? 'mindmap' : null)
      }
      continue
    }
    add(id)
  }

  if (!expanded.length && droppedBoundArrows > 0) {
    return { error: 'bound arrows follow the items they connect — move the connected items instead.' }
  }
  return { targets: expanded, expandedMindmapCount: counts.mindmap, mindmapNodeCount: mapNodeIds.size, expandedGroupCount: counts.group }
}

/** The targets and what goes along with them. A locked item in a frame that moves stays, so it is not one of them. */
function movingWith(targets, shapes) {
  const index = buildChildIndex(shapes)
  return new Set([...targets, ...targets.flatMap((id) => carriedBy(shapes, id, { index }).map((shape) => shape.id))])
}

/**
 * Resolve a spatial move (`side` and/or `anchor`) into a rigid `{ dx, dy }`
 * shift for `targets` using findLandingSpot collision avoidance. `targets` are
 * the items that move: a locked item stays, and its place is taken.
 */
export function planSpatialMove({ targets, shapes = {}, anchorId = null, side = null, viewport = null, deleted = new Set() }) {
  const covered = movingWith(targets, shapes)
  const movingRects = [...covered].map((id) => shapeRect(shapes[id])).filter(Boolean)
  const movingBounds = unionRects(movingRects)
  if (!movingBounds) return { error: 'could not measure the items to move.' }

  // The box of a group follows what is in it, so it does not take up its old place.
  const boxes = [...covered].flatMap((id) => getGroupAncestors(shapes, id))
  const excluded = [...covered, ...boxes, ...(deleted ? [...deleted] : [])]
  const taken = occupiedRects({ shapes }, excluded).filter((r) => !isArrow(shapes[r.id]))
  const anchor = anchorId && !covered.has(anchorId) ? normalizeRect(shapeRect(shapes[anchorId])) : null
  const spot = findLandingSpot({
    size: { w: movingBounds.w, h: movingBounds.h },
    occupied: taken,
    anchor,
    viewport,
    preferredSide: normalizeSide(side),
    gap: MOVE_GAP,
  })
  return {
    dx: Math.round(spot.x - movingBounds.x),
    dy: Math.round(spot.y - movingBounds.y),
    spot,
  }
}
