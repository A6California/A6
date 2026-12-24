/**
 * A6 Canvas Engine — Mind-Map Layout
 *
 * Layout is a projection of the graph (tenet 1) and a suggestion (tenet 5):
 *  - runs on structural change while the map is still auto-laid-out,
 *  - the first human move locks the map — existing nodes then stay put,
 *  - new nodes are placed next to their parent without packing the rest,
 *  - honours collapse (a collapsed node's subtree is not placed).
 *
 * The tidy tree grows one way: right (Map), down (Tree), or up (Roots).
 * Leaves pack in order along the cross axis; each parent centres on its
 * children's span. That guarantees no sibling overlap and no edge crossings
 * within a subtree, while staying simple and deterministic. Radial is a
 * separate layoutMode and ignores direction.
 *
 * Flow is the third layoutMode: a left-to-right flow diagram. It reads the
 * tree plus the map's links (arrows between its nodes, see linksCore.js), so paths
 * can merge and loop back. Each node sits one column after the furthest step
 * that leads into it; arrows that loop back to an earlier step do not push
 * columns.
 *
 * These are the rules, which run without a window: a function that changes the
 * map takes the board as its first argument, `at` (see mapBoard.js). The window
 * reaches them by way of layout.js.
 */
import {
  NODE_W,
  NODE_H,
  isMindNode,
  mm,
  getRoots,
  childrenOf,
  getLayoutMode,
  setLayoutMode,
  getDirection,
  getMapGap,
  setMapGap,
  nodeSizeFor,
  setDirection,
  getSubtreeIds,
  getMapNodes,
  labelOf,
  isMapLayoutLocked,
  unlockMapLayout,
  unpin,
  updateNode,
} from './graphCore.js'
import { getMapLinks, linkAnchorPatches } from './linksCore.js'
import { alignTreeArrowSides, syncTreeArrows } from './treeEdgesCore.js'
import { GROW_DOWN, GROW_UP, isVerticalDirection, normalizeDirection } from './direction.js'

export const H_GAP = 96 // horizontal gap between depth columns
export const V_GAP = 20 // vertical gap between packed leaves/rows
export const ROOT_GAP = 64 // extra vertical gap between separate root trees
export const RADIAL_RING = 220 // radius added per depth ring in radial mode
export const FLOW_ROW_GAP = 32 // vertical gap between nodes in one flow column

/**
 * Compute tidy-tree positions for every visible node of a map.
 *
 * @param {Record<string,object>|object[]} shapes
 * @param {string} mapId
 * @param {object} [opts]
 * @param {number} [opts.originX] page x of the root column (default: current root x or 0)
 * @param {number} [opts.originY] page y of the first row (default: current root y or 0)
 * @param {number} [opts.hGap]
 * @param {number} [opts.vGap]
 * @param {'tree'|'radial'|'flow'} [opts.mode]  default: the map's stored layoutMode, else 'tree'
 * @param {'right'|'down'|'up'} [opts.direction]  tidy-tree grow direction
 * @returns {Array<{ id: string, x: number, y: number }>} positions for visible nodes
 */
export function computeLayout(shapes, mapId, opts = {}) {
  const map = Array.isArray(shapes)
    ? Object.fromEntries(shapes.map(s => [s.id, s]))
    : shapes
  const roots = getRoots(map, mapId)
  if (!roots.length) return []
  const mode = opts.mode ?? getLayoutMode(map, mapId)
  const direction = normalizeDirection(opts.direction ?? getDirection(map, mapId))
  opts = { ...mapGapOpts(getMapGap(map, mapId)), ...opts }

  /** Visible children — empty when the node is collapsed. */
  const visibleChildren = (nodeId) => {
    const node = map[nodeId]
    if (!node || mm(node).collapsed) return []
    return childrenOf(map, mapId, nodeId)
  }

  /** Per-node box — nodes auto-size to their label, so layout reads real w/h. */
  const sizeOf = (nodeId) => {
    const node = map[nodeId]
    return { w: node?.w ?? NODE_W, h: node?.h ?? NODE_H }
  }

  const positions = mode === 'radial'
    ? computeRadial(roots, visibleChildren, opts, sizeOf)
    : mode === 'flow'
      ? computeFlow(roots, visibleChildren, opts, sizeOf, getMapLinks(map, mapId))
      : computeTree(roots, visibleChildren, opts, sizeOf, direction)

  return anchorOnRoot(positions, roots[0], opts)
}

