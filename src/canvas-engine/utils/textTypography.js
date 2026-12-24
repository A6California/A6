/**
 * Letter spacing and case for text shapes.
 *
 * Both are real props, so the words keep the case they were typed in and a
 * style's tracking survives editing. Shared by the canvas and SVG export so
 * the two always draw the same thing.
 */

const TRANSFORMS = new Set(['none', 'uppercase', 'lowercase', 'capitalize'])
const MAX_EM = 0.5

/**
 * `letterSpacing` as CSS. A number is em (−0.03 = 3% tighter). Strings
 * with em or px pass through. Anything else, or zero, draws nothing.
 * @param {unknown} value
 * @returns {string|undefined}
 */
export function letterSpacingCss(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value === 0) return undefined
    const em = Math.max(-MAX_EM, Math.min(MAX_EM, value))
    return `${Math.round(em * 1000) / 1000}em`
  }
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    if (v === 'normal') return undefined
    const m = /^(-?\d*\.?\d+)(em|px)$/.exec(v)
    if (m && Number(m[1]) !== 0) return `${Number(m[1])}${m[2]}`
  }
  return undefined
}

/**
 * `textTransform` as CSS, or undefined for none/unknown.
 * @param {unknown} value
 * @returns {string|undefined}
 */
export function textTransformCss(value) {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  return TRANSFORMS.has(v) && v !== 'none' ? v : undefined
}
