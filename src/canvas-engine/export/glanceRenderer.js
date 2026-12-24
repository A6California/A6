/**
 * Glance renderer — draws a glance plan (shared/boardGlance.js) for a model.
 *
 * Flat white background, no grid, no UI chrome, no shadows. Changed shapes
 * are outlined in one accent colour, removed shapes are faint dashed boxes at
 * their old place and size, moved shapes leave a thin dashed accent box where
 * they were, and every tagged shape gets a small number. A comment glance
 * (plan.marker) draws a blue pin whose tip is the exact spot the user pointed at.
 *
 * The picture underneath is the board as it is drawn. Boxes (notes, text,
 * documents, frames, primitives, images, map nodes) are cloned from the live
 * canvas and rasterised (captureBoardRegion), so clipped text, real fonts and
 * sizes, colours and opacity show as a person sees them. Pen ink, arrows and
 * lines are pure geometry: they are drawn over the boxes through the SVG
 * export serializers, which is exact and stays fast on a dense sketch. The
 * tags and outlines are a plain SVG overlay (no foreignObject, so the canvas
 * stays readable) in board coordinates, on top of both.
 *
 * When the live canvas cannot be captured in time (1.2s; a shape with no rendered
 * DOM, no DOM at all, a slow image), the whole glance falls back to a
 * schematic: text shapes as flat cards with wrapped plain text, other shapes
 * through the serializers. The result says which one it is (`source`). The
 * WebP and PNG encodings are both made and the smaller one is kept.
 */

import { safeColor } from '../utils/sanitizeRichHtml.js'
import { GLANCE_ACCENT, GLANCE_PIN } from '../../../shared/boardGlance.js'
import { resolveNoteColor } from '../shapes/NoteShape'
import { textColorForBackground } from '../utils/colorContrast'
import { serializeShape } from './svgSerializer'
import { resolveAssetSrc } from '../../lib/asset-src.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const CONNECTOR_TYPES = new Set(['arrow', 'line'])
// Drawn as geometry over the captured board, not cloned from the DOM.
const GEOMETRY_TYPES = new Set(['draw', 'arrow', 'line'])
// Containers with no look of their own: never drawn, never captured. Their
// members are in the plan and draw at their own place.
const INVISIBLE_TYPES = new Set(['group'])
// Em waits GLANCE_RENDER_TIMEOUT_MS (2.5s) for the whole picture, so the live
// capture gets well under that and the schematic fallback still fits.
export const LIVE_CAPTURE_BUDGET_MS = 1200
const TEXT_CARD_TYPES = new Set(['note', 'text', 'document', 'portal', 'mindnode'])
const FONT = "Helvetica, Arial, sans-serif"
const GHOST = '#8A8A8A'
const TAG_CONTEXT = '#2A2A2A'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function plain(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** Greedy word wrap by an average glyph width. Pure; good enough for a model's glance. */
export function wrapText(text, fontSize, width, maxLines) {
  const perLine = Math.max(4, Math.floor(width / (fontSize * 0.54)))
  const lines = []
  for (const para of String(text || '').split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const chunk = word.length > perLine ? `${word.slice(0, perLine - 1)}…` : word
      if (!line) line = chunk
      else if (line.length + 1 + chunk.length <= perLine) line += ` ${chunk}`
      else { lines.push(line); line = chunk }
      if (lines.length >= maxLines) break
    }
    if (line && lines.length < maxLines) lines.push(line)
    if (lines.length >= maxLines) break
  }
  const total = String(text || '').replace(/\s+/g, ' ').trim().length
  const shown = lines.join(' ').length
  if (lines.length && shown < total - 1) lines[lines.length - 1] = `${lines[lines.length - 1].replace(/…$/, '')}…`
  return lines
}

function shapeText(shape) {
  const p = shape.props || {}
  if (shape.type === 'document') {
    const title = p.title && p.title !== 'Untitled' ? `${p.title}\n` : ''
    return `${title}${plain(p.content || p.htmlContent)}`
  }
  if (shape.type === 'portal') return p.label || 'Canvas link'
  return plain(p.htmlContent || p.content || p.text || p.label || '')
}

