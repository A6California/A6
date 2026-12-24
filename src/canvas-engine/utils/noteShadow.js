/**
 * Drop shadow on notes (stickies and cards) and documents.
 *
 * The style popover writes props.shadow. Missing or true means the shadow is
 * on. Only false turns it off — NoteShape and DocumentShape check `=== false`.
 * Em often sends "off" or "false"; those must become a real boolean or the
 * shadow stays on.
 */

const OFF = new Set(['false', 'off', 'no', 'none', '0'])
const ON = new Set(['true', 'on', 'yes', '1'])

/** Types that honor props.shadow. text-document is the adapter's read of a document. */
export function isShadowableShapeType(type) {
  return type === 'note' || type === 'document' || type === 'text-document'
}

/**
 * @param {unknown} value
 * @returns {boolean | undefined} undefined when this is not a shadow intent
 */
export function normalizeShadowProp(value) {
  if (value === true || value === false) return value
  if (value === 1) return true
  if (value === 0) return false
  if (typeof value !== 'string') return undefined
  const text = value.trim().toLowerCase()
  if (ON.has(text)) return true
  if (OFF.has(text)) return false
  return undefined
}

/** Omitted shadow means on. Only an explicit false is off. */
export function shadowIsOn(value) {
  if (value === undefined || value === null) return true
  const normalized = normalizeShadowProp(value)
  if (normalized === undefined) return true
  return normalized
}

const EXPORT_SHADOW_TYPES = new Set(['note', 'document', 'text', 'image', 'primitive', 'portal'])

/**
 * Whether PNG export should paint a drop shadow for this shape.
 * Notes and documents follow props.shadow. Other shadowed types always paint.
 */
export function shapeCastsExportShadow(shape) {
  if (!shape || !EXPORT_SHADOW_TYPES.has(shape.type)) return false
  if ((shape.type === 'note' || shape.type === 'document') && !shadowIsOn(shape.props?.shadow)) return false
  return true
}