/** Shift the computed positions so the map's first root stays where it is. */
function anchorOnRoot(positions, root, opts) {
  // Anchor on the primary root so relayout is idempotent and the central idea
  // never jumps (tenet 5 — respect spatial intent). The root's current position
  // (or an explicit origin override) is the fixed point.
  const primaryRaw = positions.find(p => p.id === root.id)
  const anchorX = opts.originX ?? root.x ?? 0
  const anchorY = opts.originY ?? root.y ?? 0
  const dx = anchorX - (primaryRaw?.x ?? 0)
  const dy = anchorY - (primaryRaw?.y ?? 0)
  for (const p of positions) {
    p.x += dx
    p.y += dy
  }
  return positions
}

/**
 * Gaps for a map that has its own gap between steps: the gap along the path
 * is that number and the gap between neighbours grows by the same ratio, so a
 * roomier map keeps its proportions. Empty when the map uses the defaults.
 */
export function mapGapOpts(gap) {
  if (!gap) return {}
  const ratio = gap / H_GAP
  return {
    depthGap: gap,
    siblingGap: Math.round(V_GAP * ratio),
    flowRowGap: Math.round(FLOW_ROW_GAP * ratio),
  }
}

/**
 * Tidy tree in one of three grow directions. Depth travels along the grow
 * axis; siblings pack along the cross axis. Same algorithm as the original
 * left-to-right packer — the axes swap for Tree/Roots.
 *
 * @param {'right'|'down'|'up'} direction
 */
function computeTree(roots, visibleChildren, opts, sizeOf, direction = 'right') {
  const depthGap = opts.depthGap ?? opts.hGap ?? H_GAP
  const siblingGap = opts.siblingGap ?? opts.vGap ?? V_GAP
  const vertical = isVerticalDirection(direction)
  const up = direction === GROW_UP

  // Pass 1: largest box along the grow axis at each depth.
  const depthSizes = []
  const walk = (nodeId, depth) => {
    const { w, h } = sizeOf(nodeId)
    const along = vertical ? h : w
    depthSizes[depth] = Math.max(depthSizes[depth] ?? 0, along)
    for (const c of visibleChildren(nodeId)) walk(c.id, depth + 1)
  }
  for (const root of roots) walk(root.id, 0)

  // Origin of each depth row/column.
  //   right/down: TOP-LEFT of the row (children hang off the far edge)
  //   up:         BOTTOM of the row for depth>0 (children share a soil line)
  //               so edges back to the parent are the same length.
  const depthOrigin = [0]
  for (let d = 1; d < depthSizes.length; d++) {
    if (up) {
      const prevNear = d === 1 ? 0 : depthOrigin[d - 1] - depthSizes[d - 1]
      depthOrigin[d] = prevNear - depthGap
    } else {
      depthOrigin[d] = depthOrigin[d - 1] + depthSizes[d - 1] + depthGap
    }
  }

  const positions = []
  let cursor = 0

  const place = (nodeId, depth) => {
    const children = visibleChildren(nodeId)
    const { w, h } = sizeOf(nodeId)
    const crossSize = vertical ? w : h
    let cross
    if (!children.length) {
      cross = cursor
      cursor += crossSize + siblingGap
    } else {
      const childCenters = children.map(c => place(c.id, depth + 1))
      const mid = (childCenters[0] + childCenters[childCenters.length - 1]) / 2
      cross = mid - crossSize / 2
      // A parent larger than its children's span may poke past the packed
      // area — advance the cursor so the next subtree can't overlap it.
      cursor = Math.max(cursor, cross + crossSize + siblingGap)
    }
    let x
    let y
    if (vertical) {
      x = cross
      // Roots: depth 0 is top-aligned (the idea sits on the soil); deeper
      // rows are bottom-aligned to depthOrigin (the soil line of that ring).
      y = up && depth > 0 ? depthOrigin[depth] - h : depthOrigin[depth]
    } else {
      x = depthOrigin[depth]
      y = cross
    }
    positions.push({ id: nodeId, x, y })
    return cross + crossSize / 2
  }

  for (const root of roots) {
    place(root.id, 0)
    cursor += ROOT_GAP
  }
  return positions
}

