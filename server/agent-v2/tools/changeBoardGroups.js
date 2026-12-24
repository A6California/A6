/**
 * change_board's group and ungroup ops: a group is a board item of its own
 * (type "group", props.label) whose members carry it as parentId. Grouped
 * items move together; ungroup hands them back to the group's own parent.
 *
 * Kept out of changeBoard.js so each op stays small. Every function reads
 * and adds to the compile state `s` that changeBoard.js keeps for a list.
 */

import { heldByLock } from '../../../src/canvas-engine/core/boardLocks.js'
import { unionRects } from './placement/geometry.js'
import { containerDescendants, outermostGroupOf } from './placement/movePlacement.js'

const LABEL_CHARS = 60

const isMindNode = (shape) => shape?.type === 'mindnode' && Boolean(shape.meta?.mindmap?.mapId)
const isBoundArrow = (shape) => shape?.type === 'arrow' && Boolean(shape.props?.startBinding || shape.props?.endBinding)
const boundEnd = (binding) => binding?.shapeId || binding?.boundShapeId || (typeof binding === 'string' ? binding : null)
const quoted = (ids) => ids.map((id) => `"${id}"`).join(', ')
const finite = (value) => typeof value === 'number' && Number.isFinite(value)

/** Groups made in this call: id → { operation, members, arrows }; and the new items each holds. */
function groupBook(s) {
  if (!s.newGroups) s.newGroups = new Map()
  return s.newGroups
}

/** Every node of the mind-map a node belongs to, leaving out what this call deletes. */
function wholeMindmap(s, shape) {
  const mapId = shape.meta.mindmap.mapId
  return Object.values(s.shapes).filter((other) => isMindNode(other) && other.meta.mindmap.mapId === mapId && !s.deleted.has(other.id)).map((other) => other.id)
}

/**
 * What one asked id brings into a group: its outermost group, its whole
 * mind-map, itself, or nothing (a bound arrow). `within`: the group the new
 * one goes inside, so its items are not lifted to it.
 */
function membersFor(s, id, within = null) {
  const shape = s.shapes[id]
  if (isBoundArrow(shape)) return []
  const outer = within ? null : outermostGroupOf(id, s.shapes)
  if (outer) return [outer]
  return isMindNode(shape) ? wholeMindmap(s, shape) : [id]
}

/** True when an item already sits inside another of the members (it comes with that one). */
function insideAnother(s, id, members) {
  let parentId = s.shapes[id]?.parentId
  const seen = new Set([id])
  while (parentId && !seen.has(parentId)) {
    if (members.has(parentId)) return true
    seen.add(parentId)
    parentId = s.shapes[parentId]?.parentId
  }
  return false
}

/** The group every id sits in directly, when they all share one; else null. */
function sameGroupParent(s, ids) {
  const parents = new Set(ids.filter((id) => !isBoundArrow(s.shapes[id])).map((id) => s.shapes[id]?.parentId ?? null))
  const [only] = parents
  return parents.size === 1 && only && s.typeOf(only) === 'group' ? only : null
}

/**
 * The items a group holds directly: whole mind-maps and groups, none inside
 * another. Items that all sit in one group make a group inside it.
 */
function topLevelMembers(s, ids) {
  const within = sameGroupParent(s, ids)
  const members = new Set(ids.flatMap((id) => membersFor(s, id, within)))
  return [...members].filter((id) => !insideAnother(s, id, members))
}

/** Where a member sits now: on the board, or in a frame this call puts it in. */
function parentOf(s, id) {
  if (s.shapes[id]) return s.shapes[id].parentId ?? null
  return s.created.find((item) => item.id === id)?.into ?? null
}

/** The parent every member shares, else the board itself (null). */
function sharedParent(s, members) {
  const parents = new Set(members.map((id) => parentOf(s, id)))
  return parents.size === 1 ? [...parents][0] : null
}

/** Arrows joining two items of the group (both ends inside it), not already inside it. */
function innerArrows(s, members) {
  const inside = containerDescendants(members, s.shapes)
  for (const id of members) for (const kid of groupBook(s).get(id)?.members || []) inside.add(kid)
  const joins = (from, to) => inside.has(from) && inside.has(to)
  const onBoard = Object.values(s.shapes)
    .filter((shape) => shape?.type === 'arrow' && !inside.has(shape.id) && !s.deleted.has(shape.id))
    .filter((shape) => joins(boundEnd(shape.props?.startBinding), boundEnd(shape.props?.endBinding)))
    .map((shape) => shape.id)
  const made = s.created.filter((item) => item.type === 'arrow' && !s.deleted.has(item.id) && joins(item.from, item.to)).map((item) => item.id)
  return [...onBoard, ...made]
}

