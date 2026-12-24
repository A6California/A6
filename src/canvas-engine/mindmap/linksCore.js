/**
 * A6 Canvas Engine — Mind-Map links (Flow)
 *
 * A mind map is a tree: each node has one parent. A flow diagram also needs
 * paths that merge and loop back. Those extra paths are ordinary arrow shapes
 * whose two ends are bound to nodes of the same map. Nothing new is stored on
 * the nodes, so the tree, Em context and D2 export stay exactly as they are,
 * and a link gets the arrow's label, style, selection, undo and export for free.
 *
 * Any arrow drawn between two nodes of one map counts as a link, whether it came
 * from dragging a node's + onto another node or from the arrow tool.
 *
 * These are the rules, which run without a window: a function that draws a link
 * takes the board as its first argument, `at` (see mapBoard.js). The window
 * reaches them by way of links.js.
 */
import { computeConnectorPreview } from '../utils/connectorGeometry.js'
import { isMindNode, mm, isHidden, isDecisionNode } from './graphCore.js'

function asMap(shapes) {
  if (!Array.isArray(shapes)) return shapes
  const m = {}
  for (const s of shapes) m[s.id] = s
  return m
}

const boundId = b => b?.shapeId || b?.boundShapeId || null

/**
 * Links look like the map's own edges (thin, soft grey, solid) with an open
 * arrowhead, so tree edges and links read as one family in a flow diagram.
 * The grey is the mind-edge stroke (black at 24%) flattened onto the canvas
 * so the arrowhead does not darken where it overlaps the shaft.
 */
export const LINK_STYLE = {
  color: '#BEBCB9',
  strokeWidth: 1.5,
  dash: 'solid',
  arrowheadEnd: 'arrow',
  arrowheadStart: 'none',
  routing: 'curved',
}

/** Whether `id` is a visible node of `mapId`. */
function showsInMap(map, id, mapId) {
  return isMindNode(map[id]) && mm(map[id]).mapId === mapId && !isHidden(map, id)
}

/** The two nodes of `mapId` this shape links, or null when it is not a link between visible nodes of that map. */
function linkEnds(map, s, mapId) {
  if (s?.type !== 'arrow') return null
  if (s.meta?.mindEdge) return null // a main-path line, not a link
  const from = boundId(s.props?.startBinding)
  const to = boundId(s.props?.endBinding)
  if (!from || !to || from === to) return null
  return showsInMap(map, from, mapId) && showsInMap(map, to, mapId) ? { from, to } : null
}

/**
 * Links inside a map: arrows bound at both ends to visible nodes of `mapId`.
 * Self-links and duplicates of the same from→to pair are dropped.
 * @returns {Array<{ id: string, from: string, to: string }>}
 */