/**
 * Flow: a layered left-to-right diagram over tree edges plus links.
 *
 *  1. Find loop-back edges with a depth-first walk (an edge into a step that is
 *     still being walked). They are drawn but do not shape the columns.
 *  2. Column = length of the longest forward path from a start node, so a
 *     merge point sits after every path that feeds it.
 *  3. Order each column by where its inputs sit, then stack it, nudging each
 *     node level with its inputs so straight chains stay straight.
 *
 * An arrow that skips columns (a decision's direct path past a side step that
 * rejoins later) gets a lane in every column it crosses. The lane takes room
 * like a node, so a step in that column moves off the arrow's line instead of
 * sitting on it and hiding it. A merge point lines up with its tree parent, so
 * the main path stays straight and the side path bends back into it.
 *
 * Exported for tests; callers use computeLayout(..., { mode: 'flow' }).
 */
export function computeFlow(roots, visibleChildren, opts, sizeOf, links = []) {
  const colGap = opts.depthGap ?? opts.hGap ?? H_GAP
  const rowGap = opts.flowRowGap ?? opts.siblingGap ?? FLOW_ROW_GAP

  const graph = readFlowGraph(roots, visibleChildren, links)
  const { order, pre, out, treeParent } = graph

  // 1. Loop-back edges.
  const back = findFlowLoopBacks(order, out)

  // 2. Columns by longest forward path (Kahn over the forward edges).
  const { preds, layer } = flowLayers(order, out, back)

  const columns = []
  for (const id of order) (columns[layer.get(id)] ||= []).push(id)

  const size = flowSizeReader(sizeOf)
  const entry = addFlowLanes({ order, out, back, layer, preds, pre, columns })

  const colX = flowColumnX(columns, size, colGap)

  // 3. Stack each column, aligned with its inputs.
  const flow = { pre, treeParent, preds, entry, size, rowGap, centerY: new Map() }
  const positions = []
  for (let L = 0; L < columns.length; L++) {
    stackFlowColumn(columns[L] || [], colX[L], flow, positions)
  }
  // 4. A long path goes on in rows below, each read left to right.
  const bandGap = Math.max(colGap, rowGap * 2) + FLOW_BAND_EXTRA
  return wrapFlowRows(positions, { layer, columnCount: columns.length, colX, size, bandGap })
}

/** Steps in one row of a Flow before the path goes on in the next row. */
export const FLOW_MAX_ROW_STEPS = 6
/** Room between two rows of a Flow beyond the column gap: the line down to the next row and the loop-backs run there. */
const FLOW_BAND_EXTRA = 48

/**
 * Wrap a long Flow into rows (test run 2026-11-22: 16 steps made a map
 * 4521px wide and 82px tall). The columns split into the fewest rows of at
 * most FLOW_MAX_ROW_STEPS, as even as they go; each row starts at the left
 * edge and sits below the one before it. Within a row nothing moves.
 */
function wrapFlowRows(positions, { layer, columnCount, colX, size, bandGap }) {
  if (columnCount <= FLOW_MAX_ROW_STEPS) return positions
  const rows = Math.ceil(columnCount / FLOW_MAX_ROW_STEPS)
  const perRow = Math.ceil(columnCount / rows)
  const rowOf = id => Math.floor(layer.get(id) / perRow)
  const extent = []
  for (const p of positions) {
    const r = rowOf(p.id)
    const e = extent[r] ||= { top: Infinity, bottom: -Infinity }
    e.top = Math.min(e.top, p.y)
    e.bottom = Math.max(e.bottom, p.y + size(p.id).h)
  }
  const shiftY = []
  let cursor = extent[0]?.top ?? 0
  for (let r = 0; r < rows; r++) {
    if (!extent[r]) continue
    shiftY[r] = cursor - extent[r].top
    cursor += extent[r].bottom - extent[r].top + bandGap
  }
  // `row` tells the line drawing which steps sit in which row (flowRowsOf).
  return positions.map(p => {
    const r = rowOf(p.id)
    return { id: p.id, x: p.x - colX[r * perRow], y: p.y + shiftY[r], row: r }
  })
}

