/**
 * Detect / parse the A6 shape clipboard envelope written by CanvasRoot
 * (`{ "__a6_shapes__": [...] }`). Leading/trailing whitespace is tolerated.
 */

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isNumberOrAbsent = (value) => value == null || Number.isFinite(value)

/** A copied shape: a named type, numbers for its box, and plain objects for props and meta. */
function isShapeLike(shape) {
  if (!isPlainObject(shape) || typeof shape.type !== 'string' || !/^[a-z][a-zA-Z0-9_-]{0,40}$/.test(shape.type)) return false
  if (![shape.x, shape.y, shape.w, shape.h, shape.rotation].every(isNumberOrAbsent)) return false
  return [shape.props, shape.meta].every((part) => part == null || isPlainObject(part))
}

/**
 * @param {unknown} text
 * @returns {{ __a6_shapes__: unknown[] } | null}
 */
export function parseA6ShapesPayload(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed || !trimmed.includes('__a6_shapes__')) return null
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object') return null
    if (!Array.isArray(parsed.__a6_shapes__)) return null
    // Any page can put this text on the clipboard, so only shape-like entries are taken.
    return { ...parsed, __a6_shapes__: parsed.__a6_shapes__.filter(isShapeLike) }
  } catch {
    return null
  }
}

/**
 * @param {unknown} text
 * @returns {boolean}
 */
export function isA6ShapesPayload(text) {
  return parseA6ShapesPayload(text) != null
}
