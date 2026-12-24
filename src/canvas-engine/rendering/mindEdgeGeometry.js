/**
 * A6 Canvas Engine — Mind-Map edge geometry.
 *
 * Shared by MindEdgeLayer (committed edges) and MindDropPreviewLayer (the
 * would-be edge during drag-to-reparent) so the preview matches the real edge.
 * PNG/SVG export and screen capture use collectMindEdges so exported curves
 * match the canvas.
 *
 * The curve always leaves the parent's grow-side and enters the child's
 * facing side — right, down, or up — so a Tree or Roots map does not look
 * like a rotated Map with connectors still attached to the left/right.
 */
import { normalizeDirection, GROW_DOWN, GROW_UP } from '../mindmap/direction'
import { isMindNode, mm, isHidden, getDirection, getLayoutMode } from '../mindmap/graph'
import { treeArrowsByChild } from '../mindmap/treeEdges'
import { curveHandle } from '../utils/curveHandle'

/** Gap and head size for Flow's arrowheads, matched to link arrows. */
export const FLOW_EDGE_GAP = 6
const FLOW_HEAD = { back: 8, half: 4.5 }

/**
 * Cubic bezier from parent to child along the map's grow direction.
 * `arrow` (Flow) stops short of the child and adds an open arrowhead, so tree
 * edges read as the same family as the map's link arrows. The head is part of
 * the path, so exports draw it too. Handle length comes from curveHandle, so a
 * child that sits close but far to the side gets a smooth sweep instead of a
 * tight S-kink.
 */
export function edgePath(parent, child, direction = 'right', { arrow = false } = {}) {
  const dir = normalizeDirection(direction)
  if (dir === GROW_DOWN) {
    const x1 = parent.x + parent.w / 2
    const y1 = parent.y + parent.h
    const x2 = child.x + child.w / 2
    const y2 = child.y
    const dy = curveHandle(y2 - y1, x2 - x1, 24)
    return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`
  }
  if (dir === GROW_UP) {
    const x1 = parent.x + parent.w / 2
    const y1 = parent.y
    const x2 = child.x + child.w / 2
    const y2 = child.y + child.h
    const dy = curveHandle(y1 - y2, x2 - x1, 24)
    return `M ${x1} ${y1} C ${x1} ${y1 - dy}, ${x2} ${y2 + dy}, ${x2} ${y2}`
  }
  const x1 = parent.x + parent.w
  const y1 = parent.y + parent.h / 2
  const x2 = child.x - (arrow ? FLOW_EDGE_GAP : 0)
  const y2 = child.y + child.h / 2
  const dx = curveHandle(x2 - x1, y2 - y1, 24)
  const curve = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
  if (!arrow) return curve
  const { back, half } = FLOW_HEAD
  return `${curve} M ${x2 - back} ${y2 - half} L ${x2} ${y2} L ${x2 - back} ${y2 + half}`
}

/**
 * Edges into each child in `nodes`, in page coordinates. Edges into a
 * collapsed subtree are hidden. `parentIds` limits edges to parents in that
 * set (export: both ends must be exported); `skipEdge(parent, child)` drops
 * pairs another pass already draws. In a Flow, a main-path line drawn by its
 * own arrow (treeEdges.js) is skipped too, unless an export leaves that arrow out.
 */
export function collectMindEdges(shapes, nodes, { parentIds = null, skipEdge = null } = {}) {
  const edges = []
  const arrows = treeArrowsByChild(shapes)
  // One lookup per map, not per edge: getDirection and getLayoutMode each scan
  // the whole board, so asking per edge made this quadratic on a large map.
  const perMap = new Map()
  const mapInfo = (mapId) => {
    if (!perMap.has(mapId)) {
      perMap.set(mapId, {
        direction: getDirection(shapes, mapId),
        flow: getLayoutMode(shapes, mapId) === 'flow',
      })
    }
    return perMap.get(mapId)
  }
  for (const child of nodes) {
    if (!isMindNode(child)) continue
    const meta = mm(child)
    if (meta.parentId == null) continue
    if (parentIds && !parentIds.has(meta.parentId)) continue
    const parent = shapes[meta.parentId]
    if (!isMindNode(parent)) continue
    if (isHidden(shapes, child.id)) continue
    if (skipEdge?.(parent, child)) continue
    const arrow = arrows.get(child.id)
    if (arrow && (!parentIds || parentIds.has(arrow.id))) continue
    edges.push({
      id: child.id,
      d: edgePath(parent, child, mapInfo(meta.mapId).direction, {
        arrow: mapInfo(meta.mapId).flow,
      }),
      ghost: !!meta.ghost,
    })
  }
  return edges
}

/** Inline stroke attributes matching the .nce-mindedge CSS, for exports that cannot rely on the stylesheet. */
export function mindEdgeStrokeAttrs(edge) {
  if (edge.ghost) return { stroke: '#CBB6E6', 'stroke-width': '1.5', 'stroke-dasharray': '2,4', opacity: '0.7' }
  return { stroke: 'rgba(0,0,0,0.24)', 'stroke-width': '1.5' }
}
