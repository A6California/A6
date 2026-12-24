/**
 * A6 Canvas Engine — PNG Exporter
 *
 * Selection-aware PNG export. Clones selected shapes into an offscreen
 * container, captures via html2canvas, and writes to clipboard or download.
 *
 * Key design decisions:
 *  - Deterministic shadow layer painted on a separate canvas (DOM shadows stripped)
 *  - Sticky-note flex centering replaced with explicit padding-top (html2canvas
 *    doesn't implement justify-content:center correctly on flex columns)
 *  - Canvas zoom accounted for when measuring live DOM offsets
 */
import {
  resolveExportSet,
  writeImageToClipboard,
  downloadPng,
  showExportToast,
} from './exportUtils'
import { useCanvasStore } from '../core/store'
import { serializeSelectionAsSvg } from './svgSerializer'
import { getStrokeOptions, getSvgPathFromStroke, pointsUseRealPressure } from '../rendering/DrawLayer'
import getStroke from 'perfect-freehand'
import { TEXT_HIGHLIGHT, exportHighlightBar, markFontMetrics } from './exportHighlightBar'
import { shapeCastsExportShadow } from '../utils/noteShadow.js'
import {
  EXPORT_BACKGROUND,
  appendArrowOverlay,
  appendLineClone,
  insertMindEdgeOverlay,
  prepareExportClone,
  renderForCapture,
} from './exportScene'
import { renderSelectionAsPng } from './exportRender'

const EXPORT_PADDING = 32
const SHADOW_BLEED = 24
const VISUAL_CHECKPOINT_MAX_DATA_URL_CHARS = 480_000

const SRGB_COLOR_RE = /color\(\s*srgb\s+([0-9.eE+-]+%?)\s+([0-9.eE+-]+%?)\s+([0-9.eE+-]+%?)(?:\s*\/\s*([0-9.eE+-]+%?))?\s*\)/gi

const COMPUTED_COLOR_PROPS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['borderTopColor', 'border-top-color'],
  ['borderRightColor', 'border-right-color'],
  ['borderBottomColor', 'border-bottom-color'],
  ['borderLeftColor', 'border-left-color'],
  ['outlineColor', 'outline-color'],
  ['textDecorationColor', 'text-decoration-color'],
]

function parseSrgbChannel(raw) {
  const value = String(raw).endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw)
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.max(0, Math.min(1, value)) * 255)
}

function parseSrgbAlpha(raw) {
  if (raw == null) return 1
  const value = String(raw).endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw)
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

/**
 * Convert CSS `color(srgb r g b [/ a])` expressions to `rgb(...)` / `rgba(...)`
 * so html2canvas does not throw on modern Chromium computed colors.
 */
export function srgbColorToRgba(value) {
  if (typeof value !== 'string' || !value.includes('color(')) return value
  return value.replace(SRGB_COLOR_RE, (_match, r, g, b, a) => {
    const rr = parseSrgbChannel(r)
    const gg = parseSrgbChannel(g)
    const bb = parseSrgbChannel(b)
    if (a == null) return `rgb(${rr}, ${gg}, ${bb})`
    return `rgba(${rr}, ${gg}, ${bb}, ${parseSrgbAlpha(a)})`
  })
}

function applySanitizedColor(node, jsProp, cssProp, value) {
  if (typeof value !== 'string' || !value.includes('color(')) return
  const converted = srgbColorToRgba(value)
  if (converted === value) return
  if (typeof node.style.setProperty === 'function') node.style.setProperty(cssProp, converted, 'important')
  else node.style[jsProp] = converted
}

/**
 * Rewrite computed `color(srgb ...)` color properties on the cloned subtree to
 * standard `rgb(...)` / `rgba(...)` inline styles before html2canvas reads them.
 */
export function sanitizeCloneColors(cloneRoot) {
  if (!cloneRoot || typeof getComputedStyle !== 'function') return
  const nodes = [cloneRoot, ...(cloneRoot.querySelectorAll ? cloneRoot.querySelectorAll('*') : [])]
  for (const node of nodes) {
    if (!node?.style) continue
    const cs = getComputedStyle(node)
    for (const [jsProp, cssProp] of COMPUTED_COLOR_PROPS) {
      const value = cs?.[jsProp] || cs?.getPropertyValue?.(cssProp)
      applySanitizedColor(node, jsProp, cssProp, value)
    }
  }
}

/**
 * Strip DOM shadows/filters — we paint shadows on a separate canvas layer.
 */
function stripCloneShadows(cloneRoot) {
  const nodes = [cloneRoot, ...cloneRoot.querySelectorAll('*')]
  for (const node of nodes) {
    if (node.style) {
      node.style.boxShadow = 'none'
      node.style.filter = 'none'
    }
  }
}