function textCard(shape) {
  const { x, y } = shape
  const w = Math.max(1, num(shape.w, 200))
  const h = Math.max(1, num(shape.h, 80))
  const p = shape.props || {}
  let fill = '#FFFFFF'
  let stroke = 'rgba(0,0,0,0.18)'
  if (shape.type === 'note') fill = resolveNoteColor(p.color)
  if (shape.type === 'text') { fill = 'none'; stroke = 'none' }
  const fg = fill.startsWith?.('#') ? textColorForBackground(fill) : '#1A1A1A'
  const pad = Math.min(16, Math.max(4, Math.min(w, h) * 0.08))
  const fontSize = Math.max(10, Math.min(28, Math.min(w / 9, h / 3.2)))
  const lineH = fontSize * 1.25
  const maxLines = Math.max(1, Math.floor((h - pad * 2) / lineH))
  const lines = wrapText(shapeText(shape), fontSize, w - pad * 2, maxLines)
  let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${shape.type === 'mindnode' ? 10 : 4}" fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="1"/>`
  lines.forEach((line, i) => {
    svg += `<text x="${x + pad}" y="${y + pad + fontSize + i * lineH}" font-family="${FONT}" font-size="${fontSize.toFixed(1)}" fill="${esc(fg)}">${esc(line)}</text>`
  })
  return svg
}

function frame(shape) {
  const w = num(shape.w, 400)
  const h = num(shape.h, 300)
  const label = shape.props?.label || shape.props?.name || ''
  let svg = `<rect x="${shape.x}" y="${shape.y}" width="${w}" height="${h}" rx="4" fill="${esc(safeColor(shape.props?.background, 'none'))}" stroke="rgba(0,0,0,0.28)" stroke-width="1.5"/>`
  if (label) svg += `<text x="${shape.x + 4}" y="${shape.y - 8}" font-family="${FONT}" font-size="16" font-weight="600" fill="#555">${esc(label)}</text>`
  return svg
}

function shapeSvg(shape, shapes) {
  if (INVISIBLE_TYPES.has(shape.type)) return ''
  if (TEXT_CARD_TYPES.has(shape.type)) return textCard(shape)
  if (shape.type === 'frame') return frame(shape)
  try {
    return serializeShape(shape, 0, 0, shapes) || ''
  } catch {
    return `<rect x="${shape.x}" y="${shape.y}" width="${num(shape.w, 40)}" height="${num(shape.h, 40)}" fill="none" stroke="#999"/>`
  }
}

function boxOf(shape) {
  if (!shape) return null
  return { x: num(shape.x), y: num(shape.y), w: Math.max(1, num(shape.w, 1)), h: Math.max(1, num(shape.h, 1)) }
}

/** A map-pin marker: the tip sits on the point, the head above it, with a white ring. */
export function pinMarker(point, unit = 1) {
  const { x, y } = point
  const r = 10 * unit
  const head = y - 2.4 * r
  const path = `M ${x} ${y} L ${x - r * 0.8} ${head + r * 0.55} A ${r} ${r} 0 1 1 ${x + r * 0.8} ${head + r * 0.55} Z`
  return `<circle cx="${x}" cy="${y}" r="${18 * unit}" fill="${GLANCE_PIN}" opacity="0.14"/>`
    + `<path d="${path}" fill="${GLANCE_PIN}" stroke="#FFFFFF" stroke-width="${2 * unit}" stroke-linejoin="round"/>`
    + `<circle cx="${x}" cy="${head}" r="${r * 0.38}" fill="#FFFFFF"/>`
}

function svgOpen(plan) {
  const { crop, width, height } = plan
  return `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="${crop.x} ${crop.y} ${crop.w} ${crop.h}">`
}

/**
 * The glance as a schematic SVG string. Pure given the plan and live shapes
 * (by id). Frames first, connectors next, then everything else, then the
 * overlays. Used when the live canvas cannot be captured, and for the
 * board pictures on Home.
 */
