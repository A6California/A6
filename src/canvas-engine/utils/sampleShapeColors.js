/**
 * Exact hex color sampling for canvas shapes and rendered images.
 *
 * - For board shapes (note, primitive, text, frame, arrow, document, mindnode):
 *   resolves the exact rendered #rrggbb hex for fill, stroke, text, and inline
 *   <mark data-color> highlights.
 * - For images: draws the rendered <img> to an offscreen <canvas>, accounts for
 *   crop/pan/fit/matteFrame via layoutFromShape, and extracts exact pixel hexes
 *   using dominant-bucket median RGB (ignoring text and anti-aliased edges).
 */

import { imageClipOffsetInShape, layoutFromShape } from './imageFill.js'
import { contrastHex, readShapeColors, rgbToHex } from './sampleShapeColorsCore.js'
import { resolveAssetSrc } from '../../lib/asset-src.js'

export { extractInlineMarkHexes, normalizeHexColor, readShapeColors, rgbToHex } from './sampleShapeColorsCore.js'

function medianOf(sorted) {
  return sorted[Math.floor(sorted.length / 2)]
}

function bucketPixels(rgba, w, h) {
  const totalPixels = w * h
  const step = Math.max(1, Math.floor(totalPixels / 2500))
  const buckets = new Map()
  let sampled = 0
  for (let px = 0; px < totalPixels; px += step) {
    const i = px * 4
    if (rgba[i + 3] < 200) continue
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    let entry = buckets.get(key)
    if (!entry) {
      entry = { rs: [], gs: [], bs: [], count: 0 }
      buckets.set(key, entry)
    }
    entry.rs.push(r)
    entry.gs.push(g)
    entry.bs.push(b)
    entry.count += 1
    sampled += 1
  }
  return { buckets, sampled }
}

function summarizeBucket(bucket, sampled) {
  const rs = [...bucket.rs].sort((a, b) => a - b)
  const gs = [...bucket.gs].sort((a, b) => a - b)
  const bs = [...bucket.bs].sort((a, b) => a - b)
  const r = medianOf(rs)
  const g = medianOf(gs)
  const b = medianOf(bs)
  const hex = rgbToHex(r, g, b)
  return {
    hex,
    rgb: [r, g, b],
    coverage: sampled > 0 ? Math.round((bucket.count / sampled) * 1000) / 1000 : 0,
    contrastText: contrastHex(hex),
  }
}

/**
 * Exact dominant pixel color in a rectangular RGBA buffer.
 * Uses 16-step RGB bucket voting + median within the winning bucket so overlaid
 * text, icons, or rounded-corner pixels do not skew the sampled hex.
 */
export function extractDominantHexFromPixels(rgba, w, h) {
  const { buckets, sampled } = bucketPixels(rgba, w, h)
  if (!sampled) return null
  let best = null
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) best = entry
  }
  return best ? summarizeBucket(best, sampled) : null
}

function rgbDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** Extract up to `maxColors` visually distinct dominant hexes from an RGBA buffer. */
export function extractPaletteFromPixels(rgba, w, h, maxColors = 6) {
  const { buckets, sampled } = bucketPixels(rgba, w, h)
  if (!sampled) return []
  const ranked = [...buckets.values()].sort((a, b) => b.count - a.count)
  const picked = []
  for (const bucket of ranked) {
    if (picked.length >= maxColors) break
    const summary = summarizeBucket(bucket, sampled)
    if (picked.every((other) => rgbDistance(other.rgb, summary.rgb) >= 20)) {
      picked.push(summary)
    }
  }
  return picked
}

const hasNumericDimension = (v) => v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))

function normalizedLocalRegion(region, sw, sh) {
  const rx = Number(region?.rx ?? 0.5)
  const ry = Number(region?.ry ?? 0.5)
  const hasBox = hasNumericDimension(region?.rw) && hasNumericDimension(region?.rh)
  const lw = hasBox ? Math.max(4, Number(region.rw) * sw) : 12
  const lh = hasBox ? Math.max(4, Number(region.rh) * sh) : 12
  return {
    lx: hasBox ? rx * sw : rx * sw - lw / 2,
    ly: hasBox ? ry * sh : ry * sh - lh / 2,
    lw,
    lh,
    isBox: hasBox,
  }
}

