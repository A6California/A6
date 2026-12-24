/**
 * change_board's duplicate op: a copy of items already on the board, any
 * type (a photo, a note, a document, a frame or group with what it holds).
 * The board makes each copy from the item itself, so nothing is lost on the
 * way (a picture's bytes, a card's rich text). This file only decides the
 * copy's id and where it goes, the way a create is placed: beside the
 * original unless the change says beside, side, into or x,y.
 *
 * Kept out of changeBoard.js so each op stays small. Every function reads
 * and adds to the compile state `s` that changeBoard.js keeps for a list.
 */

import { isLocked } from '../../../src/canvas-engine/core/boardLocks.js'
import { resolveCanvasImageUrl } from '../capabilities/imageGen.js'
import { containerDescendants } from './placement/movePlacement.js'

const HOST_TYPES = new Set(['frame', 'group'])
const boundEnd = (binding) => binding?.shapeId || binding?.boundShapeId || (typeof binding === 'string' ? binding : null)
const finite = (value) => typeof value === 'number' && Number.isFinite(value)

/** Why an item cannot be copied, or null. */
function cannotCopy(s, id) {
  const shape = s.shapes[id]
  if (!shape) return `"${id}" is new in this call; duplicate copies items already on the board, so make another with create instead.`
  if (shape.type === 'arrow' || shape.type === 'line') return `"${id}" is an arrow; it follows the items it joins, so draw another with connect.`
  if (shape.type === 'mindnode') return `"${id}" is a mind-map node; a node cannot be copied on its own.`
  if (shape.type === 'image' && !resolveCanvasImageUrl({ shapes: s.shapes, imageSources: s.imageSources }, id)) {
    return `"${id}" is a picture with no source A6 can copy.`
  }
  return null
}

/** True when an item sits inside another of the ids: it comes with that one. */
function insideAnother(s, id, ids) {
  const seen = new Set([id])
  let parentId = s.shapes[id]?.parentId
  while (parentId && !seen.has(parentId)) {
    if (ids.has(parentId)) return true
    seen.add(parentId)
    parentId = s.shapes[parentId]?.parentId
  }
  return false
}

/** The items to copy, outermost first; null after naming every one that cannot be. */
function copyRoots(s, change, n, what, asked) {
  const ids = s.resolveAll(asked, n, what)
  if (ids.length < asked.length) return null
  const problems = ids.map((id) => cannotCopy(s, id)).filter(Boolean)
  for (const problem of problems) s.problem(n, what, problem)
  if (problems.length) return null
  const set = new Set(ids)
  return ids.filter((id) => !insideAnother(s, id, set))
}

/** Where the copies go: what the change says, else beside the first original. */
function copyPlace(s, change, n, what, roots) {
  const place = s.createPlace(change, n, what)
  if (place.beside || place.into || place.placed) return place
  return { ...place, beside: roots[0] }
}

/** One copy's create step: the board copies `copyOf` to this id, size and place. */
function copyStep(s, n, k, source, id, extra = {}) {
  const operation = {
    id: `change-${n}-copy-${k}`,
    actionType: 'create',
    params: { type: source.type, config: { id, copyOf: source.id, w: source.w, h: source.h, ...extra } },
  }
  s.createdIds.add(id)
  s.createdTypes.set(id, source.type)
  if (isLocked(source)) s.lockedCopies.add(id)
  return operation
}

/** Gives a top-level copy its place, the way a create's is given. */
function queueCopy(s, change, operation, source, place) {
  const config = operation.params.config
  const size = { w: source.w ?? 200, h: source.h ?? 200 }
  if (place.placed) Object.assign(config, { x: change.x, y: change.y })
  if (place.into) config.parentId = place.into
  const entry = { operation, size, beside: place.beside, side: place.side }
  // A later change may put items into a copied frame: it is sized and placed as a new one.
  if (HOST_TYPES.has(source.type)) s.createdFrames.set(config.id, { ...entry, sized: true, placed: place.placed })
  if (place.into && !place.placed) s.addToFrame(place.into, { id: config.id, size, operation })
  else if (!place.placed && !place.into) s.unplaced.push(entry)
  else if (!place.into) s.handPlaced.push(entry)
}