/** Row of each step of a wrapped Flow, by id; empty when the Flow is one row. */
export function flowRowsOf(positions) {
  return new Map(positions.filter(p => p.row != null).map(p => [p.id, p.row]))
}

/** Prefix of a lane id: a stand-in node for an arrow that skips a column. */
const FLOW_LANE = '\u0000lane:'

/** True when the id is a lane, not a real node. */
function isFlowLane(id) {
  return id.startsWith(FLOW_LANE)
}

/** Where a target reads an input from: the lane, when the arrow skips columns. */
function flowInputOf(entry, from, to) {
  return entry.get(`${from}>${to}`) ?? from
}

/**
 * Walk the visible tree and the links into one edge list.
 * Returns the nodes in tree pre-order (the reading order of the map), each
 * node's place in that order, its outgoing edges and its tree parent.
 */
function readFlowGraph(roots, visibleChildren, links) {
  const order = []
  const pre = new Map()
  const out = new Map()
  const addEdge = (from, to) => {
    if (!out.has(from)) out.set(from, [])
    out.get(from).push(to)
  }
  const treeParent = new Map()
  const walkTree = (id) => {
    if (pre.has(id)) return
    pre.set(id, order.length)
    order.push(id)
    for (const c of visibleChildren(id)) {
      addEdge(id, c.id)
      if (!treeParent.has(c.id)) treeParent.set(c.id, id)
      walkTree(c.id)
    }
  }
  for (const r of roots) walkTree(r.id)
  for (const l of links) {
    if (pre.has(l.from) && pre.has(l.to)) addEdge(l.from, l.to)
  }
  return { order, pre, out, treeParent }
}

/**
 * Find loop-back edges with a depth-first walk: an edge into a step that is
 * still being walked. Returns them as a set of `${from}>${to}` keys.
 */
function findFlowLoopBacks(order, out) {
  const state = new Map()
  const back = new Set()
  const dfs = (id) => {
    state.set(id, 1)
    for (const to of out.get(id) || []) {
      if (state.get(to) === 1) back.add(`${id}>${to}`)
      else if (!state.has(to)) dfs(to)
    }
    state.set(id, 2)
  }
  for (const id of order) if (!state.has(id)) dfs(id)
  return back
}

/**
 * Give each node its column: the length of the longest forward path into it.
 * Also returns each node's forward inputs (`preds`).
 */
function flowLayers(order, out, back) {
  const preds = new Map(order.map(id => [id, []]))
  const indeg = new Map(order.map(id => [id, 0]))
  for (const [from, tos] of out) {
    for (const to of tos) {
      if (back.has(`${from}>${to}`)) continue
      preds.get(to).push(from)
      indeg.set(to, indeg.get(to) + 1)
    }
  }
  const layer = new Map(order.map(id => [id, 0]))
  const queue = order.filter(id => indeg.get(id) === 0)
  while (queue.length) {
    const id = queue.shift()
    for (const to of out.get(id) || []) {
      if (back.has(`${id}>${to}`)) continue
      layer.set(to, Math.max(layer.get(to), layer.get(id) + 1))
      indeg.set(to, indeg.get(to) - 1)
      if (indeg.get(to) === 0) queue.push(to)
    }
  }
  return { preds, layer }
}

/** Size lookup that gives a lane a fixed box and asks `sizeOf` for real nodes. */
function flowSizeReader(sizeOf) {
  const laneSize = { w: 0, h: Math.max(NODE_H, 24) }
  return (id) => (isFlowLane(id) ? laneSize : sizeOf(id))
}

/**
 * Add lanes for forward arrows that skip columns. A lane is a stand-in node
 * with one input (the step before it on the arrow), so it lines up with the
 * arrow. Adds the lanes to `preds`, `pre` and `columns`; returns
 * `${from}>${to}` → the last lane, the target's real input.
 */
