/**
 * Z-order helpers for the flat (non-nested) shape render model.
 *
 * Shapes — including frame and group members — paint as flat siblings ordered
 * by a single global zIndex. Frame children must always sit ABOVE their frame
 * (so they paint over the frame background), so any z-order op that moves a
 * frame must carry its children with it, keeping the frame just below its own
 * children. A group has no look of its own, but it moves as one: its members
 * travel with it the same way, keeping their order among themselves.
 */
import { buildChildIndex, getContainerDescendants, isContainer } from './groups.js'

/** Index of the shape with the smallest zIndex (strict `<` preserves insertion order on ties). */
function pickLowestZIndex(ready) {
  let best = 0
  let bestZ = ready[0].zIndex ?? 0
  for (let i = 1; i < ready.length; i += 1) {
    const z = ready[i].zIndex ?? 0
    if (z < bestZ) {
      bestZ = z
      best = i
    }
  }
  return best
}

/**
 * Every shape inside a frame or group (through nested ones), emitting each
 * container strictly before its descendants while keeping ready siblings in
 * ascending zIndex order.
 */
function orderedContainerContents(containerId, childIndex) {
  const out = []
  const seen = new Set([containerId])
  const ready = [...(childIndex.get(containerId) || [])]
  while (ready.length) {
    const idx = pickLowestZIndex(ready)
    const [next] = ready.splice(idx, 1)
    if (!next || seen.has(next.id)) continue
    seen.add(next.id)
    out.push(next.id)
    for (const child of childIndex.get(next.id) || []) {
      if (!seen.has(child.id)) ready.push(child)
    }
  }
  return out
}

/** Ids strictly inside any container that is itself listed in `ids`. */
function coveredBySelectedContainers(shapes, ids, childIndex) {
  const covered = new Set()
  for (const id of ids) {
    if (!isContainer(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id, childIndex)) {
      covered.add(child.id)
    }
  }
  return covered
}

/**
 * Expand a selection so that whenever a frame or group is included, what it
 * holds follows immediately after it (container first, then its contents in
 * parent-before-child zIndex order). Descendants passed before their selected
 * container are deferred to that container's block so a container never stacks
 * above its own child. Order is preserved and duplicates removed.
 */
export function withFrameDescendants(shapes, ids) {
  if (!Array.isArray(ids) || !ids.length) return []
  const map = shapes || {}
  const childIndex = buildChildIndex(map)
  const covered = coveredBySelectedContainers(map, ids, childIndex)
  const out = []
  const seen = new Set()
  const emit = (id) => {
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
    if (isContainer(map[id])) {
      for (const childId of orderedContainerContents(id, childIndex)) emit(childId)
    }
  }
  for (const id of ids) {
    if (!covered.has(id)) emit(id)
  }
  // Cycle fallback: ensure mutual-parent containers still emit.
  for (const id of ids) {
    if (!seen.has(id)) emit(id)
  }
  return out
}

/** Same expansion, named for frames and groups alike. */
export const withContainerDescendants = withFrameDescendants

export function maxPageZIndex(pageShapes) {
  return pageShapes.reduce((m, s) => Math.max(m, s.zIndex ?? 0), 0)
}
