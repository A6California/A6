/**
 * A6 Canvas Engine — group interaction + group resize (pure helpers)
 *
 * Groups (`type: 'group'`) are invisible containers. These helpers decide what
 * a pointer gesture targets once groups exist, and how a group scales when its
 * corner handle is dragged. Everything here is pure: it reads a shapes map and
 * returns ids, boxes or shape patches; the caller applies them to the store.
 *
 * Selection (Figma / FigJam / Miro):
 *  - a click on any member selects the outermost group (below the group the
 *    user has drilled into, `activeGroupId`);
 *  - a double-click drills one level in and selects the clicked child;
 *  - Cmd/Ctrl+click deep-selects the leaf;
 *  - Esc steps back out one level.
 *
 * Resize (Figma default "scale" for groups): corner handles scale the group box
 * proportionally around the opposite corner. Every child's position and box
 * scale with it; font sizes do not, so text reflows inside its new box.
 * Mind-map nodes translate rigidly so the map's auto-layout stays intact.
 * Unbound arrow / line points scale; bound arrow ends follow their shapes.
 */
import { getGroupAncestors, getOutermostGroup, isGroup } from '../core/groups'
import { mm } from '../mindmap/graph'
import { scaleImageFillForResize } from './imageFill'
import { computeResizeBbox } from './resizeMath'

/** Smallest box a scaled child may shrink to (page units). */
export const GROUP_CHILD_MIN_SIZE = 8
/** Smallest group box a resize may produce (page units). */
export const GROUP_MIN_SIZE = 16

const STROKE_TYPES = new Set(['arrow', 'line', 'draw'])

// ── Group membership ─────────────────────────────────────────────────────────

/** True when `id` sits (at any depth) inside the container `ancestorId`. */
export function isInsideContainer(shapes, id, ancestorId) {
  if (!ancestorId) return false
  const seen = new Set()
  let cur = shapes[id]?.parentId
  while (cur && !seen.has(cur)) {
    if (cur === ancestorId) return true
    seen.add(cur)
    cur = shapes[cur]?.parentId
  }
  return false
}

/** Nearest group a shape belongs to (not across a frame), or null. */
export function nearestGroupId(shapes, id) {
  return getGroupAncestors(shapes, id)[0] ?? null
}

/** The id a click selects; falls back to the shape itself. */
function outermostId(shapes, id, activeGroupId) {
  const found = getOutermostGroup(shapes, id, activeGroupId)
  return shapes[found] ? found : id
}

// ── Selection targets ────────────────────────────────────────────────────────

/**
 * What a plain click on shape `hitId` selects. A click outside the drilled-in
 * group leaves it (activeGroupId → null) before resolving.
 * @returns {{ targetId: string, activeGroupId: string|null }}
 */
export function resolveGroupHit(shapes, hitId, activeGroupId = null) {
  const active = activeGroupId && isInsideContainer(shapes, hitId, activeGroupId)
    ? activeGroupId
    : null
  return { targetId: outermostId(shapes, hitId, active), activeGroupId: active }
}

/**
 * Cmd/Ctrl+click: select the leaf itself and drill into its own group, so the
 * next plain click on a sibling feels natural.
 */
export function deepSelectTarget(shapes, hitId) {
  return { targetId: hitId, activeGroupId: nearestGroupId(shapes, hitId) }
}

/**
 * Double-click on a member of a group that the click would select: drill into
 * that group and select the direct child (or sub-group) under the pointer.
 * Returns null when the double-click should behave as usual (edit, etc.).
 */
export function drillInTarget(shapes, hitId, activeGroupId = null) {
  const { targetId } = resolveGroupHit(shapes, hitId, activeGroupId)
  if (targetId === hitId || !isGroup(shapes[targetId])) return null
  return { activeGroupId: targetId, targetId: outermostId(shapes, hitId, targetId) }
}

/**
 * Marquee hits → selection ids. Group boxes themselves are not hit (only their
 * members), members resolve to their outermost group, duplicates collapse.
 */
export function resolveMarqueeIds(shapes, hitIds, activeGroupId = null) {
  const out = new Set()
  for (const id of hitIds) {
    if (id === activeGroupId || isGroup(shapes[id])) continue
    out.add(resolveGroupHit(shapes, id, activeGroupId).targetId)
  }
  return [...out]
}

