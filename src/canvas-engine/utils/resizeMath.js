/**
 * Resize bbox math — Figma-style modifiers.
 *
 * Shift  = keep aspect (or release it when the shape defaults to proportional)
 * Option = resize from the center (opposite sides move together)
 */

export const CORNER_ANCHORS = new Set(['nw', 'ne', 'se', 'sw'])
export const EDGE_ANCHORS = new Set(['n', 'e', 's', 'w'])

const MIN_DIM = 20

export function freeResizeBbox(anchor, ob, totalDx, totalDy) {
  let { x, y, w, h } = ob
  if (anchor.includes('e')) w = Math.max(MIN_DIM, ob.w + totalDx)
  if (anchor.includes('s')) h = Math.max(MIN_DIM, ob.h + totalDy)
  if (anchor.includes('w')) {
    const rawW = ob.w - totalDx
    w = Math.max(MIN_DIM, rawW)
    x = rawW < MIN_DIM ? ob.x + ob.w - w : ob.x + totalDx
  }
  if (anchor.includes('n')) {
    const rawH = ob.h - totalDy
    h = Math.max(MIN_DIM, rawH)
    y = rawH < MIN_DIM ? ob.y + ob.h - h : ob.y + totalDy
  }
  return { x, y, w, h }
}

/**
 * Shift+corner: uniform scale from the opposite corner; cursor projects onto the diagonal.
 */
export function proportionalCornerBbox(anchor, ob, px, py) {
  const { x: ox, y: oy, w: ow, h: oh } = ob
  let fx, fy, v0x, v0y
  if (anchor === 'se') {
    fx = ox; fy = oy
    v0x = ow; v0y = oh
  } else if (anchor === 'nw') {
    fx = ox + ow; fy = oy + oh
    v0x = -ow; v0y = -oh
  } else if (anchor === 'ne') {
    fx = ox; fy = oy + oh
    v0x = ow; v0y = -oh
  } else if (anchor === 'sw') {
    fx = ox + ow; fy = oy
    v0x = -ow; v0y = oh
  } else {
    return null
  }
  const dvx = px - fx
  const dvy = py - fy
  const len2 = v0x * v0x + v0y * v0y
  if (len2 < 1e-8) return null
  let t = (dvx * v0x + dvy * v0y) / len2
  const minDim = Math.min(ow, oh)
  const minScale = minDim > 0 ? MIN_DIM / minDim : 0.01
  t = Math.max(minScale, t)
  const nw = Math.max(MIN_DIM, ow * t)
  const nh = Math.max(MIN_DIM, oh * t)
  if (anchor === 'se') return { x: ox, y: oy, w: nw, h: nh }
  if (anchor === 'nw') return { x: ox + ow - nw, y: oy + oh - nh, w: nw, h: nh }
  if (anchor === 'ne') return { x: ox, y: oy + oh - nh, w: nw, h: nh }
  if (anchor === 'sw') return { x: ox + ow - nw, y: oy, w: nw, h: nh }
  return null
}

function edgeRawScale(anchor, ow, oh, totalDx, totalDy, multiplier = 1) {
  if (anchor === 'e') return (ow + multiplier * totalDx) / ow
  if (anchor === 'w') return (ow - multiplier * totalDx) / ow
  if (anchor === 's') return (oh + multiplier * totalDy) / oh
  if (anchor === 'n') return (oh - multiplier * totalDy) / oh
  return null
}

/**
 * Shift+edge: keep aspect; center on the orthogonal axis.
 */
export function proportionalEdgeBbox(anchor, ob, totalDx, totalDy) {
  const { x: ox, y: oy, w: ow, h: oh } = ob
  if (!(ow > 0 && oh > 0)) return null
  const rawScale = edgeRawScale(anchor, ow, oh, totalDx, totalDy, 1)
  if (rawScale === null) return null
  const t = Math.max(MIN_DIM / ow, MIN_DIM / oh, rawScale)
  const w = Math.max(MIN_DIM, ow * t)
  const h = Math.max(MIN_DIM, oh * t)
  if (anchor === 'e') return { x: ox, y: oy + (oh - h) / 2, w, h }
  if (anchor === 'w') return { x: ox + ow - w, y: oy + (oh - h) / 2, w, h }
  if (anchor === 's') return { x: ox + (ow - w) / 2, y: oy, w, h }
  return { x: ox + (ow - w) / 2, y: oy + oh - h, w, h }
}

/**
 * Option/Alt: opposite sides move together so the center stays put.
 * Corner = inset/outset on both axes; edge = that axis only.
 */
export function centerResizeBbox(anchor, ob, totalDx, totalDy) {
  let dw = 0
  let dh = 0
  if (anchor.includes('e')) dw = totalDx
  if (anchor.includes('w')) dw = -totalDx
  if (anchor.includes('s')) dh = totalDy
  if (anchor.includes('n')) dh = -totalDy
  const w = Math.max(MIN_DIM, ob.w + 2 * dw)
  const h = Math.max(MIN_DIM, ob.h + 2 * dh)
  return {
    x: ob.x + ob.w / 2 - w / 2,
    y: ob.y + ob.h / 2 - h / 2,
    w,
    h,
  }
}

