/**
 * A copy of a shape as plain shape data: what paste, duplicate and Em's
 * change_board copy put on the board. Board core: no store and no page.
 * Moved unchanged from utils/pasteShapeCopies.js.
 */

function cloneData(value) {
  if (!value || typeof value !== 'object') return {}
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return { ...value }
  }
}

export function copyData(source, dx, dy) {
  const shapeData = {
    type: source.type,
    x: source.x + dx,
    y: source.y + dy,
    w: source.w,
    h: source.h,
    rotation: source.rotation,
    locked: source.locked,
    // Deep-clone props/meta so editing the copy (or remapping bindings) won't mutate the source.
    props: cloneData(source.props),
    meta: cloneData(source.meta),
    parentId: null,
  }
  delete shapeData.meta.gridAddress
  return shapeData
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)

function lookupMappedId(lookup, id) {
  if (!id || !lookup) return null
  return lookup instanceof Map ? (lookup.get(id) ?? null) : (lookup[id] ?? null)
}

function cloneBinding(binding) {
  if (!binding || typeof binding !== 'object') return binding
  return {
    ...binding,
    ...(binding.anchor && typeof binding.anchor === 'object' ? { anchor: { ...binding.anchor } } : {}),
  }
}

/** An arrow copy's end bound to the copy of the item it joined, when `ends` names one. */
export function rebind(binding, ends) {
  if (!binding) return binding
  const id = typeof binding === 'string' ? binding : (binding.shapeId || binding.boundShapeId || null)
  const next = lookupMappedId(ends, id)
  if (!next) return cloneBinding(binding)
  if (typeof binding === 'string') return { shapeId: next }
  const cloned = cloneBinding(binding)
  if (cloned.shapeId !== undefined || cloned.boundShapeId === undefined) cloned.shapeId = next
  if (cloned.boundShapeId !== undefined) cloned.boundShapeId = next
  return cloned
}

/**
 * One copy of `source` as shape data for addShape, at the id, place and frame
 * Em's change_board duplicate chose (place.x/y default to the original's).
 * `place.copyEnds` maps an arrow's old ends to their copies.
 * @param {object} source the live shape
 * @param {{ id?: string, x?: number, y?: number, parentId?: string|null, copyEnds?: Record<string, string> }} [place]
 */
export function placedShapeCopy(source, place = {}) {
  const data = copyData(source, 0, 0)
  if (place.id) data.id = place.id
  if (finite(place.x)) data.x = place.x
  if (finite(place.y)) data.y = place.y
  data.parentId = place.parentId ?? null
  if (source.type === 'arrow' && place.copyEnds) {
    data.props.startBinding = rebind(data.props.startBinding, place.copyEnds)
    data.props.endBinding = rebind(data.props.endBinding, place.copyEnds)
  }
  return data
}