function addFlowLanes({ order, out, back, layer, preds, pre, columns }) {
  const entry = new Map()
  for (const from of order) {
    for (const to of out.get(from) || []) {
      if (back.has(`${from}>${to}`)) continue
      const span = layer.get(to) - layer.get(from)
      if (span < 2) continue
      let prev = from
      for (let L = layer.get(from) + 1; L < layer.get(to); L++) {
        const lane = `${FLOW_LANE}${from}>${to}@${L}`
        preds.set(lane, [prev])
        pre.set(lane, pre.get(from))
        if (!columns[L]) columns[L] = []
        columns[L].push(lane)
        prev = lane
      }
      entry.set(`${from}>${to}`, prev)
    }
  }
  return entry
}

/** Column x: each column as wide as its widest node. */
function flowColumnX(columns, size, colGap) {
  const colX = []
  let x = 0
  for (let L = 0; L < columns.length; L++) {
    colX[L] = x
    const widest = Math.max(0, ...(columns[L] || []).map(id => size(id).w))
    x += widest + colGap
  }
  return colX
}

/**
 * Order one column, stack it, and record where its nodes ended up.
 * Sorts `col` in place, sets `flow.centerY` and adds to `positions`.
 */
function stackFlowColumn(col, x, flow, positions) {
  const { pre, size, centerY } = flow
  const desired = flowDesiredCenters(col, flow)
  // Ties go to lanes first: the arrow keeps its line, the step moves aside.
  col.sort((a, b) => (desired.get(a) - desired.get(b)) || (Number(isFlowLane(b)) - Number(isFlowLane(a))) || (pre.get(a) - pre.get(b)))

  const tops = flowColumnTops(col, desired, flow)
  const drift = flowColumnDrift(col, desired, tops, size)
  col.forEach((id, i) => {
    const { h } = size(id)
    const y = tops[i] + drift
    centerY.set(id, y + h / 2)
    if (!isFlowLane(id)) positions.push({ id, x, y })
  })
}

/** Where each node of a column wants its centre: level with its inputs. */
function flowDesiredCenters(col, flow) {
  const { size, rowGap } = flow
  const desired = new Map()
  let fallback = 0
  for (const id of col) {
    desired.set(id, flowDesiredCenter(id, fallback, flow))
    fallback += size(id).h + rowGap
  }
  return desired
}

/**
 * Where one node wants its centre: its tree parent's line for a merge point,
 * else the mean of its inputs, else `fallback` (its place in a plain stack).
 */
function flowDesiredCenter(id, fallback, { preds, entry, treeParent, centerY }) {
  const inputs = isFlowLane(id) ? preds.get(id) : preds.get(id).map(p => flowInputOf(entry, p, id))
  const ys = inputs.map(p => centerY.get(p)).filter(v => v != null)
  // A merge point lines up with its tree parent: the main path stays straight.
  const parent = !isFlowLane(id) && ys.length > 1 && treeParent.has(id) && preds.get(id).includes(treeParent.get(id))
    ? centerY.get(flowInputOf(entry, treeParent.get(id), id))
    : null
  return parent ?? (ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : fallback)
}

/** Top of each node in a sorted column: pushed down to clear the node above. */
function flowColumnTops(col, desired, { size, rowGap }) {
  const tops = []
  let floor = -Infinity
  for (const id of col) {
    const { h } = size(id)
    const top = Math.max(desired.get(id) - h / 2, floor)
    tops.push(top)
    floor = top + h + rowGap
  }
  return tops
}

/**
 * How far to shift a stacked column so it sits as close as it can to where
 * its inputs want it. With lanes in the column, the lanes decide: they carry
 * arrows that must stay straight.
 */
function flowColumnDrift(col, desired, tops, size) {
  const anchors = col.some(isFlowLane) ? col.filter(isFlowLane) : col
  return anchors.reduce((sum, id) => {
    const i = col.indexOf(id)
    return sum + (desired.get(id) - (tops[i] + size(id).h / 2))
  }, 0) / (anchors.length || 1)
}

/**
 * Radial: root at centre, descendants fanned out on concentric rings. Each leaf
 * gets an angular slot; a parent sits at the mean angle of its children. Radius
 * grows one ring per depth. Node centres are placed on the ring, then converted
 * to top-left coords so they match the tree layout's coordinate convention.
 */
