import { memo, useId, useMemo } from 'react'
import { buildGlanceSvg } from '../canvas-engine/export/glanceRenderer.js'
import { arrowPageBounds, linePagePoints } from '../canvas-engine/utils/connectorGeometry.js'
import { inlineSafeSvg } from '../canvas-engine/utils/inlineSafeSvg.js'
import { resolveAssetSrc } from '../lib/asset-src.js'

/** Board units the picture always spans, so one small sticky is not blown up to fill the tile. */
const MIN_SPAN = 1100
const PAD = 0.06
// Shapes the picture draws. Everything else (computed views, portals' live content) is left out.
const DRAWN = new Set(['note', 'text', 'document', 'image', 'primitive', 'arrow', 'line', 'draw', 'frame', 'portal', 'mindnode'])

/** The picture is set as markup, so an image source must be a plain vault, data or web URL. */
function safeSrc(src) {
  const url = resolveAssetSrc(src)
  return /^(\/a6-asset\/|data:image\/|https?:\/\/)[^"'<>\s]*$/.test(url) ? url : ''
}

function shapeBox(shape, byId) {
  if (shape.type === 'arrow') {
    const box = arrowPageBounds(shape, byId)
    return { x: box.x, y: box.y, w: Math.max(1, box.w), h: Math.max(1, box.h) }
  }
  if (shape.type === 'line') {
    const pts = linePagePoints(shape)
    if (pts.length > 0) {
      const xs = pts.map((p) => p.x)
      const ys = pts.map((p) => p.y)
      const minX = Math.min(...xs)
      const minY = Math.min(...ys)
      return { x: minX, y: minY, w: Math.max(1, Math.max(...xs) - minX), h: Math.max(1, Math.max(...ys) - minY) }
    }
  }
  return { x: shape.x, y: shape.y, w: Math.max(1, shape.w || 0), h: Math.max(1, shape.h || 0) }
}

function boundsOf(shapes) {
  const byId = Object.fromEntries(shapes.map((shape) => [shape.id, shape]))
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const s of shapes) {
    const box = shapeBox(s, byId)
    if (!Number.isFinite(box.x) || !Number.isFinite(box.y)) continue
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
    maxX = Math.max(maxX, box.x + box.w)
    maxY = Math.max(maxY, box.y + box.h)
  }
  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

function sanitizeIdPrefix(raw) {
  const cleaned = String(raw || '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned ? `bp-${cleaned}-` : ''
}

/** Prefix declared SVG IDs and their local references so sibling thumbnails never collide. */
export function scopeSvgIds(svg, idPrefix) {
  if (!svg || !idPrefix) return svg
  const prefix = sanitizeIdPrefix(idPrefix)
  if (!prefix) return svg
  const ids = new Set()
  for (const match of svg.matchAll(/\bid="([\w-]+)"/g)) ids.add(match[1])
  if (!ids.size) return svg
  return svg
    .replace(/\bid="([\w-]+)"/g, (whole, id) => (ids.has(id) ? `id="${prefix}${id}"` : whole))
    .replace(/url\(#([\w-]+)\)/g, (whole, id) => (ids.has(id) ? `url(#${prefix}${id})` : whole))
    .replace(/((?:xlink:)?href="#)([\w-]+)(")/g, (whole, before, id, after) => (
      ids.has(id) ? `${before}${prefix}${id}${after}` : whole
    ))
}

/** Grow the box to the tile's shape (and at least `minSpan` wide), centred on the content. */
export function pictureCrop(shapes, aspect, minSpan = MIN_SPAN) {
  const box = boundsOf(shapes)
  if (!box) return null
  let w = Math.max(box.w * (1 + PAD * 2), minSpan)
  let h = Math.max(box.h * (1 + PAD * 2), minSpan / aspect)
  if (w / h > aspect) h = w / aspect
  else w = h * aspect
  return { x: box.x + box.w / 2 - w / 2, y: box.y + box.h / 2 - h / 2, w, h }
}

/** The SVG markup for a board's picture, or '' for an empty board. Pure. */
export function boardPictureSvg(shapes, aspect = 16 / 10, minSpan = MIN_SPAN, idPrefix = '') {
  const list = (shapes || []).filter((shape) => DRAWN.has(shape?.type)).map((shape) => (
    shape.type === 'image' ? { ...shape, props: { ...shape.props, src: safeSrc(shape.props?.src) } } : shape
  ))
  const crop = pictureCrop(list, aspect, minSpan)
  if (!crop) return ''
  const byId = Object.fromEntries(list.map((shape) => [shape.id, shape]))
  const width = 640
  const svg = buildGlanceSvg({ crop, width, height: Math.round(width / aspect), scale: width / crop.w, shapeIds: list.map((s) => s.id) }, byId)
  const sized = svg
    .replace(/ width="\d+" height="\d+" viewBox=/, ' width="100%" height="100%" preserveAspectRatio="xMidYMid slice" focusable="false" aria-hidden="true" viewBox=')
  return scopeSvgIds(sized, idPrefix)
}

/** A small, faithful picture of a board: its own shapes, drawn by the glance renderer. */
export const BoardPicture = memo(function BoardPicture({ shapes, aspect = 16 / 10, minSpan = MIN_SPAN, className = '' }) {
  const scopeId = useId()
  // Set as markup below, so it is cleaned first: a board file can carry a value that breaks out of an attribute.
  const svg = useMemo(() => inlineSafeSvg(boardPictureSvg(shapes, aspect, minSpan, scopeId)), [shapes, aspect, minSpan, scopeId])
  return (
    <div className={`board-picture ${svg ? '' : 'board-picture--empty'} ${className}`} style={{ aspectRatio: String(aspect) }}>
      {svg ? <div className="board-picture__svg" dangerouslySetInnerHTML={{ __html: svg }} /> : null}
    </div>
  )
})