/**
 * Esc while drilled in: step out one level and select the group just left.
 * Returns null when nothing is drilled into.
 */
export function stepOutOfGroup(shapes, activeGroupId) {
  const group = activeGroupId ? shapes[activeGroupId] : null
  if (!group) return null
  const parent = group.parentId ? shapes[group.parentId] : null
  return { activeGroupId: isGroup(parent) ? parent.id : null, selectId: group.id }
}

/** ⌘G is offered when two or more live shapes are selected. */
export function canGroupSelection(shapes, ids) {
  return [...ids].filter((id) => shapes[id]).length >= 2
}

/** ⇧⌘G is offered when the selection holds a group or a member of one. */
export function canUngroupSelection(shapes, ids) {
  return [...ids].some((id) => isGroup(shapes[id]) || nearestGroupId(shapes, id) !== null)
}

// ── Resize math ──────────────────────────────────────────────────────────────

function anchorSign(anchor, plus, minus) {
  if (anchor.includes(plus)) return 1
  if (anchor.includes(minus)) return -1
  return 0
}

function scaleFromDrag(signX, signY, ob, dx, dy) {
  const sx = signX ? (ob.w + signX * dx) / ob.w : null
  const sy = signY ? (ob.h + signY * dy) / ob.h : null
  if (sx === null) return sy ?? 1
  if (sy === null) return sx
  return Math.max(sx, sy)
}

/**
 * Proportional group box for a handle drag. The opposite corner (or edge)
 * stays put; the larger of the two axis scales wins, like FigJam.
 * @returns {{ x: number, y: number, w: number, h: number, scale: number }}
 */
export function proportionalGroupBox(anchor, origBbox, dx, dy) {
  const ob = { ...origBbox, w: Math.max(origBbox.w, 1), h: Math.max(origBbox.h, 1) }
  const signX = anchorSign(anchor, 'e', 'w')
  const signY = anchorSign(anchor, 's', 'n')
  const minScale = Math.min(1, Math.max(GROUP_MIN_SIZE / ob.w, GROUP_MIN_SIZE / ob.h))
  const scale = Math.max(scaleFromDrag(signX, signY, ob, dx, dy), minScale)
  const w = ob.w * scale
  const h = ob.h * scale
  return {
    x: signX < 0 ? ob.x + ob.w - w : ob.x,
    y: signY < 0 ? ob.y + ob.h - h : ob.y,
    w,
    h,
    scale,
  }
}

export function computeGroupResizeBox({
  anchor,
  origBbox,
  totalDx,
  totalDy,
  pageX,
  pageY,
  proportional = true,
  fromCenter = false,
}) {
  return computeResizeBbox({
    anchor,
    origBbox,
    totalDx,
    totalDy,
    pageX,
    pageY,
    proportional,
    fromCenter,
  })
}

export function snapshotShapeProps(s) {
  if (s.type === 'arrow') {
    const p = s.props || {}
    return {
      arrow: {
        startX: p.startX,
        startY: p.startY,
        endX: p.endX,
        endY: p.endY,
        startBound: Boolean(p.startBinding),
        endBound: Boolean(p.endBinding),
      },
    }
  }
  if (Array.isArray(s.props?.points)) return { points: s.props.points.map((pt) => ({ ...pt })) }
  if (s.type === 'image') return { imageFill: { ...s.props } }
  return {}
}

/** Freeze one shape's resize-relevant state. */
export function snapshotShape(s) {
  const mapId = mm(s)?.mapId ?? null
  return { id: s.id, type: s.type, x: s.x, y: s.y, w: s.w, h: s.h, mapId, ...snapshotShapeProps(s) }
}

function mindMapOrigins(snaps) {
  const maps = {}
  for (const s of snaps) {
    if (!s.mapId) continue
    const m = maps[s.mapId] ?? { x: Infinity, y: Infinity }
    maps[s.mapId] = { x: Math.min(m.x, s.x), y: Math.min(m.y, s.y) }
  }
  return maps
}

/**
 * Snapshot every shape a group resize touches.
 * @param {Array} targets  selected shapes plus all container descendants
 * @param {{x,y,w,h}} origBbox  the selection (group) box being dragged
 */
