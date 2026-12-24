/**
 * Image "fill" framing: fixed outer frame (shape w×h), bitmap panned/scaled inside clip.
 * Used by ImageShape, pointer interaction, and SVG export.
 */

import {
  CONTENT_FIRST_PREVIEW_MAX_LEN,
  getContentFirstImagePreview,
} from './contentFirstImagePreview.js'

/** White matte padding — must match canvas-engine.css (.nce-image--matte) */
export const MATTE_PADDING = { top: 0, sides: 0, bottom: 50 }

/** Max characters for matte footer (about two lines at default font size). */
export const MATTE_CAPTION_MAX_LEN = 100

/**
 * Label for the matte frame footer: explicit title, then content-first vision
 * text (OCR / semantic title before “photo of a sticky note…”), then alt.
 * @param {{ props?: Record<string, unknown>, meta?: Record<string, unknown> }} shape
 */
export function getImageMatteCaption(shape) {
  const p = shape.props || {}
  const m = shape.meta || {}
  return getContentFirstImagePreview(
    {
      matteTitle: p.matteTitle,
      matteCaption: p.matteCaption,
      visualSummary: m.visualSummary,
      visualSummaryDetailed: m.visualSummaryDetailed,
      alt: p.alt,
    },
    MATTE_CAPTION_MAX_LEN || CONTENT_FIRST_PREVIEW_MAX_LEN,
  )
}

/** Max long side when placing images (paste / drop) — keep in sync with CanvasRoot + NativeCanvasView */
export const DEFAULT_IMAGE_PLACE_MAX = 600

/**
 * Outer w×h for an image shape showing the full bitmap at fill scale 1 (cover fits exactly in inner viewport).
 * @param {number} nw
 * @param {number} nh
 * @param {boolean} [matteFrame]
 */
export function defaultImageFrameDimensions(nw, nh, matteFrame) {
  if (!nw || !nh) return null
  const s = Math.min(1, DEFAULT_IMAGE_PLACE_MAX / Math.max(nw, nh))
  const innerW = Math.round(nw * s)
  const innerH = Math.round(nh * s)
  if (matteFrame) {
    return {
      w: innerW + MATTE_PADDING.sides * 2,
      h: innerH + MATTE_PADDING.top + MATTE_PADDING.bottom,
    }
  }
  return { w: innerW, h: innerH }
}

/** True when a shape rotation is within 0.01° of 0° (modulo 360°). */
export function isEffectivelyUnrotated(rotation) {
  const r = Number(rotation) || 0
  const rot = ((r % 360) + 360) % 360
  return rot < 0.01 || rot > 359.99
}

function baseFitScale(nw, nh, vw, vh, mode) {
  return mode === 'contain' ? Math.min(vw / nw, vh / nh) : Math.max(vw / nw, vh / nh)
}

/**
 * Page-space center of the visible bitmap (rotation-aware; matches CSS rotate on .nce-shape).
 * @param {{ x: number, y: number, w: number, h: number, rotation?: number, props?: Record<string, unknown> }} shape
 */
export function computeImageBitmapCenterPage(shape) {
  const rot = (((shape.rotation ?? 0) % 360) + 360) % 360
  const th = (rot * Math.PI) / 180
  const c = Math.cos(th)
  const si = Math.sin(th)
  const hcw = shape.w / 2
  const hch = shape.h / 2
  const clip = imageClipOffsetInShape(shape)

  if (hasImageWorldAnchor(shape.props) && isEffectivelyUnrotated(shape.rotation)) {
    return {
      cx: Number(shape.props.imageWorldCX) || 0,
      cy: Number(shape.props.imageWorldCY) || 0,
    }
  }

  let lx = clip.ox + clip.vw / 2
  let ly = clip.oy + clip.vh / 2
  const { layout } = layoutFromShape(shape)
  if (layout) {
    lx += layout.panX
    ly += layout.panY
  } else {
    lx += Number(shape.props?.imagePanX) || 0
    ly += Number(shape.props?.imagePanY) || 0
  }

  const dx = lx - hcw
  const dy = ly - hch
  const rx = dx * c - dy * si
  const ry = dx * si + dy * c
  return { cx: shape.x + hcw + rx, cy: shape.y + hch + ry }
}