function computeRadial(roots, visibleChildren, opts, sizeOf) {
  if (roots.length <= 1) {
    return computeRadialSubtree(roots[0]?.id, visibleChildren, opts, sizeOf, { angleStart: 0, angleSpan: Math.PI * 2 })
  }

  const ring = opts.ring ?? RADIAL_RING
  const leafCount = (nodeId) => {
    const children = visibleChildren(nodeId)
    if (!children.length) return 1
    return children.reduce((sum, c) => sum + leafCount(c.id), 0)
  }
  const rootLeaves = roots.map(r => leafCount(r.id))
  const totalLeaves = Math.max(1, rootLeaves.reduce((a, b) => a + b, 0))
  const positions = []
  let angleCursor = 0
  for (let i = 0; i < roots.length; i++) {
    const angleSpan = (rootLeaves[i] / totalLeaves) * Math.PI * 2
    const angleStart = angleCursor
    const subtree = computeRadialSubtree(roots[i].id, visibleChildren, opts, sizeOf, { angleStart, angleSpan })
    const sectorCenter = angleStart + angleSpan / 2
    const metaRadius = ring
    const rootSize = sizeOf(roots[i].id)
    const targetX = Math.cos(sectorCenter) * metaRadius - rootSize.w / 2
    const targetY = Math.sin(sectorCenter) * metaRadius - rootSize.h / 2
    const rootPos = subtree.find(p => p.id === roots[i].id) || { x: 0, y: 0 }
    const dx = targetX - rootPos.x
    const dy = targetY - rootPos.y
    for (const p of subtree) {
      positions.push({ id: p.id, x: p.x + dx, y: p.y + dy })
    }
    angleCursor += angleSpan
  }
  return positions
}

/** Radial placement for one subtree within an angular sector. */
function computeRadialSubtree(rootId, visibleChildren, opts, sizeOf, { angleStart, angleSpan }) {
  const ring = opts.ring ?? RADIAL_RING
  const positions = []
  const leafCount = (nodeId) => {
    const children = visibleChildren(nodeId)
    if (!children.length) return 1
    return children.reduce((sum, c) => sum + leafCount(c.id), 0)
  }
  const totalLeaves = Math.max(1, leafCount(rootId))
  const slot = angleSpan / totalLeaves
  let leafCursor = 0

  const place = (nodeId, depth) => {
    const children = visibleChildren(nodeId)
    let angle
    if (!children.length) {
      angle = angleStart + (leafCursor + 0.5) * slot
      leafCursor += 1
    } else {
      const childAngles = children.map(c => place(c.id, depth + 1))
      angle = (childAngles[0] + childAngles[childAngles.length - 1]) / 2
    }
    const radius = depth * ring
    const cx = Math.cos(angle) * radius
    const cy = Math.sin(angle) * radius
    const { w, h } = sizeOf(nodeId)
    positions.push({ id: nodeId, x: cx - w / 2, y: cy - h / 2 })
    return angle
  }

  if (rootId) place(rootId, 0)
  return positions
}

/**
 * Shift descendant positions when a pinned parent stayed at its human-chosen
 * coordinates instead of the computed slot.
 */
function adjustPositionsForPinnedAnchors(map, mapId, positions) {
  const posById = Object.fromEntries(positions.map(p => [p.id, { ...p }]))
  for (const p of positions) {
    const shape = map[p.id]
    if (!isMindNode(shape) || !mm(shape).pinned) continue
    const dx = shape.x - p.x
    const dy = shape.y - p.y
    if (dx === 0 && dy === 0) continue
    for (const id of getSubtreeIds(map, p.id)) {
      if (id === p.id || !posById[id]) continue
      posById[id].x += dx
      posById[id].y += dy
    }
  }
  return Object.values(posById)
}

/**
 * Compute and apply layout to the board in a single batch.
 *
 * Once the human has moved any node, the map is manually arranged: existing
 * nodes do not move. Pass `placeIds` to park newly created nodes next to
 * their parent. Pass `force: true` to tidy anyway (explicit Arrange).
 *
 * @returns {number} count of nodes moved
 */