export function buildGroupResizeSnapshot(targets, origBbox) {
  const seen = new Set()
  const snaps = []
  for (const s of targets) {
    if (!s || seen.has(s.id)) continue
    seen.add(s.id)
    snaps.push(snapshotShape(s))
  }
  return { origBbox: { ...origBbox }, shapes: snaps, maps: mindMapOrigins(snaps) }
}

function scalePoint(px, py, ob, box, k) {
  return { x: box.x + (px - ob.x) * k.x, y: box.y + (py - ob.y) * k.y }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

/** Loose ends scale with the group; bound ends follow their shapes on their own. */
function scaleArrowProps(a, k) {
  const props = {}
  if (!a.startBound && isNum(a.startX)) Object.assign(props, { startX: a.startX * k.x, startY: (a.startY ?? 0) * k.y })
  if (!a.endBound && isNum(a.endX)) Object.assign(props, { endX: a.endX * k.x, endY: (a.endY ?? 0) * k.y })
  return Object.keys(props).length ? props : null
}

export function scaleShapePropsForResize(s, k, next, { skipImageFill = false } = {}) {
  if (s.arrow) return scaleArrowProps(s.arrow, k)
  if (s.points) return { points: s.points.map((pt) => ({ ...pt, x: pt.x * k.x, y: pt.y * k.y })) }
  if (s.imageFill && !skipImageFill) {
    return scaleImageFillForResize({ w: s.w, h: s.h, props: s.imageFill }, next.w, next.h)
  }
  return null
}

function scaleBoxShape(s, ob, box, k) {
  const min = STROKE_TYPES.has(s.type) ? 1 : GROUP_CHILD_MIN_SIZE
  const p = scalePoint(s.x, s.y, ob, box, k)
  const next = { id: s.id, x: p.x, y: p.y, w: Math.max(s.w * k.x, min), h: Math.max(s.h * k.y, min) }
  const props = scaleShapePropsForResize(s, k, next)
  if (props) next.props = props
  return next
}

/**
 * Patches that place every snapshotted shape inside the new group box.
 * Mind-map nodes move rigidly with their map's (scaled) top-left corner.
 */
export function scaleGroupSnapshot(snapshot, box) {
  const ob = snapshot.origBbox
  const k = { x: box.w / Math.max(ob.w, 1), y: box.h / Math.max(ob.h, 1) }
  const mapShift = {}
  for (const [mapId, o] of Object.entries(snapshot.maps)) {
    const p = scalePoint(o.x, o.y, ob, box, k)
    mapShift[mapId] = { dx: p.x - o.x, dy: p.y - o.y }
  }
  return snapshot.shapes.map((s) => {
    const shift = s.mapId ? mapShift[s.mapId] : null
    if (shift) return { id: s.id, x: s.x + shift.dx, y: s.y + shift.dy }
    return scaleBoxShape(s, ob, box, k)
  })
}

export function restoreShapeProps(s) {
  if (s.arrow) {
    const { startX, startY, endX, endY } = s.arrow
    return { startX, startY, endX, endY }
  }
  if (s.points) return { points: s.points.map((pt) => ({ ...pt })) }
  if (s.imageFill) {
    const { imagePanX, imagePanY, imageFillScale } = s.imageFill
    return { imagePanX, imagePanY, imageFillScale }
  }
  return null
}

/** Patches that put every snapshotted shape back exactly where it was. */
export function restoreGroupSnapshot(snapshot) {
  return snapshot.shapes.map((s) => {
    const next = { id: s.id, x: s.x, y: s.y, w: s.w, h: s.h }
    const props = restoreShapeProps(s)
    if (props) next.props = props
    return next
  })
}

/**
 * Patches that replay the current (post-resize) state of the snapshotted
 * shapes — the redo half of the single undo step.
 */
export function currentGroupState(shapes, snapshot) {
  const out = []
  for (const { id } of snapshot.shapes) {
    const s = shapes[id]
    if (!s) continue
    const next = { id, x: s.x, y: s.y, w: s.w, h: s.h }
    const props = restoreShapeProps(snapshotShape(s))
    if (props) next.props = props
    out.push(next)
  }
  return out
}