function unrotateRectToLocal(rect, shape) {
  const sw = Math.max(1, Number(shape.w) || 1)
  const sh = Math.max(1, Number(shape.h) || 1)
  const rw = Math.max(0, Number(rect.w) || 0)
  const rh = Math.max(0, Number(rect.h) || 0)
  const rot = Number(shape.rotation) || 0
  if (!rot) {
    return {
      lx: rect.x - shape.x,
      ly: rect.y - shape.y,
      lw: Math.max(4, rw),
      lh: Math.max(4, rh),
      isBox: true,
    }
  }
  const rad = (rot * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const dx = (rect.x + rw / 2) - (shape.x + sw / 2)
  const dy = (rect.y + rh / 2) - (shape.y + sh / 2)
  const lcx = sw / 2 + dx * cos + dy * sin
  const lcy = sh / 2 - dx * sin + dy * cos
  const lw = Math.max(4, rw * Math.abs(cos) + rh * Math.abs(sin))
  const lh = Math.max(4, rw * Math.abs(sin) + rh * Math.abs(cos))
  return { lx: lcx - lw / 2, ly: lcy - lh / 2, lw, lh, isBox: true }
}

function shapeLocalRegion(region, shape) {
  if (region?.rect) return unrotateRectToLocal(region.rect, shape)
  const sw = Math.max(1, Number(shape.w) || 1)
  const sh = Math.max(1, Number(shape.h) || 1)
  return normalizedLocalRegion(region, sw, sh)
}

function imageBitmapTransform(shape, naturalW, naturalH) {
  const clip = imageClipOffsetInShape(shape)
  const withDims = { ...shape, props: { ...(shape.props || {}), naturalW, naturalH } }
  const { layout } = layoutFromShape(withDims)
  const imgLeft = layout ? (clip.vw - layout.imgW) / 2 + layout.panX : 0
  const imgTop = layout ? (clip.vh - layout.imgH) / 2 + layout.panY : 0
  const scale = layout ? layout.s : clip.vw / Math.max(1, naturalW)
  return { ox: clip.ox + imgLeft, oy: clip.oy + imgTop, scale }
}

/**
 * Map a page-space rect or shape-relative { rx, ry, rw?, rh? } region into
 * natural bitmap pixel coordinates, respecting crop, pan, fit, and matteFrame.
 */
export function regionToImagePixelBox(region, shape, naturalW, naturalH) {
  const { lx, ly, lw, lh, isBox } = shapeLocalRegion(region, shape)
  const padX = isBox ? lw * 0.15 : 0
  const padY = isBox ? lh * 0.15 : 0
  const { ox, oy, scale } = imageBitmapTransform(shape, naturalW, naturalH)
  const sx = Math.max(0, Math.min(naturalW - 1, Math.floor((lx + padX - ox) / scale)))
  const sy = Math.max(0, Math.min(naturalH - 1, Math.floor((ly + padY - oy) / scale)))
  const sw = Math.max(1, Math.min(naturalW - sx, Math.ceil(Math.max(2, lw - padX * 2) / scale)))
  const sh = Math.max(1, Math.min(naturalH - sy, Math.ceil(Math.max(2, lh - padY * 2) / scale)))
  return { sx, sy, sw, sh }
}

const IMAGE_LOAD_TIMEOUT_MS = 5000

function escapeAttrValue(value) {
  const raw = String(value ?? '')
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(raw)
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function findLoadedImageEl(shapeId) {
  if (typeof document === 'undefined') return null
  const imgs = document.querySelectorAll(`.nce-shape[data-id="${escapeAttrValue(shapeId)}"] img`)
  for (const el of imgs) {
    if (el.complete && el.naturalWidth > 0) return el
  }
  return null
}

function loadImageElement(src, timeoutMs = IMAGE_LOAD_TIMEOUT_MS) {
  if (typeof Image === 'undefined' || !src) return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      img.onload = null
      img.onerror = null
      resolve(value)
    }
    timer = setTimeout(() => finish(null), timeoutMs)
    img.crossOrigin = 'anonymous'
    img.onload = () => finish(img.naturalWidth > 0 ? img : null)
    img.onerror = () => finish(null)
    img.src = src
  })
}

function resolveShapeImageSrc(shape, liveEl, fallbackSrc) {
  return resolveAssetSrc(shape.props?.src || fallbackSrc || liveEl?.currentSrc || liveEl?.src || '')
}