export function applyLayout(at, mapId, opts = {}) {
  let shapes = at.shapes
  if (!opts.force && isMapManuallyArranged(shapes, mapId)) {
    let moved = 0
    for (const id of opts.placeIds || []) moved += placeAddedNode(at, id)
    syncTreeArrows(at, mapId)
    return moved
  }

  if (refreshNodeSizes(at, mapId)) shapes = at.shapes

  let positions = computeLayout(shapes, mapId, opts)
  positions = adjustPositionsForPinnedAnchors(shapes, mapId, positions)
  const updates = movedNodes(shapes, positions)
  if (updates.length) at.updateShapes(updates)
  if ((opts.mode ?? getLayoutMode(shapes, mapId)) === 'flow') {
    settleFlowLines(at, mapId, positions, opts)
    return updates.length
  }
  syncTreeArrows(at, mapId)
  return updates.length
}

/**
 * Nodes auto-size to their label. Refresh any stale boxes (also migrates maps
 * built before auto-sizing, whose long labels truncated).
 *
 * @returns {boolean} whether any box changed
 */
function refreshNodeSizes(at, mapId) {
  const resizes = []
  for (const s of getMapNodes(at.shapes, mapId)) {
    const { w, h } = nodeSizeFor(at, s, labelOf(s))
    if (s.w !== w || s.h !== h) resizes.push({ id: s.id, w, h })
  }
  if (resizes.length) at.updateShapes(resizes)
  return resizes.length > 0
}

/** The nodes a layout moves, with their new places. A pinned node stays. */
function movedNodes(shapes, positions) {
  const updates = []
  for (const p of positions) {
    const shape = shapes[p.id]
    if (!isMindNode(shape)) continue
    if (mm(shape).pinned) continue
    if (shape.x === p.x && shape.y === p.y) continue
    updates.push({ id: p.id, x: p.x, y: p.y })
  }
  return updates
}

/** After a Flow layout moved its steps: point the links and the main-path lines. */
function settleFlowLines(at, mapId, positions, opts) {
  const shapes = at.shapes
  // Maps laid out before link ends were marked `auto` carry unmarked ends the
  // layout itself chose. Sort those from dragged ones once, then mark the map.
  const root = getRoots(shapes, mapId)[0]
  const legacy = !!root && !mm(root).linkSidesMarked
  const rows = flowRowsOf(positions)
  const anchorPatches = linkAnchorPatches(shapes, mapId, { reset: !!opts.resetLinkSides, legacy, rows })
  if (anchorPatches.length) at.updateShapes(anchorPatches)
  if (legacy) updateNode(at, root.id, { linkSidesMarked: true })
  syncTreeArrows(at, mapId)
  alignTreeArrowSides(at, mapId, rows)
}

/** True when any node in the map is pinned (human placed it on purpose). */
export function mapHasPinnedNode(shapes, mapId) {
  return getMapNodes(shapes, mapId).some(n => mm(n).pinned)
}

/** First human drag or a leftover per-node pin — auto-layout is off. */
export function isMapManuallyArranged(shapes, mapId) {
  return isMapLayoutLocked(shapes, mapId) || mapHasPinnedNode(shapes, mapId)
}

function placementGaps(shapes, mapId) {
  const gapOpts = mapGapOpts(getMapGap(shapes, mapId))
  return {
    depthGap: gapOpts.depthGap ?? H_GAP,
    siblingGap: gapOpts.siblingGap ?? V_GAP,
  }
}

function placeAlongCross(parentStart, prev, next, axis, sizeKey, fallbackSize, nodeSize, siblingGap) {
  if (prev) return prev[axis] + (prev[sizeKey] ?? fallbackSize) + siblingGap
  if (!next) return parentStart
  return next[axis] - nodeSize - siblingGap
}

function placedCoordsForParent(node, parent, siblings, dir, { depthGap, siblingGap }) {
  const order = mm(node).order ?? 0
  const prev = siblings.filter(s => (mm(s).order ?? 0) < order).at(-1)
  const next = siblings[0]
  if (dir === GROW_DOWN || dir === GROW_UP) {
    const y = dir === GROW_DOWN
      ? parent.y + (parent.h ?? NODE_H) + depthGap
      : parent.y - (node.h ?? NODE_H) - depthGap
    const x = placeAlongCross(parent.x, prev, next, 'x', 'w', NODE_W, node.w ?? NODE_W, siblingGap)
    return { x, y }
  }
  const x = parent.x + (parent.w ?? NODE_W) + depthGap
  const y = placeAlongCross(parent.y, prev, next, 'y', 'h', NODE_H, node.h ?? NODE_H, siblingGap)
  return { x, y }
}

