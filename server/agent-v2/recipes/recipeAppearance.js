/**
 * How a recipe's delivery looks: size, document colour, shadow, and whether it
 * comes in a frame or as one document. Stored on `output.appearance`.
 *
 * Every field is optional. A field that is left out keeps the template default
 * on create and leaves the shape as it is on an in-place update.
 */

export const APPEARANCE_LIMITS = { minW: 240, maxW: 2400, minH: 160, maxH: 2400 }

const APPEARANCE_KEYS = new Set(['w', 'h', 'background', 'shadow', 'frame'])
const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/**
 * @param {unknown} input
 * @param {string[]} warnings  receives a line for each value that was not kept as given
 * @returns {{ w?: number, h?: number, background?: string, shadow?: boolean, frame?: boolean } | undefined}
 */
export function normalizeRecipeAppearance(input, warnings = []) {
  if (input == null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) {
    warnings.push('output.appearance must be an object; not kept.')
    return undefined
  }
  warnUnknownKeys(input, APPEARANCE_KEYS, 'output.appearance', warnings)
  const appearance = {
    ...sizeField(input, 'w', APPEARANCE_LIMITS.minW, APPEARANCE_LIMITS.maxW, warnings),
    ...sizeField(input, 'h', APPEARANCE_LIMITS.minH, APPEARANCE_LIMITS.maxH, warnings),
    ...backgroundField(input.background, warnings),
    ...flagField(input, 'shadow', warnings),
    ...flagField(input, 'frame', warnings),
  }
  return Object.keys(appearance).length ? appearance : undefined
}

/** Add a warning for every key of `value` that is not in `known`. */
export function warnUnknownKeys(value, known, path, warnings) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const key of Object.keys(value)) {
    if (!known.has(key)) warnings.push(`Not kept: ${path ? `${path}.` : ''}${key} is not a recipe field.`)
  }
}

function sizeField(input, key, min, max, warnings) {
  if (input[key] == null) return {}
  const num = Math.round(Number(input[key]))
  if (!Number.isFinite(num)) {
    warnings.push(`output.appearance.${key} must be a number of pixels; not kept.`)
    return {}
  }
  const clamped = Math.min(max, Math.max(min, num))
  if (clamped !== num) warnings.push(`output.appearance.${key} ${num} is outside ${min}-${max}; using ${clamped}.`)
  return { [key]: clamped }
}

function backgroundField(value, warnings) {
  if (value == null || value === '') return {}
  const colour = String(value).trim()
  if (!HEX_COLOUR.test(colour)) {
    warnings.push(`output.appearance.background must be a hex colour such as #FAE4E0; "${colour.slice(0, 40)}" not kept.`)
    return {}
  }
  return { background: colour }
}

function flagField(input, key, warnings) {
  const value = input[key]
  if (value == null) return {}
  if (value === true || value === 'on') return { [key]: true }
  if (value === false || value === 'off') return { [key]: false }
  warnings.push(`output.appearance.${key} must be true or false; not kept.`)
  return {}
}
