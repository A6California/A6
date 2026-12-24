/**
 * Shared arrow cap geometry — render + trim distances.
 * Cap ids: none | arrow | dot | bar | triangle | diamond
 */

export function norm(dx, dy) {
  const len = Math.sqrt(dx * dx + dy * dy) || 1
  return { dx: dx / len, dy: dy / len }
}

/** Open V stroke arrowhead path. */
export function openArrowheadPath(px, py, tdx, tdy, size) {
  const pdx = -tdy
  const pdy = tdx
  const ax = px - tdx * size + pdx * size * 0.5
  const ay = py - tdy * size + pdy * size * 0.5
  const bx = px - tdx * size - pdx * size * 0.5
  const by = py - tdy * size - pdy * size * 0.5
  return `M ${ax} ${ay} L ${px} ${py} L ${bx} ${by}`
}

/** Perpendicular bar cap. */
export function barCapPath(px, py, tdx, tdy, size) {
  const pdx = -tdy
  const pdy = tdx
  const half = size * 0.45
  return `M ${px + pdx * half} ${py + pdy * half} L ${px - pdx * half} ${py - pdy * half}`
}

/** Filled triangle arrowhead. */
export function triangleCapPath(px, py, tdx, tdy, size) {
  const pdx = -tdy
  const pdy = tdx
  const ax = px - tdx * size + pdx * size * 0.55
  const ay = py - tdy * size + pdy * size * 0.55
  const bx = px - tdx * size - pdx * size * 0.55
  const by = py - tdy * size - pdy * size * 0.55
  return `M ${px} ${py} L ${ax} ${ay} L ${bx} ${by} Z`
}

/** Outline diamond cap. */
export function diamondCapPath(px, py, tdx, tdy, size) {
  const pdx = -tdy
  const pdy = tdx
  const tip = size * 0.55
  const wing = size * 0.35
  const cx = px - tdx * tip
  const cy = py - tdy * tip
  const t1x = cx + tdx * wing
  const t1y = cy + tdy * wing
  const t2x = cx + pdx * wing
  const t2y = cy + pdy * wing
  const t3x = cx - pdx * wing
  const t3y = cy - pdy * wing
  const t4x = cx - tdx * wing
  const t4y = cy - tdy * wing
  return `M ${t1x} ${t1y} L ${t2x} ${t2y} L ${t3x} ${t3y} L ${t4x} ${t4y} Z`
}

export function capPullDistance(cap, strokeWidth, dotR, headSize) {
  const sw = strokeWidth
  const ringJoinSlip = Math.min(1, sw * 0.12 + 0.42)
  const ringDist = dotR + sw - ringJoinSlip
  const arrowPull = sw * 0.62 + 0.4
  switch (cap) {
    case 'dot': return ringDist
    case 'arrow': return arrowPull
    case 'bar': return sw * 0.35 + 0.5
    case 'triangle': return headSize * 0.85
    case 'diamond': return headSize * 0.65
    default: return 0
  }
}

/** SVG fragment for a cap at endpoint (export). */
export function capSvgFragment(cap, px, py, tdx, tdy, color, strokeWidth, headSize, dotR) {
  if (cap === 'arrow') {
    return `<path d="${openArrowheadPath(px, py, tdx, tdy, headSize)}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`
  }
  if (cap === 'dot') {
    return `<circle cx="${px}" cy="${py}" r="${dotR}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`
  }
  if (cap === 'bar') {
    return `<path d="${barCapPath(px, py, tdx, tdy, headSize)}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>`
  }
  if (cap === 'triangle') {
    return `<path d="${triangleCapPath(px, py, tdx, tdy, headSize)}" fill="${color}" stroke="none"/>`
  }
  if (cap === 'diamond') {
    return `<path d="${diamondCapPath(px, py, tdx, tdy, headSize)}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`
  }
  return ''
}
