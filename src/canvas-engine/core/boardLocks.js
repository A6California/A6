/**
 * What a lock means for a step of Em's: she leaves a locked item alone, as the
 * person's own tools do. `lockStops` says which steps that covers.
 *
 * - A locked target is skipped, and the step does the rest.
 * - A new item cannot take the place of a locked one by reusing its id.
 * - A locked group is left alone as a whole: an item in it counts as locked
 *   too, so a step that names the group or an item in it does nothing to them.
 * - A group that is not locked moves as one: a locked item in it goes along
 *   when the group moves, as it does when the person drags the group. Deleting
 *   the group leaves the locked item on the board.
 *
 * When a frame moves, what is inside does what it does when the person drags
 * the frame (carriedBy):
 * - A locked item stays where it is.
 * - A locked frame stays, and the items in it that are not locked go along.
 * - A locked group goes along: the items in it move, and its box follows them.
 *   Only an item in it that is locked itself stays.
 * - An auto-layout frame places its own items, so they go where it goes,
 *   locked or not.
 * When a frame is deleted, a locked item, frame or group in it stays on the
 * board with all it holds.
 */
import { flowOrder } from '../layout/flowLayout.js'
import { buildChildIndex, getContainerDescendants, getGroupAncestors, isContainer, isGroup } from './groups.js'

/** The board says `locked`; an item read back from the window says `isLocked` (boardRead.js). */
export const isLocked = (shape) => Boolean(shape?.locked || shape?.isLocked)

/** The locked group this item is in, the innermost one, or null. A frame on the way ends the search: it is a place, not a group. */
export const lockedGroupOf = (shapes, id) => getGroupAncestors(shapes, id).find((above) => isLocked(shapes[above])) ?? null

/** Does a lock hold this item: its own, or the one on a group it is in? */
export const heldByLock = (shapes, id) => isLocked(shapes[id]) || lockedGroupOf(shapes, id) !== null

/**
 * Does a lock stop this step for a locked item? The one place that decides.
 * `operation` is the step's plain name (boardSteps.stepName). A lock stops
 * every change: place, size, parent, words, look and stacking, as it does for
 * the person. Only `render` goes through: it draws a diagram again from the
 * source it already has, and sets nothing.
 */
export const lockStops = (operation) => operation !== 'render'

/** What a step answers when the locks left it nothing to do. */
export const lockedError = (locked) => `Locked, so left alone: ${locked.join(', ')}`

/** Why a create may not reuse this id, or null: it would replace an item that a lock holds. */
export function lockedIdRefusal(shapes, id) {
  if (!heldByLock(shapes, id)) return null
  const why = isLocked(shapes[id]) ? 'on the board and locked' : `in the locked group "${lockedGroupOf(shapes, id)}"`
  return `"${id}" is ${why}, so a new item cannot replace it. Create it with another id.`
}

/** The items an auto-layout frame places itself, locked ones too. None for any other item. */
const laidOutBy = (host, kids) => new Set((flowOrder([host, ...kids], host.id) || []).map((kid) => kid.id))

/**
 * What goes along when a frame or group moves, through nested ones: the rules
 * at the top of this file. `skip` holds the items that move on their own, and
 * are left out with what they hold.
 */
export function carriedBy(shapes, hostId, { index = buildChildIndex(shapes), skip = new Set() } = {}) {
  const carried = []
  const seen = new Set([hostId])
  // `goes`: the host moves. `whole`: all it holds goes with it.
  const walk = (host, goes, whole) => {
    const kids = index.get(host.id) || []
    const laidOut = laidOutBy(host, kids)
    for (const kid of kids) {
      if (seen.has(kid.id) || skip.has(kid.id)) continue
      seen.add(kid.id)
      const comes = laidOut.has(kid.id) ? goes : whole || !isLocked(kid)
      if (comes) carried.push(kid)
      walk(kid, comes, comes && (whole || isGroup(kid) || isLocked(kid)))
    }
  }
  if (shapes[hostId]) walk(shapes[hostId], true, isGroup(shapes[hostId]))
  return carried
}

/** The ids a moved target of these kinds takes along. */
function takenAlong(shapes, hosts) {
  const index = buildChildIndex(shapes)
  return new Set(hosts.flatMap((host) => carriedBy(shapes, host, { index }).map((shape) => shape.id)))
}

/**
 * A step's targets as the ones it may touch and the locked ones it leaves
 * alone. `moves`: the step moves items, so a target may take a locked one
 * along. One that goes with its group is free, as a part of it. One that goes
 * with its frame is in neither list: the frame brings it.
 */
export function splitLocked(shapes, targets, { moves }) {
  const held = new Set(targets.filter((id) => heldByLock(shapes, id)))
  if (!held.size) return { free: targets, locked: [] }
  const hosts = moves ? targets.filter((id) => !held.has(id) && isContainer(shapes[id])) : []
  const withGroup = takenAlong(shapes, hosts.filter((id) => isGroup(shapes[id])))
  const withFrame = takenAlong(shapes, hosts.filter((id) => !isGroup(shapes[id])))
  return {
    free: targets.filter((id) => !held.has(id) || withGroup.has(id)),
    locked: [...held].filter((id) => !withGroup.has(id) && !withFrame.has(id)),
  }
}

/** The locked items that stay on the board when what holds them goes: each with the parent it had. */
export function lockedLeftFree(shapes, goingIds) {
  const going = new Set(goingIds)
  return Object.values(shapes)
    .filter((shape) => isLocked(shape) && going.has(shape.parentId) && !going.has(shape.id))
    .map(({ id, parentId }) => ({ id, parentId }))
}

/** The shapes with every locked item inside a container that is about to go set free on the page. */
export function lockedSetFree(shapes, goingIds) {
  const freed = lockedLeftFree(shapes, goingIds)
  if (!freed.length) return shapes
  return { ...shapes, ...Object.fromEntries(freed.map(({ id }) => [id, { ...shapes[id], parentId: null }])) }
}

/** The locked items that stayed on the board when what held them was deleted. */
const leftByDelete = (before, after, deletedIds = []) => lockedLeftFree(before, deletedIds).map(({ id }) => id).filter((id) => after[id])

const movedPlace = (before, after, id) => Boolean(before[id] && after[id]) && (before[id].x !== after[id].x || before[id].y !== after[id].y)

/** The locked items inside `movedIds` that stayed where they were when what holds them moved. */
function leftByMove(before, after, movedIds = []) {
  const movers = movedIds.filter((id) => movedPlace(before, after, id))
  if (!movers.length) return []
  const index = buildChildIndex(before)
  return movers.flatMap((id) => getContainerDescendants(before, id, index))
    .filter((shape) => isLocked(shape) && after[shape.id] && !movedPlace(before, after, shape.id))
    .map((shape) => shape.id)
}

/** The locked items a step left behind inside the frames and groups it moved or deleted. */
export function lockedLeftInside(before, after, result) {
  if (before === after) return []
  return [
    ...leftByDelete(before, after, result.deletedIds),
    ...leftByMove(before, after, [...(result.manipulatedIds || []), ...(result.updatedIds || [])]),
  ]
}
