/**
 * Shape fingerprint for observe_canvas.
 *
 * Keep this intentionally small: it verifies semantic content, geometry, and
 * render-relevant style without copying image data or large document bodies.
 */

const SHAPE_STYLE_KEYS = [
  'color',
  'fill',
  'fillHex',
  'stroke',
  'strokeHex',
  'strokeColor',
  'strokeWidth',
  'background',
  'backgroundColor',
  'opacity',
  'font',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
  'textAlign',
  'verticalAlign',
  'matteFrame',
  'hairlineBorder',
  'title',
  'size',
  'variant',
  'dash',
  'routing',
  'bend',
  'elbowAxis',
  'arrowheadStart',
  'arrowheadEnd',
  'borderRadius',
  'shadow',
  // Drawn label look on shapes and arrows (A6-585).
  'labelFontSize',
  'labelFontWeight',
  'labelColor',
]

function rounded(value) {
  return Math.round(Number(value) || 0)
}

export function getShapeVerificationStyle(shape = {}) {
  const props = shape.props || {}
  const style = {}
  for (const key of SHAPE_STYLE_KEYS) {
    const value = key === 'opacity' && shape.opacity !== undefined
      ? shape.opacity
      : props[key]
    if (value !== undefined && value !== null && typeof value !== 'object') {
      style[key] = value
    }
  }
  if (shape.rotation !== undefined) style.rotation = shape.rotation
  return style
}

export function shapeVerificationPayload(shape = {}) {
  return {
    t: shape.type,
    x: rounded(shape.x),
    y: rounded(shape.y),
    w: rounded(shape.props?.w ?? shape.w),
    h: rounded(shape.props?.h ?? shape.h),
    l: shape.props?.label || shape.props?.content || shape.props?.title || '',
    s: getShapeVerificationStyle(shape),
  }
}

export function hashShapeVerificationPayload(payload) {
  const key = JSON.stringify(payload)
  let hash = 5381
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