/**
 * Top-left (shape.x, shape.y) so the inner clip center lands at (pageCx, pageCy) after CSS rotate.
 * @param {{ w: number, h: number, rotation?: number, props?: { matteFrame?: boolean } }} shape — target dimensions / matte / rotation
 * @param {number} pageCx
 * @param {number} pageCy
 */
export function shapePositionForClipCenterOnPage(shape, pageCx, pageCy) {
  const rot = (((shape.rotation ?? 0) % 360) + 360) % 360
  const th = (rot * Math.PI) / 180
  const c = Math.cos(th)
  const si = Math.sin(th)
  const nw = shape.w
  const nh = shape.h
  const hcw = nw / 2
  const hch = nh / 2
  const clip = imageClipOffsetInShape(shape)
  const lx = clip.ox + clip.vw / 2
  const ly = clip.oy + clip.vh / 2
  const dx = lx - hcw
  const dy = ly - hch
  const rx = dx * c - dy * si
  const ry = dx * si + dy * c
  return {
    x: pageCx - hcw - rx,
    y: pageCy - hch - ry,
  }
}

/**
 * Inner viewport (photo area) in shape-local pixels.
 * @param {{ w: number, h: number, props?: { matteFrame?: boolean } }} shape
 */
export function imageViewportPx(shape) {
  const w = shape.w
  const h = shape.h
  if (shape.props?.matteFrame) {
    return {
      vw: Math.max(1, w - MATTE_PADDING.sides * 2),
      vh: Math.max(1, h - MATTE_PADDING.top - MATTE_PADDING.bottom),
    }
  }
  return { vw: Math.max(1, w), vh: Math.max(1, h) }
}

/**
 * @param {number} nw
 * @param {number} nh
 * @param {number} vw
 * @param {number} vh
 * @param {number} fillScale >= 1
 * @param {number} panX shape-local px from center
 * @param {number} panY shape-local px from center
 */
export function computeImageFillLayout(nw, nh, vw, vh, fillScale, panX, panY, mode = 'cover') {
  if (!nw || !nh || !vw || !vh) return null
  const fs = Math.max(1, fillScale)
  const cover = Math.max(vw / nw, vh / nh)
  const contain = Math.min(vw / nw, vh / nh)
  const s = (mode === 'contain' ? contain : cover) * fs
  const imgW = nw * s
  const imgH = nh * s
  const maxPanX = Math.max(0, (imgW - vw) / 2)
  const maxPanY = Math.max(0, (imgH - vh) / 2)
  const px = clamp(panX, -maxPanX, maxPanX)
  const py = clamp(panY, -maxPanY, maxPanY)
  return { imgW, imgH, vw, vh, maxPanX, maxPanY, panX: px, panY: py, cover, s }
}

export function clamp(n, a, b) {
  return Math.min(b, Math.max(a, n))
}

/**
 * Page-space delta (dx, dy) in parent/page coords → shape-local axes (x = along shape width).
 * @param {number} dxPage
 * @param {number} dyPage
 * @param {number} rotationDeg CSS rotation on shape (deg)
 */
export function pageDeltaToShapeLocal(dxPage, dyPage, rotationDeg) {
  const th = ((rotationDeg ?? 0) * Math.PI) / 180
  const c = Math.cos(th)
  const si = Math.sin(th)
  const alongW = dxPage * c + dyPage * si
  const alongH = -dxPage * si + dyPage * c
  return { alongW, alongH }
}

/**
 * Layout from persisted shape props (natural dimensions optional).
 * @param {{ w: number, h: number, rotation?: number, props?: Record<string, unknown> }} shape
 */
/** Top-left of the photo viewport inside shape-local coords (for SVG export). */
export function imageClipOffsetInShape(shape) {
  const { vw, vh } = imageViewportPx(shape)
  if (shape.props?.matteFrame) {
    return { ox: MATTE_PADDING.sides, oy: MATTE_PADDING.top, vw, vh }
  }
  return { ox: 0, oy: 0, vw, vh }
}

export function layoutFromShape(shape) {
  const nw = Number(shape.props?.naturalW) || 0
  const nh = Number(shape.props?.naturalH) || 0
  const { vw, vh } = imageViewportPx(shape)
  const fillScale = Number(shape.props?.imageFillScale) || 1
  const panX = Number(shape.props?.imagePanX) || 0
  const panY = Number(shape.props?.imagePanY) || 0
  if (!nw || !nh) return { nw, nh, vw, vh, layout: null }
  const mode = shape.props?.fit === 'contain' ? 'contain' : 'cover'
  const layout = computeImageFillLayout(nw, nh, vw, vh, fillScale, panX, panY, mode)
  return { nw, nh, vw, vh, layout }
}

