/**
 * Spatial placement helpers for mind_map (create_map, build_map, move_map).
 *
 * Kept in its own module so mindMap.js stays small and every function stays
 * under the complexity limit.
 */
import { commitMindmapStep } from '../boardStep.js'
import { lockedAnswer, lockedFields } from '../change-board/lockedItems.js'
import { normalizeRect, occupiedRects, unionRects } from './geometry.js'
import { findLandingSpot, normalizeSide } from './findLandingSpot.js'
import { estimateMindmapFootprint, rootOriginForBox } from './mindmapFootprint.js'

const MINDMAP_GAP = 64

const isMindNode = (s) => !!s && s.type === 'mindnode' && !!s.meta?.mindmap
const mapIdOf = (s) => s?.meta?.mindmap?.mapId || null
const isArrow = (s) => s?.type === 'arrow'

function shapeRect(shape) {
  if (!shape || !Number.isFinite(shape.x) || !Number.isFinite(shape.y)) return null
  const w = shape.w ?? shape.width ?? 0
  const h = shape.h ?? shape.height ?? 0
  return w > 0 && h > 0 ? { x: shape.x, y: shape.y, w, h } : null
}

function viewportOf(ctx, state) {
  const raw = normalizeRect(ctx?.viewport || state?.viewport)
  if (raw) return raw
  if (ctx?.viewportCenter && Number.isFinite(ctx.viewportCenter.x) && Number.isFinite(ctx.viewportCenter.y)) {
    return { x: ctx.viewportCenter.x - 700, y: ctx.viewportCenter.y - 450, w: 1400, h: 900 }
  }
  return null
}

function resolveAnchorRect(shapes, { anchorId, selectedIds = [], excludeIds = new Set() } = {}) {
  if (anchorId && shapes[anchorId] && !excludeIds.has(anchorId)) {
    return shapeRect(shapes[anchorId])
  }
  const selectedRects = (selectedIds || [])
    .filter((id) => !excludeIds.has(id) && shapes[id] && !isArrow(shapes[id]))
    .map((id) => shapeRect(shapes[id]))
    .filter(Boolean)
  if (selectedRects.length) return unionRects(selectedRects)
  return null
}

/** Resolve target mapId from explicit mapId, nodeId, or the sole map on the board. */
export function resolveTargetMapId(shapes, { mapId, nodeId } = {}) {
  if (mapId) return mapId
  if (nodeId && isMindNode(shapes[nodeId])) return mapIdOf(shapes[nodeId])
  const ids = [...new Set(Object.values(shapes || {}).filter(isMindNode).map(mapIdOf).filter(Boolean))]
  return ids.length === 1 ? ids[0] : null
}

/**
 * Choose a collision-free (x, y) root origin for create_map / build_map when
 * explicit coordinates were not passed. Returns null when the board is empty
 * and no anchor/side was requested (preserving default viewport-center behavior).
 */
export function resolveMindmapCreatePlacement({ args = {}, tree, state = {}, ctx = {} }) {
  if (args.x != null || args.y != null) return null
  const shapes = state.shapes || {}
  const taken = occupiedRects({ shapes }).filter((r) => !isArrow(shapes[r.id]))
  if (!taken.length && !args.anchorId && !args.side) return null

  const footprint = estimateMindmapFootprint(tree, args.direction)
  const anchor = resolveAnchorRect(shapes, { anchorId: args.anchorId, selectedIds: state.selectedIds })
  const viewport = viewportOf(ctx, state)
  const spot = findLandingSpot({
    size: { w: footprint.w, h: footprint.h },
    occupied: taken,
    anchor,
    viewport,
    preferredSide: normalizeSide(args.side),
    gap: MINDMAP_GAP,
  })
  const root = rootOriginForBox(spot, footprint, args.direction)
  return {
    x: root.x,
    y: root.y,
    placement: {
      side: spot.side,
      bounds: { x: spot.x, y: spot.y, w: footprint.w, h: footprint.h },
      overlaps: spot.overlaps,
      inViewport: spot.inViewport,
      zoomedOut: spot.zoomedOut,
      confident: spot.confident,
      ...(spot.note ? { note: spot.note } : {}),
    },
  }
}

