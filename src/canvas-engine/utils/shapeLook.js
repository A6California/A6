/**
 * Look settings the style bar and menus write.
 * Notes use verticalAlign top | middle | bottom and textAlign left | center | right.
 * Shapes keep color as the fill. Outline color is stroke. Dash is solid | dashed | dotted.
 * Image rotation is degrees on the shape, not a paint prop.
 */

export function normalizeVerticalAlign(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'top' || text === 'start') return 'top'
  if (text === 'middle' || text === 'center') return 'middle'
  if (text === 'bottom' || text === 'end') return 'bottom'
  return undefined
}

export function normalizeTextAlign(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'left' || text === 'start') return 'left'
  if (text === 'center' || text === 'middle') return 'center'
  if (text === 'right' || text === 'end') return 'right'
  return undefined
}

export function normalizeDash(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === 'solid') return 'solid'
  if (text === 'dashed' || text === 'dash') return 'dashed'
  if (text === 'dotted' || text === 'dot' || text === 'dots') return 'dotted'
  return undefined
}

export function normalizeBool(value) {
  if (value === true || value === false) return value
  if (value === 1) return true
  if (value === 0) return false
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  if (text === 'true' || text === 'on' || text === 'yes') return true
  if (text === 'false' || text === 'off' || text === 'no') return false
  return undefined
}

/** 0–1. A number from 2 to 100 is a percent, matching the style bar. */
export function normalizeOpacity(value) {
  // Not given is not set. Number('') is 0, which made new shapes invisible.
  if (value == null || (typeof value === 'string' && !value.trim())) return undefined
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n)) return undefined
  const unit = n > 1 && n <= 100 ? n / 100 : n
  if (unit < 0 || unit > 1) return undefined
  return Math.round(unit * 1000) / 1000
}

/** Degrees, wrapped to 0–359. */
export function normalizeRotation(value) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  if (!Number.isFinite(n)) return undefined
  return ((n % 360) + 360) % 360
}

export function isDocumentType(type) {
  return type === 'document' || type === 'text-document'
}