/** An arrow inside a copied frame comes along when both its ends do: bound to their copies. */
function copiedArrowEnds(shape, newIds) {
  const ends = [boundEnd(shape.props?.startBinding), boundEnd(shape.props?.endBinding)]
  if (ends.some((end) => !end || !newIds.has(end))) return null
  return Object.fromEntries(ends.map((end) => [end, newIds.get(end)]))
}

/** The items a copied frame or group holds, copied inside the new one. Notes what stays behind. */
function copyContents(s, n, root, rootOperation, newIds) {
  if (!HOST_TYPES.has(s.shapes[root]?.type)) return
  const inside = [...containerDescendants([root], s.shapes)].filter((id) => id !== root && s.shapes[id] && !s.deleted.has(id))
  const items = inside.filter((id) => !['arrow', 'line'].includes(s.shapes[id].type))
  const arrows = inside.filter((id) => s.shapes[id].type === 'arrow')
  const skipped = items.filter((id) => s.shapes[id].type === 'mindnode')
  for (const id of items) if (!skipped.includes(id)) newIds.set(id, s.newId())
  const steps = [...items.filter((id) => newIds.has(id)), ...arrows]
  for (const id of steps) {
    const source = s.shapes[id]
    const ends = source.type === 'arrow' ? copiedArrowEnds(source, newIds) : null
    if (source.type === 'arrow' && !ends) continue
    if (source.type === 'arrow') newIds.set(id, s.newId())
    const operation = copyStep(s, n, `${root}-${id}`, source, newIds.get(id), { parentId: newIds.get(source.parentId), ...(ends ? { copyEnds: ends } : {}) })
    s.emit(operation, n, `copy "${id}" inside the copy of "${root}"`)
    s.copiedContents.push({ config: operation.params.config, source, rootSource: s.shapes[root], rootConfig: rootOperation.params.config })
  }
  if (skipped.length) s.notes.push(`The mind-map in "${root}" was not copied with it; a mind-map is copied as a whole map, not node by node.`)
}

/**
 * duplicate: ids of items on the board, copied whole. Optional beside, side,
 * into or x,y say where the copies go, as on create; ref names a single copy.
 */
export function compileDuplicate(s, change, n, what, asked) {
  if (!asked.length) {
    s.problem(n, what, 'duplicate needs "id" or "ids" of the items to copy.')
    return
  }
  const roots = copyRoots(s, change, n, what, asked)
  if (!roots) return
  const place = copyPlace(s, change, n, what, roots)
  const newIds = new Map()
  roots.forEach((root, k) => {
    const source = s.shapes[root]
    const id = s.newId()
    newIds.set(root, id)
    if (change.ref && roots.length === 1) s.refs.set(String(change.ref), id)
    const operation = copyStep(s, n, k + 1, source, id)
    s.emit(operation, n, `duplicate "${root}"`)
    queueCopy(s, change, operation, source, place)
    s.created.push({ id, type: source.type, copyOf: root, ...(change.ref && roots.length === 1 ? { ref: String(change.ref) } : {}), ...(place.into ? { into: place.into } : {}) })
    copyContents(s, n, root, operation, newIds)
  })
  s.counts.duplicate = (s.counts.duplicate || 0) + roots.length
}

/**
 * After the placing passes: what a copied frame or group holds keeps its place
 * inside it, moved by as much as the copy moved from the original.
 */
export function placeCopiedContents(s) {
  for (const { config, source, rootSource, rootConfig } of s.copiedContents) {
    const dx = (finite(rootConfig.x) ? rootConfig.x : rootSource.x ?? 0) - (rootSource.x ?? 0)
    const dy = (finite(rootConfig.y) ? rootConfig.y : rootSource.y ?? 0) - (rootSource.y ?? 0)
    config.x = (source.x ?? 0) + dx
    config.y = (source.y ?? 0) + dy
  }
}