/** The planned size of an item this call makes, from the placing queues. */
function plannedSizeOf(s, id) {
  const queued = [...s.unplaced, ...s.handPlaced, ...s.createdFrames.values(), ...[...s.intoFrame.values()].flat()]
  const entry = queued.find((item) => (item.id ?? item.operation?.params?.config?.id) === id)
  return entry?.size ?? null
}

/** An item made in this call, where the list has placed it so far; null while unplaced. */
function plannedRect(s, id) {
  const create = s.operations.find((op) => op.actionType === 'create' && op.params?.config?.id === id)
  const config = create?.params?.config
  if (!config || !finite(config.x) || !finite(config.y)) return null
  const size = plannedSizeOf(s, id) || {}
  const w = finite(config.w) ? config.w : size.w
  const h = finite(config.h) ? config.h : size.h
  return finite(w) && finite(h) && w > 0 && h > 0 ? { x: config.x, y: config.y, w, h } : null
}

/** The rect of a member: as it sits on the board, or as planned. Arrows do not shape a group. */
function memberRect(s, id) {
  const shape = s.shapes[id]
  if (shape?.type === 'arrow' || s.createdTypes.get(id) === 'arrow') return null
  if (!shape) return plannedRect(s, id)
  const w = shape.w ?? shape.width
  const h = shape.h ?? shape.height
  return finite(shape.x) && finite(shape.y) && w > 0 && h > 0 ? { x: shape.x, y: shape.y, w, h } : null
}

/** The tight box around the members, rounded; null when none can be measured. */
function membersBox(s, members) {
  const box = unionRects(members.map((id) => memberRect(s, id)).filter(Boolean))
  return box ? { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) } : null
}

/** The group's short name, or nothing. */
function labelOf(change) {
  const words = [change.label, change.title, change.text].find((value) => typeof value === 'string' && value.trim())
  return words ? words.replace(/\s+/g, ' ').trim().slice(0, LABEL_CHARS) : ''
}

/** Copy-on-write: the board as later changes in this call see it, the group and its members' new parent included. */
function recordGroup(s, group, kids) {
  const next = { ...s.shapes, [group.id]: group }
  for (const id of kids) if (s.shapes[id]) next[id] = { ...s.shapes[id], parentId: group.id }
  s.shapes = next
}

/** The members a group change names, the locked ones apart, or null after naming the problem. */
function groupMembersOf(s, change, n, what, asked) {
  if (asked.length < 2) {
    s.problem(n, what, 'group needs "ids": 2 or more items (ids, or refs made earlier in this call).')
    return null
  }
  const before = s.problems.length
  const ids = s.resolveAll(asked, n, what)
  if (s.problems.length > before) return null
  const members = topLevelMembers(s, ids)
  const locked = members.filter((id) => heldByLock(s.shapes, id))
  if (members.length - locked.length >= 2) return { members: members.filter((id) => !locked.includes(id)), locked }
  if (locked.length) {
    s.problem(n, what, `${quoted(locked)} ${locked.length === 1 ? 'is' : 'are'} locked, so too few are left.`)
    return null
  }
  const one = members[0]
  s.problem(n, what, one && s.typeOf(one) === 'group'
    ? `those items are already together in group "${one}". Give items from outside it too, or use ungroup.`
    : 'group needs 2 or more items to hold; bound arrows come along with the items they join.')
  return null
}

/**
 * group: one new group item around 2 or more items. A mind-map node brings
 * its whole map, an item already in a group brings that group (it nests),
 * and arrows joining two members come along. The group sits where all its
 * members sat (a shared frame), or on the board.
 */
export function compileGroup(s, change, n, what, asked) {
  const named = groupMembersOf(s, change, n, what, asked)
  if (!named) return
  const { members, locked } = named
  const id = s.newId()
  const ref = change.ref != null && change.ref !== '' ? String(change.ref) : null
  if (ref) s.refs.set(ref, id)
  const parentId = sharedParent(s, members)
  const label = labelOf(change)
  const kids = [...members, ...innerArrows(s, members)]
  const box = membersBox(s, members) || { x: 0, y: 0, w: 0, h: 0 }
  const operation = { id: `change-${n}`, actionType: 'create', params: { type: 'group', config: groupConfig(id, box, parentId, label) } }
  s.emit(operation, n, what)
  // The locked ones are sent too: the board leaves them where they are and says so.
  for (const kid of [...kids, ...locked]) s.emit({ id: `change-${n}-${kid}`, actionType: 'update', params: { id: kid, config: { parentId: id } } }, n, `put "${kid}" in group "${ref || id}"`)
  s.createdIds.add(id)
  s.createdTypes.set(id, 'group')
  groupBook(s).set(id, { operation, members: kids.filter((kid) => !s.shapes[kid]) })
  recordGroup(s, { id, type: 'group', parentId, ...box, props: label ? { label } : {} }, kids)
  s.created.push(createdEntry(id, ref, members, parentId))
  s.counts.group = (s.counts.group || 0) + 1
}

