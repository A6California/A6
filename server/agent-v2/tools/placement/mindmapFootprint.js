/**
 * Estimate a mind-map's total layout bounding box before creation, and convert
 * a target landing box (top-left x, y) into the root node's anchor (rootX, rootY).
 *
 * Matches src/canvas-engine/mindmap/layout.js:
 *  - right / flow: root sits at the left edge, vertically centered on its leaves
 *  - down:         root sits at the top edge, horizontally centered on its leaves
 *  - up:           root sits at the bottom edge, horizontally centered on its leaves
 */

const NODE_W = 168
const NODE_H = 44
const NODE_MAX_W = 320
const H_GAP = 96
const V_GAP = 20
const PAD = 32

function estimateNodeBox(label) {
  const len = String(label || '').trim().length
  const w = Math.min(NODE_MAX_W, Math.max(NODE_W, Math.round(len * 8.5 + 40)))
  const lines = Math.max(1, Math.ceil((len * 8.2) / Math.max(1, w - 32)))
  const h = Math.max(NODE_H, lines * 20 + 24)
  return { w, h }
}

/**
 * Estimate the { w, h, rootW, rootH } footprint of a tree described as
 * `{ label, children?: [{ label, children? }] }`.
 */
export function estimateMindmapFootprint(tree, direction = 'right') {
  const dir = String(direction || 'right').toLowerCase().trim()
  const vertical = dir === 'down' || dir === 'up' || dir === 'roots'
  const rootBox = estimateNodeBox(tree?.label)

  const depthSizes = []
  let leafCrossTotal = 0
  let leafCount = 0

  const walk = (node, depth) => {
    const box = estimateNodeBox(node?.label)
    const along = vertical ? box.h : box.w
    depthSizes[depth] = Math.max(depthSizes[depth] ?? 0, along)
    const kids = Array.isArray(node?.children) ? node.children.filter((c) => String(c?.label || '').trim()) : []
    if (!kids.length) {
      leafCrossTotal += vertical ? box.w : box.h
      leafCount += 1
      return
    }
    for (const child of kids) walk(child, depth + 1)
  }

  walk(tree || { label: '' }, 0)

  const depthSpan = depthSizes.reduce((sum, s) => sum + s, 0) + Math.max(0, depthSizes.length - 1) * H_GAP
  const crossSpan = Math.max(
    vertical ? rootBox.w : rootBox.h,
    leafCrossTotal + Math.max(0, leafCount - 1) * V_GAP,
  )

  return {
    w: Math.round((vertical ? crossSpan : depthSpan) + PAD),
    h: Math.round((vertical ? depthSpan : crossSpan) + PAD),
    rootW: rootBox.w,
    rootH: rootBox.h,
  }
}

/**
 * Convert a desired bounding-box top-left `{ x, y }` into the root node's
 * `(x, y)` passed to `create_map`, accounting for centered tree growth.
 */
export function rootOriginForBox(box, footprint, direction = 'right') {
  const dir = String(direction || 'right').toLowerCase().trim()
  if (dir === 'down') {
    return {
      x: Math.round(box.x + Math.max(0, (footprint.w - footprint.rootW) / 2)),
      y: Math.round(box.y),
    }
  }
  if (dir === 'up' || dir === 'roots') {
    return {
      x: Math.round(box.x + Math.max(0, (footprint.w - footprint.rootW) / 2)),
      y: Math.round(box.y + Math.max(0, footprint.h - footprint.rootH)),
    }
  }
  // right (Map) or flow: root sits at left edge, vertically centered on its children.
  return {
    x: Math.round(box.x),
    y: Math.round(box.y + Math.max(0, (footprint.h - footprint.rootH) / 2)),
  }
}