/**
 * html2canvas doesn't implement flex centering (justify-content: center)
 * faithfully — it shifts text ~16px down on sticky notes. Replace flex
 * centering with explicit padding-top computed from the live DOM, and
 * disable the flex column centering so html2canvas uses the padding directly.
 */
function fixStickyTextCentering(shape, liveEl, clone) {
  if (shape?.type !== 'note' || shape?.props?.variant !== 'sticky') return
  const topOffsetPx = liveStickyBodyOffset(liveEl)
  if (topOffsetPx === null) return
  topAlignStickyClone(clone, topOffsetPx)
}

function noteBodyIn(el) {
  return el.querySelector('.nce-note__body') || el.querySelector('.nce-note__tiptap-wrap')
}

/** How far the live sticky body sits below the note's top, in board units; null when it cannot be measured. */
function liveStickyBodyOffset(liveEl) {
  const zoom = useCanvasStore.getState().camera?.z ?? 1

  const liveNote = liveEl.querySelector('.nce-note')
  const liveBody = noteBodyIn(liveEl)
  if (!liveNote || !liveBody) return null

  const noteRect = liveNote.getBoundingClientRect()
  const bodyRect = liveBody.getBoundingClientRect()
  if (!noteRect.height || !bodyRect.height) return null

  return (bodyRect.top - noteRect.top) / zoom
}

function topAlignStickyClone(clone, topOffsetPx) {
  // Disable flex centering — html2canvas miscomputes it.
  // Instead, use the measured padding-top from the live layout.
  const cloneNote = clone.querySelector('.nce-note')
  if (cloneNote) {
    cloneNote.style.justifyContent = 'flex-start'
    cloneNote.style.alignItems = 'stretch'
  }

  // Also disable centering on the tiptap wrapper (sticky variant)
  const cloneTiptap = clone.querySelector('.nce-note__tiptap-wrap')
  if (cloneTiptap) {
    cloneTiptap.style.justifyContent = 'flex-start'
  }

  const cloneBody = noteBodyIn(clone)
  if (cloneBody) {
    cloneBody.style.paddingTop = `${Math.max(0, Math.round(topOffsetPx))}px`
    cloneBody.style.flex = '0 0 auto'
  }
}

function markPaint(mark) {
  let { background, color } = TEXT_HIGHLIGHT
  if (mark && typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(mark)
    if (cs.backgroundColor && cs.backgroundColor !== 'transparent' && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      background = cs.backgroundColor
    }
    if (cs.color) color = cs.color
  }
  return { background, color }
}

/**
 * html2canvas paints a wrapping <mark> as one rectangle and clips the first
 * line of that mark ("finished" becomes "d turn"). Measure each line's em
 * box, then drop the bar by the line's leading so it shares the baseline
 * html2canvas uses for the glyphs. A measured 2.5px lift then evens the
 * yellow above a capital and below a descender. Descenders stay whole.
 * The clone must already be in the document so the line boxes are real.
 */
function lineFragmentRects(mark) {
  const doc = mark.ownerDocument
  if (!doc?.createRange) return [...mark.getClientRects()]
  const range = doc.createRange()
  range.selectNodeContents(mark)
  const rects = [...range.getClientRects()]
  return rects.length ? rects : [...mark.getClientRects()]
}

function highlightHostFor(clone) {
  return clone.querySelector('.nce-note, .nce-document, .nce-text') || clone
}

function isolateHighlightHost(host) {
  const computed = typeof getComputedStyle === 'function' ? getComputedStyle(host).position : ''
  const pos = computed || host.style.position
  if (!pos || pos === 'static') host.style.position = 'relative'
  host.style.isolation = 'isolate'
  if (!host.style.zIndex || host.style.zIndex === 'auto') host.style.zIndex = '0'
}

function appendMarkHighlightBars(layer, mark, origin) {
  const { background, color } = markPaint(mark)
  const metrics = markFontMetrics(mark)
  for (const r of lineFragmentRects(mark)) {
    if (r.width < 0.5 || r.height < 0.5) continue
    const box = exportHighlightBar({
      left: r.left - origin.x,
      top: r.top - origin.y,
      width: r.width,
      height: r.height,
    }, metrics)
    const bar = layer.ownerDocument.createElement('div')
    bar.style.cssText = [
      'position:absolute',
      `left:${box.left}px`,
      `top:${box.top}px`,
      `width:${box.width}px`,
      `height:${box.height}px`,
      `background:${background}`,
      'border-radius:2px',
    ].join(';')
    layer.appendChild(bar)
  }
  const span = mark.ownerDocument.createElement('span')
  span.innerHTML = mark.innerHTML
  span.style.background = 'transparent'
  span.style.color = color
  mark.replaceWith(span)
}