export function getMapLinks(shapes, mapId) {
  const map = asMap(shapes)
  const out = []
  const seen = new Set()
  for (const s of Object.values(map)) {
    const ends = linkEnds(map, s, mapId)
    if (!ends) continue
    const { from, to } = ends
    const key = `${from}>${to}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: s.id, from, to })
  }
  return out
}

/** Whether `from` → `to` is already drawn, as a tree edge or as a link. */
export function isConnected(shapes, from, to) {
  const map = asMap(shapes)
  const a = map[from]
  const b = map[to]
  if (!isMindNode(a) || !isMindNode(b)) return false
  if (mm(b).parentId === from || mm(a).parentId === to) return true
  return getMapLinks(map, mm(a).mapId).some(l =>
    (l.from === from && l.to === to) || (l.from === to && l.to === from))
}

/**
 * Whether a link from `from` to `to` may be created. Only the same direction
 * counts as taken: a tree edge parent → child, or an existing from → to link.
 * The way back is allowed, because a two-step loop (Births → Population →
 * Births) is the smallest feedback loop a flow can show.
 */
export function canLink(shapes, from, to) {
  const map = asMap(shapes)
  const a = map[from]
  const b = map[to]
  if (!isMindNode(a) || !isMindNode(b) || from === to) return false
  if (mm(a).mapId !== mm(b).mapId) return false
  if (isHidden(map, from) || isHidden(map, to)) return false
  if (mm(b).parentId === from) return false
  return !getMapLinks(map, mm(a).mapId).some(l => l.from === from && l.to === to)
}

/**
 * Draw a link arrow from one node to another, styled like the map's edges.
 * Bindings carry no fixed anchor, so the arrow re-aims at the facing sides
 * whenever layout moves either node.
 *
 * @returns {string|null} the new arrow id, or null when the link is not allowed
 */
export function createLink(at, from, to) {
  if (!canLink(at.shapes, from, to)) return null
  return addLinkArrow(at, from, to)
}

/**
 * Add an arrow from `from` to `to` in the link style, with no permission check.
 * `anchors` pins the ends to sides; `meta` and `label` ride on the new shape;
 * `props` overrides the link style (a line restored with its own look).
 * It is not an undo step of its own: in the window, callers wrap the whole
 * gesture in withHistory, which records the new arrow alongside any relayout.
 *
 * @returns {string} the new arrow id
 */
export function addLinkArrow(at, from, to, { anchors = null, meta = null, label = '', props = null } = {}) {
  const shapes = at.shapes
  const style = LINK_STYLE
  const startBinding = anchors?.start ? { shapeId: from, anchor: anchors.start } : { shapeId: from }
  const endBinding = anchors?.end ? { shapeId: to, anchor: anchors.end } : { shapeId: to }
  const a = shapes[from]
  const b = shapes[to]
  const preview = computeConnectorPreview({
    startBinding,
    endBinding,
    startFallback: { x: a.x + a.w / 2, y: a.y + a.h / 2 },
    endFallback: { x: b.x + b.w / 2, y: b.y + b.h / 2 },
    shapesMap: shapes,
    routing: style.routing,
    strokeWidth: style.strokeWidth,
    zoom: at.zoom,
  })
  const minX = Math.min(preview.x1, preview.x2)
  const minY = Math.min(preview.y1, preview.y2)
  return at.addShape({
    type: 'arrow',
    x: minX,
    y: minY,
    w: Math.max(Math.abs(preview.x2 - preview.x1), 1),
    h: Math.max(Math.abs(preview.y2 - preview.y1), 1),
    ...(a.pageId ? { pageId: a.pageId } : {}),
    ...(meta ? { meta } : {}),
    props: {
      startX: preview.x1 - minX,
      startY: preview.y1 - minY,
      endX: preview.x2 - minX,
      endY: preview.y2 - minY,
      startBinding,
      endBinding,
      color: style.color,
      strokeWidth: style.strokeWidth,
      dash: style.dash,
      arrowheadEnd: style.arrowheadEnd,
      arrowheadStart: style.arrowheadStart,
      routing: style.routing,
      bend: 0,
      ...(label ? { label } : {}),
      ...(props || {}),
    },
  })
}

/** Links between rows of a wrapped Flow take the row sides (flowRowAnchors). */
function setRowAnchors(anchors, links, rows) {
  for (const l of links) anchors.set(l.id, flowRowAnchors(flowRowStep(rows, l.from, l.to)))
}

/**
 * Rows between two steps of a wrapped Flow (layoutCore.js flowRowsOf): positive
 * when `to` is in a later row, 0 in the same row or when the Flow is one row.
 */
export function flowRowStep(rows, from, to) {
  if (!rows?.size || !rows.has(from) || !rows.has(to)) return 0
  return rows.get(to) - rows.get(from)
}

/**
 * Sides for a line between rows of a wrapped Flow: down from the bottom into
 * the top of a later row, so the path goes down and back to the left edge in
 * the room between the rows; up from the top into the bottom of an earlier row.
 */
export function flowRowAnchors(step) {
  return step > 0
    ? { start: { side: 's', t: 0.5, auto: true }, end: { side: 'n', t: 0.5, auto: true } }
    : { start: { side: 'n', t: 0.5, auto: true }, end: { side: 's', t: 0.5, auto: true } }
}

/**
 * The sides a flow reads best, for every end nobody chose. `chosen(link, end)`
 * is the side the human dragged that end to, or null; `crossRow` says whether a
 * link runs between rows.
 */
function setFlowAnchors(anchors, map, links, { chosen, crossRow, rows }) {
  const cy = id => map[id].y + map[id].h / 2
  const isBack = l => !crossRow(l) && map[l.to].x <= map[l.from].x
  // Tree edges always meet a node at the middle of its side. Links share
  // the side: spread top to bottom by where they come from, stepping
  // around the middle when a tree edge already sits there.
  const spread = (nodeId, items, end) => {
    const node = map[nodeId]
    const hasTreeEdge = end
      ? mm(node).parentId != null
      : Object.values(map).some(s => isMindNode(s) && mm(s).parentId === nodeId && !isHidden(map, s.id))
    const other = l => (end ? l.from : l.to)
    const sorted = [...items].sort((a, b) => cy(other(a)) - cy(other(b)))
    // A decision's diamond only meets its box at the middle of each side.
    const diamond = isDecisionNode(map, node)
    const put = (l, t) => {
      anchors.get(l.id)[end ? 'end' : 'start'] = { side: end ? 'w' : 'e', t: diamond ? 0.5 : Math.round(t * 100) / 100, auto: true }
    }
    if (!hasTreeEdge) {
      sorted.forEach((l, i) => put(l, (i + 1) / (sorted.length + 1)))
      return
    }
    const above = sorted.filter(l => cy(other(l)) < cy(nodeId))
    const below = sorted.filter(l => cy(other(l)) >= cy(nodeId))
    above.forEach((l, i) => put(l, 0.5 * (i + 1) / (above.length + 1)))
    below.forEach((l, i) => put(l, 0.5 + 0.5 * (i + 1) / (below.length + 1)))
  }
  const fwd = links.filter(l => !isBack(l) && !crossRow(l))
  const byTo = new Map()
  const byFrom = new Map()
  for (const l of fwd) {
    if (!chosen(l, true)) {
      if (!byTo.has(l.to)) byTo.set(l.to, [])
      byTo.get(l.to).push(l)
    }
    if (!chosen(l, false)) {
      if (!byFrom.has(l.from)) byFrom.set(l.from, [])
      byFrom.get(l.from).push(l)
    }
  }
  for (const [id, items] of byTo) spread(id, items, true)
  for (const [id, items] of byFrom) spread(id, items, false)
  for (const l of links.filter(isBack)) {
    anchors.set(l.id, { start: { side: 's', t: 0.5, auto: true }, end: { side: 's', t: 0.5, auto: true } })
  }
  setRowAnchors(anchors, links.filter(crossRow), rows)
  for (const l of links) {
    const want = anchors.get(l.id)
    want.start = chosen(l, false) ?? want.start
    want.end = chosen(l, true) ?? want.end
  }
}

/** Patches for the link arrows whose ends are not yet at `anchors`. */
function changedAnchorPatches(map, links, anchors) {
  const patches = []
  const same = (a, b) => (a?.side ?? null) === (b?.side ?? null)
    && (a?.t ?? null) === (b?.t ?? null)
    && !!a?.auto === !!b?.auto
  for (const l of links) {
    const arrow = map[l.id]
    const want = anchors.get(l.id)
    const sb = arrow.props.startBinding
    const eb = arrow.props.endBinding
    if (same(sb.anchor, want.start) && same(eb.anchor, want.end)) continue
    const bind = (b, anchor) => {
      const { anchor: _drop, ...rest } = b
      return anchor ? { ...rest, anchor } : rest
    }
    patches.push({
      id: l.id,
      props: { ...arrow.props, startBinding: bind(sb, want.start), endBinding: bind(eb, want.end) },
    })
  }
  return patches
}

/**
 * Point each link arrow at the sides a flow reads best, after a flow layout:
 *  - forward links leave the right side and enter the left side, spread along
 *    the edge (with the node's tree edge) so arrows never pile onto one point;
 *  - links that loop back leave and enter the bottom, so they run underneath
 *    the steps instead of across them;
 *  - in a Flow wrapped into rows, a link to another row runs between the rows
 *    (flowRowAnchors).
 * Anchors the layout picks carry `auto: true`. An end the human dragged to a
 * side has no `auto`, so it stays where they put it on every later layout;
 * the automatic ends spread around it. Pass `reset: true` (picking Flow again)
 * to tidy every end, chosen ones included. Pass `legacy: true` for a map saved
 * before the mark existed.
 * Pass `flow: false` to hand the arrows back to automatic sides (tree layouts).
 *
 * @returns {Array<{ id: string, props: object }>} arrow patches (only changed ones)
 */
export function linkAnchorPatches(shapes, mapId, { flow = true, reset = false, legacy = false, rows } = {}) {
  const map = asMap(shapes)
  const links = getMapLinks(map, mapId)
  const crossRow = l => flowRowStep(rows, l.from, l.to) !== 0
  const anchors = new Map(links.map(l => [l.id, { start: null, end: null }]))
  // Maps saved before ends were marked carry no `auto` anywhere. An unmarked
  // end on the side the layout would pick was the layout's own; one on any
  // other side was dragged there.
  const picked = flow && !reset && legacy
    ? new Map(linkAnchorPatches(map, mapId, { reset: true }).map(p => [p.id, p.props]))
    : null
  const chosen = (l, end) => {
    if (!flow || reset) return null
    const key = end ? 'endBinding' : 'startBinding'
    const a = map[l.id].props[key]?.anchor
    if (!a?.side || a.auto) return null
    if (picked && picked.get(l.id)?.[key]?.anchor?.side === a.side) return null
    return a
  }

  if (flow) setFlowAnchors(anchors, map, links, { chosen, crossRow, rows })
  return changedAnchorPatches(map, links, anchors)
}