/** The create config of a new group: its id, box, parent and label. */
function groupConfig(id, box, parentId, label) {
  return { id, ...box, ...(parentId ? { parentId } : {}), ...(label ? { label } : {}) }
}

/** The answer's line for a new group: its id, ref, members and the frame it sits in. */
function createdEntry(id, ref, members, parentId) {
  return { id, type: 'group', ...(ref ? { ref } : {}), members, ...(parentId ? { into: parentId } : {}) }
}

/** The group an ungroup id names: itself when it is a group, else the outermost group it sits in. */
function groupNamed(s, id) {
  if (s.typeOf(id) === 'group' || s.shapes[id]?.type === 'group') return id
  return outermostGroupOf(id, s.shapes)
}

/** The groups an ungroup change names, or null after naming the problem. */
function groupsToDissolve(s, change, n, what, asked) {
  if (!asked.length) {
    s.problem(n, what, 'ungroup needs "ids": groups, or items inside the groups to take apart.')
    return null
  }
  const before = s.problems.length
  const ids = s.resolveAll(asked, n, what)
  const loose = ids.filter((id) => !groupNamed(s, id))
  if (loose.length) s.problem(n, what, `${quoted(loose)} ${loose.length === 1 ? 'is not a group and is not in one' : 'are not groups and are not in one'}.`)
  if (s.problems.length > before) return null
  return [...new Set(ids.map((id) => groupNamed(s, id)))]
}

/** The items a group holds directly, on the board or made in this call. */
function directKids(s, groupId) {
  const onBoard = Object.values(s.shapes).filter((shape) => shape?.parentId === groupId).map((shape) => shape.id)
  const made = groupBook(s).get(groupId)?.members || []
  return [...new Set([...onBoard, ...made])].filter((id) => !s.deleted.has(id))
}

/** Hands a group's items to its parent (or the board), then removes the empty group. */
function dissolve(s, groupId, n, what) {
  const parentId = s.shapes[groupId]?.parentId ?? null
  const kids = directKids(s, groupId)
  const remove = { id: `change-${n}-${groupId}`, actionType: 'manipulate', params: { operation: 'delete', targets: [groupId] } }
  // A locked group stays whole, and so does a group in one: the board leaves it alone and says so.
  if (heldByLock(s.shapes, groupId)) return s.emit(remove, n, what)
  // A locked item is left where it is; it comes free when the group goes.
  const leaving = kids.filter((id) => !heldByLock(s.shapes, id))
  // A style edit takes parentId null (out onto the board) as well as a frame or group id.
  if (leaving.length) s.emit({ id: `change-${n}-${groupId}-out`, actionType: 'manipulate', params: { operation: 'style', targets: leaving, params: { parentId } } }, n, what)
  s.emit(remove, n, `remove the empty group "${groupId}"`)
  s.deleted.add(groupId)
  s.deletedAt.set(groupId, n)
  const { [groupId]: _gone, ...rest } = s.shapes
  for (const id of kids) if (rest[id]) rest[id] = { ...rest[id], parentId }
  s.shapes = rest
  s.counts.ungroup = (s.counts.ungroup || 0) + 1
}

/** ungroup: each named group lets go of its items (they keep their places), then goes. */
export function compileUngroup(s, change, n, what, asked) {
  const groups = groupsToDissolve(s, change, n, what, asked)
  if (!groups) return
  for (const groupId of groups) dissolve(s, groupId, n, what)
}

/**
 * After the placing passes: a group made in this call around new items is
 * fitted to where they were placed, so it hugs them on the board.
 */
export function fitNewGroups(s) {
  for (const [groupId, made] of groupBook(s)) {
    if (!made.members.length || s.deleted.has(groupId)) continue
    const members = [...new Set([...directKids(s, groupId), ...made.members])]
    const box = membersBox(s, members)
    if (box) Object.assign(made.operation.params.config, box)
  }
}