export function buildGlanceSvg(plan, shapes) {
  const { crop } = plan
  const list = plan.shapeIds.map((id) => shapes[id]).filter(Boolean)
  const order = (s) => (s.type === 'frame' ? 0 : CONNECTOR_TYPES.has(s.type) ? 2 : 1)
  const sorted = [...list].sort((a, b) => order(a) - order(b) || num(a.zIndex) - num(b.zIndex))
  let body = ''
  for (const shape of sorted) body += shapeSvg(shape, shapes)
  return svgOpen(plan)
    + `<rect x="${crop.x}" y="${crop.y}" width="${crop.w}" height="${crop.h}" fill="#FFFFFF"/>`
    + `<g>${body}</g><g>${overlayMarks(plan, shapes)}</g></svg>`
}

/**
 * What goes over the captured boxes, on a transparent SVG: ink, arrows and
 * lines first, then the tags, outlines, ghosts and pin.
 */
export function buildGlanceOverlaySvg(plan, shapes) {
  let geometry = ''
  const strokes = plan.shapeIds.map((id) => shapes[id]).filter((s) => s && GEOMETRY_TYPES.has(s.type))
  for (const shape of strokes.sort((a, b) => num(a.zIndex) - num(b.zIndex))) geometry += shapeSvg(shape, shapes)
  return `${svgOpen(plan)}<g>${geometry}</g><g>${overlayMarks(plan, shapes)}</g></svg>`
}

/** Ids the live capture draws: everything but ink, connectors and groups. */
export function boxIds(plan, shapes) {
  return plan.shapeIds.filter((id) => shapes[id] && !GEOMETRY_TYPES.has(shapes[id].type) && !INVISIBLE_TYPES.has(shapes[id].type))
}

function overlayMarks(plan, shapes) {
  const { crop, scale } = plan
  const unit = 1 / (scale || 1) // one image px in board units
  let overlay = ''
  for (const ghost of plan.ghosts || []) {
    overlay += `<rect x="${ghost.x}" y="${ghost.y}" width="${ghost.w}" height="${ghost.h}" rx="${4 * unit}" fill="rgba(0,0,0,0.03)" stroke="${GHOST}" stroke-width="${2 * unit}" stroke-dasharray="${8 * unit},${6 * unit}" opacity="0.8"/>`
  }
  for (const was of plan.movedFrom || []) {
    overlay += `<rect x="${was.x}" y="${was.y}" width="${was.w}" height="${was.h}" rx="${4 * unit}" fill="none" stroke="${GLANCE_ACCENT}" stroke-width="${1.5 * unit}" stroke-dasharray="${6 * unit},${6 * unit}" opacity="0.55"/>`
  }
  for (const id of plan.outlined || []) {
    const b = boxOf(shapes[id])
    if (!b) continue
    const pad = 6 * unit
    overlay += `<rect x="${b.x - pad}" y="${b.y - pad}" width="${b.w + pad * 2}" height="${b.h + pad * 2}" rx="${6 * unit}" fill="none" stroke="${GLANCE_ACCENT}" stroke-width="${3 * unit}"/>`
  }
  const r = 11 * unit
  for (const tag of plan.tags || []) {
    const live = boxOf(shapes[tag.id])
    const at = live || { x: tag.x, y: tag.y }
    const cx = Math.min(Math.max(at.x - 2 * unit, crop.x + r + unit), crop.x + crop.w - r - unit)
    const cy = Math.min(Math.max(at.y - 2 * unit, crop.y + r + unit), crop.y + crop.h - r - unit)
    const fill = tag.status ? GLANCE_ACCENT : TAG_CONTEXT
    overlay += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#FFFFFF" stroke-width="${2 * unit}"/>`
    overlay += `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="${13 * unit}" font-weight="700" fill="#FFFFFF">${tag.n}</text>`
  }
  if (plan.marker) overlay += pinMarker(plan.marker, unit)
  return overlay
}

// ── Browser half ───────────────────────────────────────────────────────────