function explicitMovePlan(mapId, mapBounds, args) {
  if (args.dx != null || args.dy != null) {
    const dx = Number(args.dx || 0)
    const dy = Number(args.dy || 0)
    const bounds = { x: Math.round(mapBounds.x + dx), y: Math.round(mapBounds.y + dy), w: Math.round(mapBounds.w), h: Math.round(mapBounds.h) }
    return { mapId, params: { mapId, dx, dy }, placement: { side: 'delta', bounds, confident: true } }
  }
  if (args.x != null || args.y != null) {
    const x = args.x != null ? Math.round(Number(args.x)) : Math.round(mapBounds.x)
    const y = args.y != null ? Math.round(Number(args.y)) : Math.round(mapBounds.y)
    const bounds = { x, y, w: Math.round(mapBounds.w), h: Math.round(mapBounds.h) }
    return { mapId, params: { mapId, x, y }, placement: { side: 'explicit', bounds, confident: true } }
  }
  return null
}

function moveFailureResult(result, shapes) {
  if (result?.error && result.locked?.length) return lockedAnswer('move_map', result.locked, shapes)
  if (result?.error) return { error: result.error, action: 'move_map' }
  if (result?._synthetic) {
    return {
      action: 'move_map',
      confirmed: false,
      note: 'The canvas did not confirm moving this mind-map in time. Do not claim it moved — ask the user to check the board or retry.',
    }
  }
  if (result?.success === false) return { error: 'The canvas rejected move_map.', action: 'move_map' }
  return null
}

const shapesOf = (ctx) => ctx.getStoreState?.()?.shapes

/** Send a planned move_map to the board. */
export async function executeMoveMap(args, ctx) {
  const plan = resolveMindmapMove({ args, state: ctx.getStoreState?.() || {}, ctx })
  if (plan.error) return { error: plan.error, action: 'move_map' }

  const result = await commitMindmapStep(ctx, 'move_map', plan.params)
  const failed = moveFailureResult(result, shapesOf(ctx))
  if (failed) return failed

  const { action: _a, success: _s, ...rest } = result || {}
  return { action: 'move_map', confirmed: true, ...rest, placement: plan.placement, ...lockedFields(rest.locked, shapesOf(ctx)) }
}

/**
 * Plan a whole-map move (`move_map`): resolve mapId, compute its real bounding
 * box, and find a collision-free landing spot when side/anchor (or auto) is used.
 */
export function resolveMindmapMove({ args = {}, state = {}, ctx = {} }) {
  const shapes = state.shapes || {}
  const mapId = resolveTargetMapId(shapes, args)
  if (!mapId) {
    return { error: 'move_map needs mapId or nodeId (or a single mind-map on the board). Call read_map to list maps.' }
  }
  const nodes = Object.values(shapes).filter((s) => isMindNode(s) && mapIdOf(s) === mapId)
  if (!nodes.length) return { error: `No mind-map found for mapId "${mapId}". Call read_map to check current maps.` }

  const mapBounds = unionRects(nodes.map(shapeRect).filter(Boolean))
  if (!mapBounds) return { error: `Could not measure bounds for mind-map "${mapId}".` }

  const direct = explicitMovePlan(mapId, mapBounds, args)
  if (direct) return direct

  const excludeIds = new Set(nodes.map((n) => n.id))
  const taken = occupiedRects({ shapes }, [...excludeIds]).filter((r) => !isArrow(shapes[r.id]))
  const anchor = resolveAnchorRect(shapes, { anchorId: args.anchorId, selectedIds: state.selectedIds, excludeIds })
  const spot = findLandingSpot({
    size: { w: mapBounds.w, h: mapBounds.h },
    occupied: taken,
    anchor,
    viewport: viewportOf(ctx, state),
    preferredSide: normalizeSide(args.side),
    gap: MINDMAP_GAP,
  })
  return {
    mapId,
    params: { mapId, x: spot.x, y: spot.y },
    placement: {
      side: spot.side,
      bounds: { x: spot.x, y: spot.y, w: Math.round(mapBounds.w), h: Math.round(mapBounds.h) },
      overlaps: spot.overlaps,
      inViewport: spot.inViewport,
      zoomedOut: spot.zoomedOut,
      confident: spot.confident,
      ...(spot.note ? { note: spot.note } : {}),
    },
  }
}