/** Option+Shift+corner: uniform scale about the center. */
export function centerProportionalCornerBbox(anchor, ob, px, py) {
  if (!CORNER_ANCHORS.has(anchor)) return null
  const cx = ob.x + ob.w / 2
  const cy = ob.y + ob.h / 2
  const v0x = (anchor.includes('e') ? 1 : -1) * (ob.w / 2)
  const v0y = (anchor.includes('s') ? 1 : -1) * (ob.h / 2)
  const len2 = v0x * v0x + v0y * v0y
  if (len2 < 1e-8) return null
  const rawT = ((px - cx) * v0x + (py - cy) * v0y) / len2
  const minDim = Math.min(ob.w, ob.h)
  const minScale = minDim > 0 ? MIN_DIM / minDim : 0.01
  const t = Math.max(minScale, rawT)
  const w = Math.max(MIN_DIM, ob.w * t)
  const h = Math.max(MIN_DIM, ob.h * t)
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}

/** Option+Shift+edge: aspect-locked scale about the center. */
export function centerProportionalEdgeBbox(anchor, ob, totalDx, totalDy) {
  const { x: ox, y: oy, w: ow, h: oh } = ob
  if (!(ow > 0 && oh > 0)) return null
  const rawScale = edgeRawScale(anchor, ow, oh, totalDx, totalDy, 2)
  if (rawScale === null) return null
  const t = Math.max(MIN_DIM / ow, MIN_DIM / oh, rawScale)
  const w = Math.max(MIN_DIM, ow * t)
  const h = Math.max(MIN_DIM, oh * t)
  return {
    x: ox + ow / 2 - w / 2,
    y: oy + oh / 2 - h / 2,
    w,
    h,
  }
}

export function isNonZeroRotation(rotationDeg) {
  const norm = (((rotationDeg ?? 0) % 360) + 360) % 360
  return norm > 1e-6 && norm < 360 - 1e-6
}

function rotatePointIntoLocal(px, py, ocx, ocy, cos, sin) {
  if (typeof px !== 'number' || typeof py !== 'number') return { x: px, y: py }
  const dx = px - ocx
  const dy = py - ocy
  return { x: ocx + dx * cos + dy * sin, y: ocy - dx * sin + dy * cos }
}

/**
 * Resize a rotated single shape in its local frame, shifting world (x, y) so the
 * opposite corner/edge (or center for Option-resize) stays pinned in world space.
 */
export function computeRotatedResizeBbox({
  anchor,
  origBbox,
  rotationDeg = 0,
  totalDx,
  totalDy,
  pageX,
  pageY,
  proportional = false,
  fromCenter = false,
}) {
  if (!isNonZeroRotation(rotationDeg)) {
    return computeResizeBbox({ anchor, origBbox, totalDx, totalDy, pageX, pageY, proportional, fromCenter })
  }
  const rad = (rotationDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const ocx = origBbox.x + origBbox.w / 2
  const ocy = origBbox.y + origBbox.h / 2
  const localDx = totalDx * cos + totalDy * sin
  const localDy = -totalDx * sin + totalDy * cos
  const localPtr = rotatePointIntoLocal(pageX, pageY, ocx, ocy, cos, sin)
  const localNext = computeResizeBbox({
    anchor,
    origBbox,
    totalDx: localDx,
    totalDy: localDy,
    pageX: localPtr.x,
    pageY: localPtr.y,
    proportional,
    fromCenter,
  })
  const dcx = localNext.x + localNext.w / 2 - ocx
  const dcy = localNext.y + localNext.h / 2 - ocy
  const ncx = ocx + dcx * cos - dcy * sin
  const ncy = ocy + dcx * sin + dcy * cos
  return { x: ncx - localNext.w / 2, y: ncy - localNext.h / 2, w: localNext.w, h: localNext.h }
}

/**
 * @param {{
 *   anchor: string,
 *   origBbox: { x: number, y: number, w: number, h: number },
 *   totalDx: number,
 *   totalDy: number,
 *   pageX?: number,
 *   pageY?: number,
 *   proportional?: boolean,
 *   fromCenter?: boolean,
 * }} opts
 */
export function computeResizeBbox({
  anchor,
  origBbox,
  totalDx,
  totalDy,
  pageX,
  pageY,
  proportional = false,
  fromCenter = false,
}) {
  if (fromCenter && proportional && CORNER_ANCHORS.has(anchor)) {
    return centerProportionalCornerBbox(anchor, origBbox, pageX, pageY)
      ?? centerResizeBbox(anchor, origBbox, totalDx, totalDy)
  }
  if (fromCenter && proportional && EDGE_ANCHORS.has(anchor)) {
    return centerProportionalEdgeBbox(anchor, origBbox, totalDx, totalDy)
      ?? centerResizeBbox(anchor, origBbox, totalDx, totalDy)
  }
  if (fromCenter) {
    return centerResizeBbox(anchor, origBbox, totalDx, totalDy)
  }
  if (proportional && CORNER_ANCHORS.has(anchor)) {
    return proportionalCornerBbox(anchor, origBbox, pageX, pageY)
      ?? freeResizeBbox(anchor, origBbox, totalDx, totalDy)
  }
  if (proportional && EDGE_ANCHORS.has(anchor)) {
    return proportionalEdgeBbox(anchor, origBbox, totalDx, totalDy)
      ?? freeResizeBbox(anchor, origBbox, totalDx, totalDy)
  }
  return freeResizeBbox(anchor, origBbox, totalDx, totalDy)
}
