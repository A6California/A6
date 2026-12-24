/**
 * A6 Canvas Engine — Mind-Map Context for Em
 *
 * Builds the structured mind-map view that the client ships in `canvasContext`
 * every turn, so Em SEES maps as legible structure — not just a flat shape
 * list (PLAN.md §4). The serverless agent can't read canvas state mid-request,
 * so sight comes from this per-turn injection.
 *
 * What we surface is deliberately provenance-rich: pinned + human-authored nodes
 * are the signal of what the human treats as core. The server renderer
 * (contextFormatter.formatMindmaps) turns these rows into prompt text.
 *
 * Scoping: only maps intersecting the viewport are included, and each map is
 * capped, to keep the token budget bounded on large canvases.
 */
import { getMapIds, getMapNodes, mm, getLayoutMode, getDirection } from './graphCore.js'
import { walkMap } from './d2Core.js'

function vpRect(vp) {
  if (!vp) return null
  const w = vp.w ?? vp.width
  const h = vp.h ?? vp.height
  if (w == null || h == null) return null
  return { x: vp.x, y: vp.y, w, h }
}

function intersects(node, vp) {
  return node.x < vp.x + vp.w && vp.x < node.x + node.w &&
         node.y < vp.y + vp.h && vp.y < node.y + node.h
}

/**
 * @param {Record<string,object>|object[]} shapes
 * @param {object} [opts]
 * @param {object} [opts.viewport] page-space rect {x,y,w|width,h|height}; when
 *   given, only maps with a node in view are included.
 * @param {number} [opts.maxNodesPerMap] cap (default 80).
 * @returns {Array<{ mapId, title, nodeCount, layout, direction, truncated, rows }>}
 *   rows: { key, id, label, depth, pinned, author, ghost, collapsed }
 */
export function buildMindmapContext(shapes, { viewport, maxNodesPerMap = 80 } = {}) {
  const arr = Array.isArray(shapes) ? shapes : Object.values(shapes)
  const map = {}
  for (const s of arr) map[s.id] = s
  const vp = vpRect(viewport)

  const out = []
  for (const mapId of getMapIds(map)) {
    const nodes = getMapNodes(map, mapId)
    if (!nodes.length) continue
    if (vp && !nodes.some(n => intersects(n, vp))) continue

    const rows = walkMap(map, mapId).map(r => {
      const meta = mm(map[r.id]) || {}
      return {
        key: r.key,
        id: r.id,
        label: r.label,
        depth: r.depth,
        pinned: !!meta.pinned,
        author: meta.author,
        ghost: !!meta.ghost,
        collapsed: !!meta.collapsed,
      }
    })
    const truncated = rows.length > maxNodesPerMap
    out.push({
      mapId,
      title: rows[0]?.label || 'Untitled map',
      nodeCount: nodes.length,
      layout: getLayoutMode(map, mapId),
      direction: getDirection(map, mapId),
      truncated,
      rows: truncated ? rows.slice(0, maxNodesPerMap) : rows,
    })
  }
  return out
}