// ── Page-anchored framing (adjust crop by moving/resizing shape; bitmap fixed on canvas) ──

export function hasImageWorldAnchor(props) {
  const w = Number(props?.imageWorldW) || 0
  const h = Number(props?.imageWorldH) || 0
  return w > 1 && h > 1
}

/** World-anchored layout only when rotation is 0 (page axes = shape-local axes). */
export function canUseImageWorldAnchor(shape) {
  return hasImageWorldAnchor(shape.props) && isEffectivelyUnrotated(shape.rotation)
}

/**
 * Image position/size for viewport-inner (rotation 0): bitmap stays fixed in page space while shape moves.
 * @returns {{ vw: number, vh: number, ox: number, oy: number, imgLeft: number, imgTop: number, imgW: number, imgH: number } | null}
 */
export function layoutWorldInViewport(shape) {
  if (!canUseImageWorldAnchor(shape)) return null
  const p = shape.props
  const IW = Number(p.imageWorldW) || 0
  const IH = Number(p.imageWorldH) || 0
  const CX = Number(p.imageWorldCX) || 0
  const CY = Number(p.imageWorldCY) || 0
  const clip = imageClipOffsetInShape(shape)
  const Vtx = shape.x + clip.ox
  const Vty = shape.y + clip.oy
  return {
    vw: clip.vw,
    vh: clip.vh,
    ox: clip.ox,
    oy: clip.oy,
    imgLeft: CX - IW / 2 - Vtx,
    imgTop: CY - IH / 2 - Vty,
    imgW: IW,
    imgH: IH,
  }
}

/** Snapshot current pan/zoom as page-anchored rect (call when entering framing mode). */
export function initImageWorldFromLegacy(shape) {
  const { layout, nw, nh } = layoutFromShape(shape)
  if (!layout || !nw || !nh) return null
  const clip = imageClipOffsetInShape(shape)
  const CX = shape.x + clip.ox + clip.vw / 2 + layout.panX
  const CY = shape.y + clip.oy + clip.vh / 2 + layout.panY
  return {
    imageWorldCX: CX,
    imageWorldCY: CY,
    imageWorldW: layout.imgW,
    imageWorldH: layout.imgH,
  }
}

/**
 * Props to stamp when entering crop/framing. Unrotated images get a page
 * anchor so moving the frame crops without moving the bitmap.
 */
export function framingPropsForEnter(shape) {
  const next = { ...shape.props }
  if (isEffectivelyUnrotated(shape.rotation)) {
    const world = initImageWorldFromLegacy(shape)
    if (world) Object.assign(next, world)
  }
  return next
}

/**
 * Natural-image point currently sitting at the viewport center.
 * Used to keep a crop stable across frame resizes.
 */
export function imagePointAtViewportCenter(shape) {
  const { layout, nw, nh } = layoutFromShape(shape)
  if (!layout || !nw || !nh || !layout.s) return null
  return {
    nx: nw / 2 - layout.panX / layout.s,
    ny: nh / 2 - layout.panY / layout.s,
  }
}

/**
 * After crop, pan is stored in viewport pixels. Resizing the frame changes
 * cover (bitmap scale) — if pan stays put the subject slides inside the
 * borders. Scale pan by the cover ratio so the same image point stays centered.
 *
 * @param {{ w: number, h: number, props?: Record<string, unknown> }} shape — size/props BEFORE resize
 * @param {number} nextW
 * @param {number} nextH
 * @returns {{ imagePanX: number, imagePanY: number, imageFillScale: number } | null}
 */