export function layHighlightLineBoxes(clone) {
  if (!clone?.querySelectorAll) return
  const marks = [...clone.querySelectorAll('mark')]
  if (!marks.length) return
  const host = highlightHostFor(clone)
  const prevTransform = clone.style?.transform || ''
  if (prevTransform) clone.style.transform = 'none'
  const layer = clone.ownerDocument.createElement('div')
  layer.setAttribute('data-export-highlights', '')
  layer.style.cssText = 'position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:visible;'

  try {
    host.getBoundingClientRect()
    const hostRect = host.getBoundingClientRect()
    const origin = {
      x: hostRect.left + (host.clientLeft || 0),
      y: hostRect.top + (host.clientTop || 0),
    }
    for (const mark of marks) appendMarkHighlightBars(layer, mark, origin)
  } finally {
    if (prevTransform) clone.style.transform = prevTransform
  }

  if (!layer.childNodes.length) return
  isolateHighlightHost(host)
  host.insertBefore(layer, host.firstChild)
}

function isHighlightStroke(shape) {
  return shape?.type === 'draw' && shape.props?.tool === 'highlight'
}

/**
 * Highlighter ink uses mix-blend-mode: multiply, which html2canvas does not
 * paint. Draw those strokes onto the bitmap after the DOM capture.
 */
function paintHighlightStrokes(canvas, shapes, bounds, origin, scale) {
  const highlights = (shapes || []).filter(isHighlightStroke)
  if (!highlights.length || !canvas) return canvas
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.save()
  ctx.globalCompositeOperation = 'multiply'
  for (const shape of highlights) paintHighlightStroke(ctx, shape, bounds, origin, scale)
  ctx.restore()
  return canvas
}

/** The stroke's outline as an SVG path, or '' when it has no points. */
function highlightStrokePath(points, size) {
  if (!points.length) return ''
  const outline = getStroke(
    points.map(p => [p.x, p.y, p.pressure ?? 0.5]),
    getStrokeOptions('highlight', true, size, {
      usesRealPressure: pointsUseRealPressure(points),
    }),
  )
  return getSvgPathFromStroke(outline)
}

function paintHighlightStroke(ctx, shape, bounds, origin, scale) {
  const props = shape.props
  const d = highlightStrokePath(props?.points ?? [], props?.size)
  if (!d || typeof Path2D === 'undefined') return
  ctx.save()
  ctx.translate((shape.x - bounds.x + origin) * scale, (shape.y - bounds.y + origin) * scale)
  ctx.scale(scale, scale)
  ctx.globalAlpha = props?.opacity ?? 0.55
  ctx.fillStyle = props?.color ?? '#FFD600'
  ctx.fill(new Path2D(d))
  ctx.restore()
}

function shouldPaintExportShadow(shape) {
  if (shape?.type === 'text') return false
  return shapeCastsExportShadow(shape)
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

function paintDeterministicShadows(baseCanvas, shapesToPaint, bounds, renderPadding, scale, background = EXPORT_BACKGROUND) {
  const out = document.createElement('canvas')
  out.width = baseCanvas.width
  out.height = baseCanvas.height
  const ctx = out.getContext('2d')
  if (!ctx) return baseCanvas

  ctx.fillStyle = background
  ctx.fillRect(0, 0, out.width, out.height)

  const sorted = [...shapesToPaint].sort((a, b) => (a?.zIndex ?? 0) - (b?.zIndex ?? 0))
  for (const shape of sorted) {
    if (!shouldPaintExportShadow(shape)) continue
    const rect = shadowRect(shape, bounds, renderPadding, scale)
    if (rect) paintExportShadow(ctx, rect, shapeShadowStyle(shape), scale, shape.rotation || 0, background)
  }

  ctx.drawImage(baseCanvas, 0, 0)
  return out
}

/** The shape's box on the export canvas, or null when it has no area. */
function shadowRect(shape, bounds, renderPadding, scale) {
  const sx = (shape.x - bounds.x + renderPadding) * scale
  const sy = (shape.y - bounds.y + renderPadding) * scale
  const sw = shape.w * scale
  const sh = shape.h * scale
  if (!Number.isFinite(sx + sy + sw + sh) || sw <= 0 || sh <= 0) return null
  return { sx, sy, sw, sh }
}

// Shadow look per kind, in board units: blur, drop and opacity; corner radius.
const SHADOW_DEFAULT = { blur: 8, oy: 3, alpha: 0.10, radius: 1 }
const SHADOW_STICKY = { blur: 12, oy: 4, alpha: 0.12, radius: 2 }
const SHADOW_NOTE_CARD = { blur: 10, oy: 3, alpha: 0.10, radius: 16 }
const SHADOW_CARD = { blur: 10, oy: 3, alpha: 0.10, radius: 2 }
const CARD_SHADOW_TYPES = new Set(['note', 'document', 'image'])

function shapeShadowStyle(shape) {
  if (shape.type === 'note') return shape.props?.variant === 'sticky' ? SHADOW_STICKY : SHADOW_NOTE_CARD
  return CARD_SHADOW_TYPES.has(shape.type) ? SHADOW_CARD : SHADOW_DEFAULT
}

function paintExportShadow(ctx, { sx, sy, sw, sh }, style, scale, rotation = 0, fill = EXPORT_BACKGROUND) {
  ctx.save()
  ctx.shadowColor = `rgba(0,0,0,${style.alpha})`
  ctx.shadowBlur = style.blur * scale
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = style.oy * scale
  ctx.fillStyle = fill
  if (rotation) {
    ctx.translate(sx + sw / 2, sy + sh / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    drawRoundedRectPath(ctx, -sw / 2, -sh / 2, sw, sh, style.radius * scale)
  } else {
    drawRoundedRectPath(ctx, sx, sy, sw, sh, style.radius * scale)
  }
  ctx.fill()
  ctx.restore()
}

function captureFailure(error, stage = 'rasterize') {
  const message = String(error?.message || error || 'SVG capture failed')
  const tainted = error?.name === 'SecurityError' || /tainted canvas|tainted canvases/i.test(message)
  return {
    blob: null,
    code: tainted ? 'png_canvas_tainted' : 'png_capture_failed',
    stage,
    retryable: !tainted,
    error: message,
  }
}

async function canvasToPngBlob(canvas) {
  if (!canvas) return null
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'))
}

async function downscaleCanvasToPngBlob(sourceCanvas, ratio) {
  if (!sourceCanvas || !Number.isFinite(ratio) || ratio <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(sourceCanvas.width * ratio))
  canvas.height = Math.max(1, Math.round(sourceCanvas.height * ratio))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height)
  return canvasToPngBlob(canvas)
}

async function proxiedDataUrl(src) {
  const { fetchImageSafe } = await import('../../utils/imageCompression.js')
  return (await fetchImageSafe(src, { returnBase64: true }))?.dataUrl
}

/** Same-origin image bytes as a data URL (vault assets the page already shows). */
async function sameOriginDataUrl(src) {
  const res = await fetch(src)
  if (!res.ok) return null
  const blob = await res.blob()
  return blobToDataUrl(blob)
}

const SVG_DATA_URL_PREFIX = 'data:image/svg+xml'
const MAX_SVG_RASTER_DIM = 4096

function loadImage(src) {
  return new Promise((resolve) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => resolve(null)
    el.src = src
  })
}