function drawElementToCanvas(el) {
  const nw = el.naturalWidth
  const nh = el.naturalHeight
  const scale = Math.min(1, 640 / Math.max(nw, nh))
  const cw = Math.max(1, Math.round(nw * scale))
  const ch = Math.max(1, Math.round(nh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(el, 0, 0, cw, ch)
  return { ctx, cw, ch, nw, nh, scale }
}

async function renderImageToCanvas(shape, { forceCorsReload = false, fallbackSrc = '' } = {}) {
  const liveEl = forceCorsReload ? null : findLoadedImageEl(shape.id)
  const resolvedSrc = resolveShapeImageSrc(shape, liveEl, fallbackSrc)
  const el = liveEl || (await loadImageElement(resolvedSrc))
  if (!el) return null
  const rendered = drawElementToCanvas(el)
  return rendered ? { ...rendered, fromDom: Boolean(liveEl), src: resolvedSrc } : null
}

function isSecurityError(err) {
  return err?.name === 'SecurityError' || /tainted/i.test(String(err?.message || ''))
}

function readImageSamples(rendered, shape, regions, maxColors) {
  const out = { id: shape.id, type: 'image' }
  if (Array.isArray(regions) && regions.length) {
    out.regions = regions.map((r) => sampleRegionFromCanvas(rendered, r, shape)).filter(Boolean)
    return out
  }
  const full = rendered.ctx.getImageData(0, 0, rendered.cw, rendered.ch).data
  out.palette = extractPaletteFromPixels(full, rendered.cw, rendered.ch, maxColors)
  return out
}

function sampleRegionFromCanvas(rendered, region, shape) {
  const box = regionToImagePixelBox(region, shape, rendered.nw, rendered.nh)
  const sx = Math.max(0, Math.min(rendered.cw - 1, Math.floor(box.sx * rendered.scale)))
  const sy = Math.max(0, Math.min(rendered.ch - 1, Math.floor(box.sy * rendered.scale)))
  const sw = Math.max(1, Math.min(rendered.cw - sx, Math.ceil(box.sw * rendered.scale)))
  const sh = Math.max(1, Math.min(rendered.ch - sy, Math.ceil(box.sh * rendered.scale)))
  const data = rendered.ctx.getImageData(sx, sy, sw, sh).data
  const picked = extractDominantHexFromPixels(data, sw, sh)
  if (!picked) return null
  return {
    ...(region.label ? { label: region.label } : {}),
    ...picked,
  }
}

async function sampleOneImage(shape, regions, maxColors) {
  const rendered = await renderImageToCanvas(shape)
  if (!rendered) return { id: shape.id, error: 'Image pixels are not readable in this window' }
  try {
    return readImageSamples(rendered, shape, regions, maxColors)
  } catch (err) {
    if (!rendered.fromDom || !isSecurityError(err)) {
      return { id: shape.id, error: 'Image pixel read blocked (cross-origin)' }
    }
  }
  const retried = await renderImageToCanvas(shape, { forceCorsReload: true, fallbackSrc: rendered.src })
  if (!retried) return { id: shape.id, error: 'Image pixel read blocked (cross-origin)' }
  try {
    return readImageSamples(retried, shape, regions, maxColors)
  } catch {
    return { id: shape.id, error: 'Image pixel read blocked (cross-origin)' }
  }
}

/** Browser-side handler for the `sample_colors` client-bridge action. */
export async function sampleColorsInBrowser(editor, params = {}) {
  const shapeIds = Array.isArray(params.shapeIds) ? params.shapeIds : []
  const regionsByShape = params.regionsByShape && typeof params.regionsByShape === 'object' ? params.regionsByShape : {}
  const maxColors = Math.max(1, Math.min(12, Number(params.maxColors) || 6))

  const allIds = [...new Set([...shapeIds, ...Object.keys(regionsByShape)])]
  const shapes = []
  const images = []
  for (const id of allIds) {
    const shape = editor?.getShape?.(id)
    if (!shape) continue
    if (shape.type === 'image') {
      images.push(await sampleOneImage(shape, regionsByShape[id], maxColors))
    } else {
      const colors = readShapeColors(shape)
      if (colors) shapes.push(colors)
    }
  }
  return { shapes, images }
}