export function scaleImageFillForResize(shape, nextW, nextH) {
  const props = shape.props || {}
  const nw = Number(props.naturalW) || 0
  const nh = Number(props.naturalH) || 0
  if (!nw || !nh) return null
  const oldVp = imageViewportPx(shape)
  const newVp = imageViewportPx({ ...shape, w: nextW, h: nextH })
  if (Math.min(oldVp.vw, oldVp.vh, newVp.vw, newVp.vh) < 1) return null
  const mode = props.fit === 'contain' ? 'contain' : 'cover'
  const oldScale = baseFitScale(nw, nh, oldVp.vw, oldVp.vh, mode)
  const newScale = baseFitScale(nw, nh, newVp.vw, newVp.vh, mode)
  if (oldScale <= 0 || newScale <= 0) return null
  const k = newScale / oldScale
  const fillScale = Math.max(1, Number(props.imageFillScale) || 1)
  const panX = (Number(props.imagePanX) || 0) * k
  const panY = (Number(props.imagePanY) || 0) * k
  const layout = computeImageFillLayout(nw, nh, newVp.vw, newVp.vh, fillScale, panX, panY, mode)
  if (!layout) return { imagePanX: panX, imagePanY: panY, imageFillScale: fillScale }
  return {
    imagePanX: layout.panX,
    imagePanY: layout.panY,
    imageFillScale: fillScale,
  }
}

/**
 * Fit mode and zoom for a committed crop, given the bitmap's page scale `s`.
 * A 'contain' picture (a sketch or page Em placed whole) keeps contain only
 * while the bitmap still leaves room inside the frame. Once the crop frame
 * cuts into the bitmap, the crop fills the frame: cover. Measuring a
 * contain picture against cover (or the reverse) zooms it on commit.
 */
function committedFit(fit, s, nw, nh, vw, vh) {
  const cover = Math.max(vw / nw, vh / nh)
  const contain = Math.min(vw / nw, vh / nh)
  // Still whole (no cut into the bitmap) or still leaving room: stay contain.
  if (fit === 'contain' && (s < cover - 1e-6 || s <= contain + 1e-6)) {
    return { mode: 'contain', fillScale: Math.max(1, s / contain) }
  }
  return { mode: 'cover', fillScale: Math.max(1, s / cover) }
}

/** Convert world anchor back to legacy pan/fill for normal mode / export fallback. */
export function legacyPropsFromImageWorld(shape) {
  const nw = Number(shape.props?.naturalW) || 0
  const nh = Number(shape.props?.naturalH) || 0
  const p = shape.props
  const IW = Number(p.imageWorldW) || 0
  const IH = Number(p.imageWorldH) || 0
  const CX = Number(p.imageWorldCX) || 0
  const CY = Number(p.imageWorldCY) || 0
  if (!nw || !nh || !IW || !IH) return null
  const clip = imageClipOffsetInShape(shape)
  const { vw, vh } = clip
  const { mode, fillScale } = committedFit(p.fit, IW / nw, nw, nh, vw, vh)
  const VCx = shape.x + clip.ox + vw / 2
  const VCy = shape.y + clip.oy + vh / 2
  let panX = CX - VCx
  let panY = CY - VCy
  const layout = computeImageFillLayout(nw, nh, vw, vh, fillScale, panX, panY, mode)
  if (layout) {
    panX = layout.panX
    panY = layout.panY
  }
  // `undefined` values let store.mergeShapeProps remove keys (plain `{...a,...b}` cannot unset).
  return {
    ...p,
    fit: p.fit === 'contain' ? mode : p.fit,
    imageFillScale: fillScale,
    imagePanX: panX,
    imagePanY: panY,
    imageWorldCX: undefined,
    imageWorldCY: undefined,
    imageWorldW: undefined,
    imageWorldH: undefined,
  }
}

/** Same as layoutWorldInViewport but export-relative (subtract bundle origin ox, oy). */
export function layoutWorldInViewportExport(shape, originOx, originOy) {
  if (!canUseImageWorldAnchor(shape)) return null
  const p = shape.props
  const IW = Number(p.imageWorldW) || 0
  const IH = Number(p.imageWorldH) || 0
  const CX = (Number(p.imageWorldCX) || 0) - originOx
  const CY = (Number(p.imageWorldCY) || 0) - originOy
  const xr = shape.x - originOx
  const yr = shape.y - originOy
  const clip = imageClipOffsetInShape(shape)
  const Vtx = xr + clip.ox
  const Vty = yr + clip.oy
  return {
    vw: clip.vw,
    vh: clip.vh,
    ox: clip.ox,
    oy: clip.oy,
    imgLeft: CX - IW / 2 - Vtx,
    imgTop: CY - IH / 2 - Vty,
    imgW: IW,
    imgH: IH,
  }
}