/**
 * Place only `nodeId` next to its parent / previous sibling. Does not move
 * any other node — used when the human has already arranged the map.
 *
 * @returns {number} 1 if the new node moved, else 0
 */
export function placeAddedNode(at, nodeId) {
  const shapes = at.shapes
  const node = shapes[nodeId]
  if (!isMindNode(node)) return 0
  const meta = mm(node)
  const parent = meta.parentId ? shapes[meta.parentId] : null
  if (!parent) return 0
  const siblings = childrenOf(shapes, meta.mapId, meta.parentId)
    .filter(s => s.id !== nodeId)
  const dir = getDirection(shapes, meta.mapId)
  const { x, y } = placedCoordsForParent(node, parent, siblings, dir, placementGaps(shapes, meta.mapId))
  if (node.x === x && node.y === y) return 0
  at.updateShape(nodeId, { x, y })
  return 1
}

/**
 * After a structural add (human keyboard or Em expand): tidy the whole map
 * only while it is still auto-laid-out. Once any node is pinned, the human has
 * taken spatial ownership — place only the new node(s) and leave everyone else
 * put. First drag is enough; the rest of the map does not have to be pinned.
 *
 * @returns {number} count of nodes moved
 */
export function layoutAfterStructuralChange(at, mapId, newNodeIds = []) {
  return applyLayout(at, mapId, { placeIds: newNodeIds })
}

/**
 * After a human add-child / add-sibling. Delegates to
 * `layoutAfterStructuralChange` so keyboard and Em share the same freeze.
 *
 * @returns {number} count of nodes moved
 */
export function layoutAfterHumanAdd(at, mapId, newNodeId) {
  return layoutAfterStructuralChange(at, mapId, newNodeId ? [newNodeId] : [])
}

/**
 * Human or Em asked for a new grow direction. This is an explicit Arrange:
 * the map becomes a tidy tree again (radial and flow drop back to tree), pins lift,
 * and auto-layout turns back on so Tab/Enter keep the new shape.
 *
 * @returns {number} count of nodes moved
 */
export function applyDirection(at, mapId, direction) {
  const normalized = normalizeDirection(direction)
  setDirection(at, mapId, normalized)
  if (getLayoutMode(at.shapes, mapId) !== 'tree') {
    setLayoutMode(at, mapId, 'tree')
    // Flow pinned its links to fixed sides; a tree hands them back to auto.
    const patches = linkAnchorPatches(at.shapes, mapId, { flow: false })
    if (patches.length) at.updateShapes(patches)
  }
  releaseArrangement(at, mapId)
  return applyLayout(at, mapId, { force: true, direction: normalized })
}

/**
 * Human or Em asked for more (or less) room between the steps of a map. An
 * explicit tidy in the map's own layout: every node moves in place, links and
 * their directions stay bound to the same nodes, and new steps keep the gap.
 * `gap` null goes back to the default.
 *
 * @returns {number} count of nodes moved
 */
export function applySpacing(at, mapId, gap) {
  setMapGap(at, mapId, gap)
  releaseArrangement(at, mapId)
  return applyLayout(at, mapId, { force: true })
}

/** Lift pins and the first-move lock so auto-layout owns the map again. */
function releaseArrangement(at, mapId) {
  for (const n of getMapNodes(at.shapes, mapId)) {
    if (mm(n).pinned) unpin(at, n.id)
  }
  unlockMapLayout(at, mapId)
}

/**
 * Human or Em asked for a flow diagram. Same explicit Arrange as a grow
 * direction: pins lift, the map is tidied as a left-to-right flow, and new
 * steps and links keep it tidy until the human moves a node.
 *
 * @returns {number} count of nodes moved
 */
export function applyFlow(at, mapId) {
  setLayoutMode(at, mapId, 'flow')
  setDirection(at, mapId, 'right')
  releaseArrangement(at, mapId)
  // Picking Flow is an explicit tidy: link sides the human chose go back to auto too.
  return applyLayout(at, mapId, { force: true, resetLinkSides: true })
}
