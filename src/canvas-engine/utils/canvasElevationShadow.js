/**
 * Elevation for native canvas “cards” (notes, documents, matte images).
 *
 * One soft drop shadow, pushed down and pulled in by a negative spread so
 * `offsetY - spread >= blur`: no blur shows above the top edge, so light cards
 * keep a crisp top on a light canvas.
 *
 * The CSS tokens --shadow-canvas-note / --nce-canvas-shape-shadow(-editing)
 * must equal the neutral output of canvasCardShadow(); a unit test checks it.
 */

export const CANVAS_CARD_SHADOW = Object.freeze({
  offsetY: 12,
  blur: 24,
  spread: -12,
  alpha: 0.22,
})

export const CANVAS_CARD_SHADOW_EDITING = Object.freeze({
  offsetY: 16,
  blur: 30,
  spread: -14,
  alpha: 0.26,
})

const NEUTRAL_RGB = [0, 0, 0]

function shadowRgb(bgHex) {
  if (!bgHex || !/^#[0-9a-f]{6}$/i.test(bgHex)) return NEUTRAL_RGB
  const r = parseInt(bgHex.slice(1, 3), 16)
  const g = parseInt(bgHex.slice(3, 5), 16)
  const b = parseInt(bgHex.slice(5, 7), 16)
  return [Math.round(r * 0.24), Math.round(g * 0.30), Math.round(b * 0.33)]
}

export function canvasCardShadow(bgHex, spec = CANVAS_CARD_SHADOW) {
  const [r, g, b] = shadowRgb(bgHex)
  return `0 ${spec.offsetY}px ${spec.blur}px ${spec.spread}px rgba(${r}, ${g}, ${b}, ${spec.alpha})`
}

export function canvasNoteElevationShadow(bgHex) {
  return canvasCardShadow(bgHex)
}

/**
 * A flat card's edge: a 1px hairline drawn inside the box, so it adds no size.
 * New index cards and documents start flat (shadow: false, hairlineBorder: true);
 * only stickies lift off the page.
 */
export const CANVAS_FLAT_HAIRLINE = 'inset 0 0 0 1px #DDD6CF'

/**
 * The box-shadow for a note or document: its lift, or none when `shadow` is
 * false, with the hairline edge when `hairlineBorder` is set.
 */
export function flatOrLifted(props, lifted = 'none') {
  if (props?.shadow !== false) return lifted
  return props?.hairlineBorder ? CANVAS_FLAT_HAIRLINE : 'none'
}
