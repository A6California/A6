/**
 * Which frame an arrow belongs to for clipping, export, and parenting.
 *
 * ArrowLayer paints behind ShapeLayer's stacking, so a frame's opaque fill
 * covers any connector that isn't clipped/grouped with that frame. Membership
 * is true when both endpoints resolve to the same frame:
 *   - bound shape is the frame, or
 *   - bound shape's parentId is the frame, or
 *   - an unbound fallback point lies inside the frame.
 * An explicit parentId wins when the two endpoints disagree (drop-adoption).
 */

import { getEnclosingFrameId } from '../core/groups.js'

export function pointInFrame(px, py, frame) {
  if (!frame) return false
  return px >= frame.x && px <= frame.x + frame.w
    && py >= frame.y && py <= frame.y + frame.h
}

export function framesAtPoint(px, py, shapesMap = {}, pageId) {
  return Object.values(shapesMap)
    .filter(s => s.type === 'frame' && (!pageId || s.pageId === pageId))
    .filter(s => pointInFrame(px, py, s))
    .sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0))
}

function unboundPoint(arrow, which) {
  const isStart = which === 'start'
  return {
    x: (arrow.x ?? 0) + (isStart ? (arrow.props?.startX ?? 0) : (arrow.props?.endX ?? 0)),
    y: (arrow.y ?? 0) + (isStart ? (arrow.props?.startY ?? 0) : (arrow.props?.endY ?? 0)),
  }
}

function bindingShapeId(binding) {
  if (!binding) return null
  if (typeof binding === 'string') return binding
  return binding.shapeId || binding.boundShapeId || null
}

function parentFrameForEnd(arrow, which, shapesMap) {
  const binding = which === 'start' ? arrow.props?.startBinding : arrow.props?.endBinding
  const shapeId = bindingShapeId(binding)
  if (shapeId) {
    return getEnclosingFrameId(shapesMap, shapeId)
  }
  const pt = unboundPoint(arrow, which)
  return framesAtPoint(pt.x, pt.y, shapesMap, arrow.pageId)[0]?.id ?? null
}

/**
 * The frame an arrow should be clipped to when rendered: only the immediate
 * frame shared by both endpoints (walking through group ancestors only, not
 * across nested frame boundaries). Arrows leaving a frame return null so
 * frame clipping never slices them.
 *
 * @param {object} arrow
 * @param {Record<string, object>} shapesMap
 * @returns {string|null} frame id or null
 */
export function inferArrowClipFrameId(arrow, shapesMap = {}) {
  if (!arrow) return null
  const startFrame = parentFrameForEnd(arrow, 'start', shapesMap)
  const endFrame = parentFrameForEnd(arrow, 'end', shapesMap)
  return startFrame && startFrame === endFrame ? startFrame : null
}

/**
 * @param {object} arrow
 * @param {Record<string, object>} shapesMap
 * @returns {string|null} frame id or null
 */
export function inferArrowParentId(arrow, shapesMap = {}) {
  if (!arrow) return null
  const shared = inferArrowClipFrameId(arrow, shapesMap)
  if (shared) return shared
  if (arrow.parentId && shapesMap[arrow.parentId]?.type === 'frame') {
    return arrow.parentId
  }
  return null
}