function cssPx(value) {
  return typeof value === 'string' && value.endsWith('px') ? parseFloat(value) : NaN
}

function svgRasterSize(image, decoded, scale) {
  const cssW = cssPx(image.style?.width)
  const cssH = cssPx(image.style?.height)
  const baseW = Number.isFinite(cssW) && cssW > 0 ? cssW : (decoded.naturalWidth || 300)
  const baseH = Number.isFinite(cssH) && cssH > 0 ? cssH : (decoded.naturalHeight || 150)
  const dpr = Math.max(2, Math.ceil(Number(scale) || 1))
  const fit = Math.min(1, MAX_SVG_RASTER_DIM / Math.max(baseW * dpr, baseH * dpr, 1))
  return {
    w: Math.max(1, Math.round(baseW * dpr * fit)),
    h: Math.max(1, Math.round(baseH * dpr * fit)),
  }
}

/**
 * html2canvas draws `<img src="data:image/svg+xml,...">` blank when the SVG
 * uses percentage sizing (such as Mermaid's `width="100%"` + `viewBox`).
 * Rasterize SVG data URLs to a PNG bitmap first so glances, visual receipts,
 * and mixed-selection PNG exports capture Mermaid diagrams cleanly.
 */
async function rasterizeSvgDataUrl(image, src, cache, scale) {
  const dpr = Math.max(2, Math.ceil(Number(scale) || 1))
  const key = `svg-png:${image.style?.width || ''}x${image.style?.height || ''}@${dpr}:${src}`
  if (cache.has(key)) return cache.get(key)
  const decoded = await loadImage(src)
  if (!decoded) return null
  const { w, h } = svgRasterSize(image, decoded, scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  try {
    ctx.drawImage(decoded, 0, 0, w, h)
    const png = canvas.toDataURL('image/png')
    cache.set(key, png)
    return png
  } catch {
    return null
  }
}

async function resolveCloneImageSrc(image, src, cache, toDataUrl, scale) {
  if (src.startsWith(SVG_DATA_URL_PREFIX)) return rasterizeSvgDataUrl(image, src, cache, scale)
  if (src.startsWith('data:')) return null
  let dataUrl = cache.get(src)
  if (!dataUrl) {
    dataUrl = await toDataUrl(src)
    if (!dataUrl) throw new Error('Image proxy returned no data URL for DOM capture.')
    cache.set(src, dataUrl)
  }
  return dataUrl
}

async function inlineCloneImages(cloneRoot, cache, toDataUrl = proxiedDataUrl, scale = 1) {
  const images = [
    ...(cloneRoot?.matches?.('img') ? [cloneRoot] : []),
    ...(cloneRoot?.querySelectorAll?.('img') || []),
  ]
  if (!images.length) return 0
  let count = 0
  for (const image of images) {
    const src = image.currentSrc || image.src || image.getAttribute('src')
    if (!src) continue
    const dataUrl = await resolveCloneImageSrc(image, src, cache, toDataUrl, scale)
    if (!dataUrl) continue
    image.removeAttribute('srcset')
    image.setAttribute('src', dataUrl)
    count += 1
  }
  await Promise.all(images.map(async (image) => {
    if (typeof image.decode !== 'function') return
    try { await image.decode() } catch { /* html2canvas will surface decode failure */ }
  }))
  return count
}

/**
 * Visual checkpoints need a raster, not a portable editable SVG. Clone the
 * live native-canvas DOM so text remains ordinary HTML during html2canvas
 * rasterization; loading an SVG <foreignObject> through Image taints Chrome's
 * canvas even when the text itself has no external resources.
 */
async function captureSelectionViaDom(selectedIds, scale = 1.25) {
  const { shapeIds, shapes, bounds } = resolveExportSet(selectedIds)
  if (!bounds) return captureFailure(new Error('Nothing was resolved for DOM capture.'), 'resolve')
  return rasterizeShapesViaDom({ shapeIds, shapes, bounds, scale })
}

// html2canvas copies the whole document before it draws. Skip every element
// that is not the capture container, one of its parents, or inside it; <head>
// stays so fonts and styles still apply.
function onlyContainer(container) {
  return (el) => !(el === container || el.contains?.(container) || container.contains(el) || el.closest?.('head'))
}

/**
 * Rasterize these shapes, cloned from the live canvas DOM, inside `bounds`
 * (board units), with html2canvas. Shapes that reach past the bounds are cut
 * at the edge. Resolves `{ blob, canvas, inlinedImageCount, source }` or a
 * capture failure. Em's glance and visual checkpoints use this path.
 */
const liveShapeEl = (id) => document.querySelector(`.nce-shape[data-id="${id}"]`)

// Arrows, lines and highlighter ink are drawn as overlays, never cloned from the page.
function isDrawnOverlay(shape) {
  return shape.type === 'arrow' || shape.type === 'line' || isHighlightStroke(shape)
}

function shapesInZOrder(shapeIds, shapes) {
  return shapeIds
    .map((id) => shapes[id])
    .filter(Boolean)
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
}

function placeClone(clone, shape, left, top) {
  clone.style.position = 'absolute'
  clone.style.left = `${left}px`
  clone.style.top = `${top}px`
  clone.style.width = `${shape.w}px`
  clone.style.height = `${shape.h}px`
  clone.style.transform = shape.rotation ? `rotate(${shape.rotation}deg)` : ''
}

function domShapeMissing(id) {
  return {
    ...captureFailure(new Error(`Rendered DOM is unavailable for item ${id}.`), 'dom_clone'),
    code: 'png_dom_shape_missing',
    retryable: true,
  }
}

/**
 * Clone one shape's live DOM into the capture container at its place in
 * `bounds`. Resolves the number of images inlined, or a failure when the
 * shape has no rendered DOM.
 */
async function appendShapeCloneForCapture(container, shape, { bounds, scale, toDataUrl, imageCache }) {
  const liveEl = document.querySelector(`.nce-shape[data-id="${shape.id}"]`)
  if (!liveEl) return { failure: domShapeMissing(shape.id) }
  const clone = liveEl.cloneNode(true)
  stripCloneShadows(clone)
  fixStickyTextCentering(shape, liveEl, clone)
  prepareExportClone(shape, clone)
  const inlined = await inlineCloneImages(clone, imageCache, toDataUrl, scale)

  placeClone(clone, shape, shape.x - bounds.x, shape.y - bounds.y)
  clone.style.pointerEvents = 'none'
  container.appendChild(clone)
  layHighlightLineBoxes(clone)
  return { inlined }
}

async function rasterizeShapesViaDom({ shapeIds, shapes, bounds, scale = 1, background = EXPORT_BACKGROUND, toDataUrl, imageCache = new Map(), encode = true }) {
  const cloned = shapeIds.filter((id) => shapes[id] && !isDrawnOverlay(shapes[id]))
  const release = await renderForCapture(cloned)
  const container = document.createElement('div')
  container.style.cssText = `
    position: fixed; left: -99999px; top: -99999px;
    width: ${bounds.w}px; height: ${bounds.h}px;
    background: ${background}; overflow: hidden; z-index: -1;
  `
  document.body.appendChild(container)

  try {
    let inlinedImageCount = 0
    const ordered = shapesInZOrder(shapeIds, shapes)

    for (const shape of ordered) {
      if (shape.type === 'arrow' || isHighlightStroke(shape)) continue
      if (shape.type === 'line') {
        appendLineClone(container, shape, bounds, 0, bounds.w, bounds.h)
        continue
      }
      const added = await appendShapeCloneForCapture(container, shape, { bounds, scale, toDataUrl, imageCache })
      if (added.failure) return added.failure
      inlinedImageCount += added.inlined
    }

    insertMindEdgeOverlay(container, shapeIds, shapes, bounds, 0, bounds.w, bounds.h)
    appendArrowOverlay(container, shapeIds, shapes, bounds, 0, bounds.w, bounds.h)
    sanitizeCloneColors(container)

    return await rasterizeCaptureContainer(container, ordered, { bounds, scale, background, encode, inlinedImageCount })
  } catch (error) {
    console.warn('[PNG export] DOM capture failed:', error?.message || error)
    return {
      ...captureFailure(error, 'dom_rasterize'),
      code: 'png_dom_capture_failed',
      retryable: true,
    }
  } finally {
    release()
    container.remove()
  }
}

/** Draw the filled capture container with html2canvas, then the highlighter ink on top. */
async function rasterizeCaptureContainer(container, ordered, { bounds, scale, background, encode, inlinedImageCount }) {
  const html2canvas = (await import('html2canvas')).default
  const canvas = await html2canvas(container, {
    useCORS: true,
    allowTaint: false,
    logging: false,
    scale,
    width: bounds.w,
    height: bounds.h,
    backgroundColor: background,
    ignoreElements: onlyContainer(container),
  })
  paintHighlightStrokes(canvas, ordered, bounds, 0, scale)
  const blob = encode ? await canvasToPngBlob(canvas) : null
  if (encode && !blob) return captureFailure(new Error('DOM capture produced no PNG blob.'), 'encode')
  return {
    blob,
    canvas,
    inlinedImageCount,
    source: 'dom-clone',
  }
}

/**
 * The board as it is drawn, for Em's glance and the MCP `see_board` picture:
 * exactly these shapes (no frame expansion: the caller already chose them),
 * cut to `crop` (board units) at `scale` image px per board unit, on white.
 * Resolves `{ canvas, inlinedImageCount, source: 'board' }` or a failure with
 * `code` (for example a shape with no rendered DOM), so the caller can fall back.
 */
const boardImageCache = new Map()

/** Load the rasteriser ahead of the first glance, so its load is not timed as capture. */
export async function warmBoardCapture() {
  await import('html2canvas')
}

async function resolveBoardImageDataUrl(src) {
  return (await sameOriginDataUrl(src).catch(() => null)) || proxiedDataUrl(src)
}

export async function captureBoardRegion(shapeIds, crop, { scale = 1, background = '#FFFFFF' } = {}) {
  const shapes = useCanvasStore.getState().shapes
  const ids = (shapeIds || []).filter((id) => shapes[id])
  if (!crop || !(crop.w > 0) || !(crop.h > 0)) return captureFailure(new Error('No region to capture.'), 'resolve')
  if (boardImageCache.size > 40) boardImageCache.clear()
  // Images on the board are already loaded by the page: read them same-origin
  // (the vault asset route), not through the remote image proxy.
  const capture = await rasterizeShapesViaDom({
    shapeIds: ids, shapes, bounds: crop, scale, background, imageCache: boardImageCache, encode: false,
    toDataUrl: resolveBoardImageDataUrl,
  })
  if (!capture?.canvas) return capture
  return { canvas: capture.canvas, inlinedImageCount: capture.inlinedImageCount || 0, source: 'board' }
}

async function captureSelectionViaSvg(selectedIds, scale = 2) {
  const svgString = serializeSelectionAsSvg(selectedIds, { includeBackground: true })
  if (!svgString) return null
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('SVG image decode failed (often non-XHTML foreignObject HTML)'))
      el.src = url
    })

    const w = img.naturalWidth || img.width
    const h = img.naturalHeight || img.height
    if (!w || !h) return null

    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    ctx.fillStyle = EXPORT_BACKGROUND
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(scale, scale)
    ctx.drawImage(img, 0, 0, w, h)

    return new Promise((resolve) => {
      canvas.toBlob((pngBlob) => resolve(pngBlob), 'image/png')
    })
  } catch (err) {
    console.warn('[PNG export] SVG capture failed:', err?.message || err)
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

function blobToDataUrl(blob) {
  if (!blob) return Promise.resolve(null)
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

/**
 * Capture selected shapes as a PNG data URL for an Em visual checkpoint.
 *
 * This is intentionally separate from `captureSelectionAsPng`: visual review must
 * render a selected frame and all descendants exactly as one artifact. We clone the
 * resolved live DOM and rasterize ordinary HTML so Chrome does not taint the
 * canvas while decoding SVG foreignObject text.
 */
export async function captureShapesAsPngDataUrl(selectedIds, opts = {}) {
  const ids = selectedIds instanceof Set ? [...selectedIds] : (selectedIds || [])
  if (!ids.length) return null

  const {
    scale = 1.25,
    minScale = 0.7,
    maxChars = VISUAL_CHECKPOINT_MAX_DATA_URL_CHARS,
  } = opts
  const { shapeIds, bounds } = resolveExportSet(ids)
  if (!bounds) return null

  const scales = checkpointScales(scale, minScale)
  const baseScale = scales[0] || 1

  // html2canvas can clip inline SVG data-URL images even when Chrome renders
  // the same computed object correctly. Preserve computed artifacts through
  // the SVG-native exporter instead of reinterpreting their live DOM clone.
  const svgNative = await svgNativeCheckpoint(ids, { shapeIds, bounds, scale: baseScale, maxChars })
  if (svgNative) return svgNative

  // The SVG serializer remains ideal for copy/download, but Chrome taints a
  // canvas when rasterizing SVG foreignObject text. Use a DOM clone for visual
  // checkpoints and inline every bitmap before html2canvas sees it.
  const capture = await captureSelectionViaDom(ids, baseScale)
  if (!capture?.blob) return capture
  const { dataUrl, usedScale } = await shrinkCheckpoint(capture, scales, maxChars)

  if (!dataUrl) return captureFailure(new Error('Unable to encode visual checkpoint.'), 'encode')
  return checkpoint(dataUrl, { bounds, scale: usedScale, shapeIds, source: 'dom-clone', inlinedImageCount: capture.inlinedImageCount || 0 })
}

/** A checkpoint from the SVG exporter when every shape is a computed object and it fits; else null. */
async function svgNativeCheckpoint(ids, { shapeIds, bounds, scale, maxChars }) {
  const shapes = useCanvasStore.getState().shapes
  if (!shapeIds.every(id => shapes[id]?.type === 'computed')) return null
  const dataUrl = await blobToDataUrl(await captureSelectionViaSvg(ids, scale))
  if (!(dataUrl && dataUrl.length <= maxChars)) return null
  return checkpoint(dataUrl, { bounds, scale, shapeIds, source: 'svg-native', inlinedImageCount: 0 })
}

/** Payload fallbacks must shrink the initial raster, never upscale it first. */
function checkpointScales(scale, minScale) {
  const scales = []
  for (const candidate of [scale, 1, 0.85, minScale]) {
    if (Number.isFinite(candidate) && candidate > 0 && (!scales.length || candidate < scales[scales.length - 1])) {
      scales.push(candidate)
    }
  }
  return scales
}

/**
 * Encode the capture at each scale in turn, smallest last, and stop at the
 * first that fits `maxChars` (or at the last scale, fitting or not).
 */
async function shrinkCheckpoint(capture, scales, maxChars) {
  const baseScale = scales[0] || 1
  let dataUrl = null
  let usedScale = baseScale
  for (const candidate of scales) {
    const blob = candidate === baseScale
      ? capture.blob
      : await downscaleCanvasToPngBlob(capture.canvas, candidate / baseScale)
    dataUrl = await blobToDataUrl(blob)
    usedScale = candidate
    if (!dataUrl || dataUrl.length <= maxChars || candidate === scales[scales.length - 1]) break
  }
  return { dataUrl, usedScale }
}

function checkpoint(dataUrl, { bounds, scale, shapeIds, source, inlinedImageCount }) {
  return {
    dataUrl,
    width: Math.round(bounds.w),
    height: Math.round(bounds.h),
    scale,
    shapeIds,
    source,
    inlinedImageCount,
  }
}

/**
 * Capture selected shapes as a PNG blob: the browser draws the same export
 * board the SVG export writes (exportRender.js), so the picture matches the
 * canvas — shadows, fonts, list bullets and all. The html2canvas path below
 * stays only as a fallback if that render fails.
 */
export async function captureSelectionAsPng(selectedIds, opts = {}) {
  const ids = selectedIds instanceof Set ? [...selectedIds] : (selectedIds || [])
  if (!ids.length) return null
  try {
    // Same margin as before (padding + shadow bleed), so a PNG keeps its size.
    const padding = (opts.padding ?? EXPORT_PADDING) + SHADOW_BLEED
    const blob = await renderSelectionAsPng(ids, { scale: opts.scale ?? 2, padding })
    if (blob) return blob
  } catch (err) {
    console.warn('[PNG export] native render failed, falling back to html2canvas:', err?.message || err)
  }
  return captureSelectionViaHtml2canvas(ids, opts)
}

async function cloneShapeForHtml2canvas(container, shape, { bounds, renderPadding, scale, imageCache, toDataUrl }) {
  const el = document.querySelector(`.nce-shape[data-id="${shape.id}"]`)
  if (!el) return
  const clone = el.cloneNode(true)

  // Strip DOM shadows (deterministic shadow layer handles these)
  stripCloneShadows(clone)

  // Fix sticky-note text centering for html2canvas:
  // Measure live vertical offset and apply as explicit padding-top
  // instead of relying on justify-content:center which html2canvas
  // doesn't implement correctly.
  fixStickyTextCentering(shape, el, clone)
  prepareExportClone(shape, clone)
  await inlineCloneImages(clone, imageCache, toDataUrl, scale)

  placeClone(clone, shape, shape.x - bounds.x + renderPadding, shape.y - bounds.y + renderPadding)
  container.appendChild(clone)
  layHighlightLineBoxes(clone)
}

async function populateHtml2canvasContainer(container, nonArrowIds, { shapeIds, shapes, bounds, renderPadding, exportW, exportH, scale, toDataUrl }) {
  const imageCache = new Map()
  for (const id of nonArrowIds) {
    const shape = shapes[id]
    if (isHighlightStroke(shape)) continue
    if (shape.type === 'line') {
      appendLineClone(container, shape, bounds, renderPadding, exportW, exportH)
      continue
    }
    await cloneShapeForHtml2canvas(container, shape, { bounds, renderPadding, scale, imageCache, toDataUrl })
  }
  insertMindEdgeOverlay(container, shapeIds, shapes, bounds, renderPadding, exportW, exportH)
  appendArrowOverlay(container, shapeIds, shapes, bounds, renderPadding, exportW, exportH)
  sanitizeCloneColors(container)
}

export async function captureSelectionViaHtml2canvas(selectedIds, opts = {}) {
  const { scale = 2, padding = EXPORT_PADDING, toDataUrl = resolveBoardImageDataUrl } = opts
  const renderPadding = padding + SHADOW_BLEED
  const ids = selectedIds instanceof Set ? [...selectedIds] : (selectedIds || [])
  if (!ids.length) return null

  const { shapeIds, shapes, bounds } = resolveExportSet(ids)
  if (!bounds) {
    return captureSelectionViaSvg(ids, scale)
  }

  const exportW = bounds.w + renderPadding * 2
  const exportH = bounds.h + renderPadding * 2
  const cloned = shapeIds.filter((id) => shapes[id] && !isDrawnOverlay(shapes[id]))
  const release = await renderForCapture(cloned)

  const container = document.createElement('div')
  container.style.cssText = `
    position: fixed; left: -99999px; top: -99999px;
    width: ${exportW}px;
    height: ${exportH}px;
    background: transparent;
    overflow: hidden;
    z-index: -1;
  `
  document.body.appendChild(container)

  try {
    const nonArrowIds = shapeIds
      .filter(id => shapes[id] && shapes[id].type !== 'arrow')
      .sort((a, b) => (shapes[a].zIndex ?? 0) - (shapes[b].zIndex ?? 0))

    await populateHtml2canvasContainer(container, nonArrowIds, {
      shapeIds,
      shapes,
      bounds,
      renderPadding,
      exportW,
      exportH,
      scale,
      toDataUrl,
    })

    const html2canvas = (await import('html2canvas')).default
    const canvas = await html2canvas(container, {
      useCORS: true,
      allowTaint: false,
      logging: false,
      scale,
      width: exportW,
      height: exportH,
      backgroundColor: null,
    })

    const canvasWithShadows = paintDeterministicShadows(
      canvas,
      nonArrowIds.map(id => shapes[id]).filter(Boolean),
      bounds,
      renderPadding,
      scale,
    )

    paintHighlightStrokes(canvasWithShadows, shapeIds.map(id => shapes[id]).filter(Boolean), bounds, renderPadding, scale)

    return new Promise((resolve) => {
      canvasWithShadows.toBlob((blob) => resolve(blob), 'image/png')
    })
  } catch (err) {
    console.warn('[PNG export] capture failed, falling back to SVG:', err?.message)
    return captureSelectionViaSvg(ids, scale)
  } finally {
    await release()
    container.remove()
  }
}

/**
 * Copy selected shapes as PNG to clipboard.
 */
export async function copySelectionAsPng(selectedIds) {
  // The clipboard takes the render as a promise, so the click that asked for
  // the copy still counts when the picture is ready.
  const pending = captureSelectionAsPng(selectedIds)
  const ok = await writeImageToClipboard(pending)
  if (!(await pending)) {
    showExportToast('Nothing to copy')
    return false
  }
  showExportToast(ok ? 'Copied as image' : 'Opened image in new tab')
  return ok
}

/**
 * Download selected shapes as PNG file.
 */
export async function downloadSelectionAsPng(selectedIds, opts = {}) {
  const { scale = 2, filename = 'a6-export.png' } = opts
  const blob = await captureSelectionAsPng(selectedIds, { scale })
  if (!blob) {
    showExportToast('Nothing to export')
    return
  }
  downloadPng(blob, filename)
  showExportToast('PNG downloaded')
}
