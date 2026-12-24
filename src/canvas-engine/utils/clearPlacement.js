/**
 * Where a new shape can land without covering what is already on the board.
 *
 * Used for images added from the toolbar Image button or pasted: the viewport centre is
 * the preferred spot, and when something is there the image moves to the
 * nearest clear spot instead of stacking on top of it.
 */

import { HIDDEN_PAGE_ID } from './writtenShapes.js'

const OBSTACLE_SKIP = new Set(['arrow', 'draw', 'highlight', 'frame', 'comment'])

function overlaps(a, b, gap) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x
    && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
}

function toShapesById(shapes) {
  if (!Array.isArray(shapes)) return shapes || {}
  const map = {}
  for (const s of shapes) {
    if (s?.id != null) map[s.id] = s
  }
  return map
}

function isCollapsedMindNode(shapesById, shape) {
  if (shape?.type !== 'mindnode') return false
  let cur = shape
  const seen = new Set()
  while (cur?.meta?.mindmap?.parentId != null) {
    const pid = cur.meta.mindmap.parentId
    if (seen.has(pid)) break
    seen.add(pid)
    const parent = shapesById[pid]
    if (!parent || parent.type !== 'mindnode' || !parent.meta?.mindmap) return false
    if (parent.meta.mindmap.collapsed) return true
    cur = parent
  }
  return false
}

function isObstacle(shapesById, s, currentPageId, skip) {
  if (!s || skip.has(s.type)) return false
  if (!Number.isFinite(s.w) || !Number.isFinite(s.h)) return false
  if (s.pageId === HIDDEN_PAGE_ID) return false
  if (currentPageId != null && s.pageId !== currentPageId) return false
  return !isCollapsedMindNode(shapesById, s)
}

/**
 * Boxes of the shapes a new item must not cover. Frames are backdrops, not
 * obstacles, unless the caller names its own types to `skip`.
 */
export function obstacleRects(shapes, currentPageId, skip = OBSTACLE_SKIP) {
  const shapesById = toShapesById(shapes)
  return Object.values(shapesById)
    .filter((s) => isObstacle(shapesById, s, currentPageId, skip))
    .map((s) => ({ x: s.x, y: s.y, w: s.w, h: s.h }))
}

/**
 * Top-left for a w×h box centred on `center`, shifted to the nearest spot that
 * clears every obstacle by `gap`. Searches outward in rings of `step`.
 * With `within` (a page-space rect, e.g. the visible board) a spot inside it
 * wins over any outside it; if none is free inside, the nearest free spot
 * outside is used, and the preferred spot if the board is that crowded.
 *
 * @param {Array<{x:number,y:number,w:number,h:number}>} obstacles
 * @param {{w:number,h:number}} size
 * @param {{x:number,y:number}} center
 * @param {{gap?:number,step?:number,maxRings?:number,within?:{x:number,y:number,w:number,h:number}}} [opts]
 * @returns {{x:number,y:number}}
 */
export function findClearPlacement(obstacles, size, center, opts = {}) {
  const home = { x: center.x - size.w / 2, y: center.y - size.h / 2 }
  const inside = opts.within ? searchRings(obstacles, size, home, opts, opts.within) : null
  return inside ?? searchRings(obstacles, size, home, opts, null) ?? home
}

function searchRings(obstacles, size, home, { gap = 24, step = 40, maxRings = 60 }, within) {
  const fits = (x, y) => {
    if (within && (x < within.x || y < within.y || x + size.w > within.x + within.w || y + size.h > within.y + within.h)) return false
    return !obstacles.some((o) => overlaps({ x, y, w: size.w, h: size.h }, o, gap))
  }
  if (fits(home.x, home.y)) return home
  for (let ring = 1; ring <= maxRings; ring++) {
    let best = null
    let bestDist = Infinity
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const x = home.x + dx * step
        const y = home.y + dy * step
        if (!fits(x, y)) continue
        // Sideways costs less than vertical, so a run of images reads left to right.
        const dist = Math.hypot(dx, dy * 2)
        if (dist < bestDist) { best = { x, y }; bestDist = dist }
      }
    }
    if (best) return best
  }
  return null
}

/** The board area in view, inset from the edges and kept above the bottom toolbar (page space). */
export function visibleBoardArea(store) {
  const vp = store.getViewport()
  const rawZ = store.camera?.z
  const z = Number.isFinite(rawZ) && rawZ > 0 ? rawZ : 1
  const inset = 16 / z
  const bottomInset = 96 / z
  const insetX = Math.min(inset, Math.max(0, vp.w / 2))
  const insetTop = Math.min(inset, Math.max(0, vp.h / 2))
  const insetBottom = Math.min(bottomInset, Math.max(0, vp.h - insetTop))
  return {
    x: vp.x + insetX,
    y: vp.y + insetTop,
    w: Math.max(0, vp.w - insetX * 2),
    h: Math.max(0, vp.h - insetTop - insetBottom),
  }
}

/**
 * Top-left for a new item of `size` added at the viewport centre (toolbar or
 * paste): the centre if it is clear, else the nearest clear spot in view.
 */
export function clearSpotInView(store, size) {
  return findClearPlacement(obstacleRects(store.shapes, store.currentPageId), size, store.getViewportCenter(), { within: visibleBoardArea(store) })
}