/** Load the capture code while the board is idle, so the first glance is not slow. */
export function warmGlance() {
  if (typeof window === 'undefined') return
  const run = () => import('./pngExporter.js').then((m) => m.warmBoardCapture()).catch(() => {})
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 3000 })
  else setTimeout(run, 1000)
}

const inlined = new Map()

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

async function fetchImageDataUrl(src) {
  return fetch(resolveAssetSrc(src))
    .then((res) => (res.ok ? res.blob() : null))
    .then((b) => (b ? blobToDataUrl(b) : null))
    .catch(() => null)
}

/**
 * SVG-as-image loads nothing external: turn image sources into data URLs first.
 * Pasted images are stored as a6-asset:// refs, which fetch() cannot load.
 */
export async function inlineImages(shapes, ids) {
  const out = { ...shapes }
  for (const id of ids) {
    const shape = shapes[id]
    const src = shape?.type === 'image' ? shape.props?.src : null
    if (typeof src !== 'string' || !src || src.startsWith('data:')) continue
    let data = inlined.get(src)
    if (!data) {
      data = await fetchImageDataUrl(src)
      if (data) {
        if (inlined.size > 40) inlined.clear()
        inlined.set(src, data)
      }
    }
    out[id] = { ...shape, props: { ...shape.props, src: data || '' } }
  }
  return out
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality))
}

async function svgImage(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    return await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('glance svg did not decode'))
      el.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * The board as drawn, cut to the plan's crop. Null when it cannot be captured
 * (the caller then draws the schematic).
 */
async function liveBoard(plan, shapes) {
  if (typeof document === 'undefined') return null
  const ids = boxIds(plan, shapes)
  if (!ids.length) {
    // Only ink and connectors: nothing to clone, a white board under the overlay.
    const blank = document.createElement('canvas')
    blank.width = plan.width
    blank.height = plan.height
    return blank
  }
  let timer
  try {
    // Module loads are not capture time: only the capture itself has the budget.
    const { captureBoardRegion, warmBoardCapture } = await import('./pngExporter.js')
    await warmBoardCapture()
    const capture = await Promise.race([
      captureBoardRegion(ids, plan.crop, { scale: plan.width / plan.crop.w }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), LIVE_CAPTURE_BUDGET_MS) }),
    ])
    return capture?.canvas || null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Draw a plan. Resolves `{ dataUrl, mime, bytes, ms, width, height, source }`;
 * `source` is `board` (the real canvas under the overlay) or `schematic`.
 * @param {object} plan from planGlance
 * @param {{ shapes: Record<string, object>, live?: boolean }} options live shapes by id;
 *   `live: false` skips the canvas capture and draws the schematic.
 */
export async function renderGlance(plan, { shapes, live = true }) {
  const started = performance.now()
  const canvas = document.createElement('canvas')
  canvas.width = plan.width
  canvas.height = plan.height
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, plan.width, plan.height)

  const board = live ? await liveBoard(plan, shapes) : null
  let source = 'schematic'
  if (board) {
    ctx.drawImage(board, 0, 0, plan.width, plan.height)
    ctx.drawImage(await svgImage(buildGlanceOverlaySvg(plan, shapes)), 0, 0, plan.width, plan.height)
    source = 'board'
  } else {
    const ready = await inlineImages(shapes, plan.shapeIds)
    ctx.drawImage(await svgImage(buildGlanceSvg(plan, ready)), 0, 0, plan.width, plan.height)
  }
  const [webp, png] = await Promise.all([canvasBlob(canvas, 'image/webp', 0.9), canvasBlob(canvas, 'image/png')])
  const candidates = [webp, png].filter((b) => b && (b.type === 'image/webp' || b.type === 'image/png'))
  const best = candidates.sort((a, b) => a.size - b.size)[0]
  if (!best) throw new Error('glance encode failed')
  const dataUrl = await blobToDataUrl(best)
  return { dataUrl, mime: best.type, bytes: best.size, ms: Math.round(performance.now() - started), width: plan.width, height: plan.height, source }
}
