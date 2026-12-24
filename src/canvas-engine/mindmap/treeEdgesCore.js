/**
 * A6 Canvas Engine — Mind-Map main-path lines in Flow
 *
 * In a Flow map every line should behave the same: click it, label it,
 * restyle it. Links are already arrows. So in Flow, each main-path line is an
 * arrow too: bound from a parent to its child and tagged
 * `meta.mindEdge = { mapId, childId }`. The tree still lives in
 * `meta.mindmap.parentId`; these arrows only follow it. Outside Flow they go
 * away and the map's projected edges draw the lines again. A collapsed branch
 * drops its lines too. The line's look (label, colour, dash, ends) survives
 * either round trip on the child (`meta.mindmap.edgeStyle`).
 *
 * Deleting one of these lines unhooks the child: it becomes a new starting
 * point of the same map.
 *
 * These are the rules, which run without a window: a function that changes the
 * lines takes the board as its first argument, `at` (see mapBoard.js). The
 * window reaches them by way of treeEdges.js.
 */
import { isMindNode, mm, getMapNodes, getLayoutMode, moveNode, updateNode, isHidden } from './graphCore.js'
import { addLinkArrow, flowRowAnchors, flowRowStep } from './linksCore.js'

const boundId = b => b?.shapeId || b?.boundShapeId || null

/** Main-path lines leave the parent's right side and enter the child's left. */
const TREE_ANCHORS = { start: { side: 'e', t: 0.5 }, end: { side: 'w', t: 0.5 } }

const GEOMETRY = new Set(['startX', 'startY', 'endX', 'endY', 'startBinding', 'endBinding'])

/** What a line looks like, without where it sits: kept on the child while the line is gone. */
function lineStyle(arrow) {
  const props = {}
  for (const [k, v] of Object.entries(arrow.props || {})) if (!GEOMETRY.has(k)) props[k] = v
  return {
    props,
    start: arrow.props?.startBinding?.anchor ?? null,
    end: arrow.props?.endBinding?.anchor ?? null,
  }
}

/** Whether `shape` is the arrow drawing a Flow main-path line. */
export function isTreeArrow(shape) {
  return shape?.type === 'arrow' && !!shape.meta?.mindEdge?.childId
}

/**
 * Main-path arrows by the child they lead into. When two claim one child (a
 * paste), the one actually bound to it wins.
 * @returns {Map<string, object>}
 */
export function treeArrowsByChild(shapes) {
  const out = new Map()
  for (const s of Object.values(shapes)) {
    if (!isTreeArrow(s)) continue
    const childId = s.meta.mindEdge.childId
    const prev = out.get(childId)
    if (prev && boundId(prev.props?.endBinding) === childId) continue
    out.set(childId, s)
  }
  return out
}

function wantsArrow(shapes, child, flow) {
  if (!flow || !isMindNode(child)) return false
  const meta = mm(child)
  if (meta.parentId == null || meta.ghost) return false
  // A collapsed branch hides its lines; they come back on expand.
  if (isHidden(shapes, child.id)) return false
  return isMindNode(shapes[meta.parentId])
}

/**
 * Which of a map's main-path arrows go, and patches for those that must follow
 * a new parent. An arrow that goes leaves its look on the child.
 */
function settleTreeArrows(at, shapes, owned, { keep, flow, mapId }) {
  const remove = []
  const patches = []
  for (const arrow of owned) {
    const childId = arrow.meta.mindEdge.childId
    const child = shapes[childId]
    if (keep.get(childId) !== arrow || !wantsArrow(shapes, child, flow)) {
      remove.push(arrow.id)
      // Keep the line's look on the child so it comes back the same.
      if (isMindNode(child) && keep.get(childId) === arrow) updateNode(at, childId, { edgeStyle: lineStyle(arrow) })
      continue
    }
    const parentId = mm(child).parentId
    const sb = arrow.props.startBinding
    const eb = arrow.props.endBinding
    if (boundId(sb) === parentId && boundId(eb) === childId && arrow.meta.mindEdge.mapId === mapId) continue
    patches.push({
      id: arrow.id,
      meta: { ...arrow.meta, mindEdge: { mapId, childId } },
      props: {
        ...arrow.props,
        startBinding: boundId(sb) === parentId ? sb : { shapeId: parentId, anchor: TREE_ANCHORS.start },
        endBinding: boundId(eb) === childId ? eb : { shapeId: childId, anchor: TREE_ANCHORS.end },
      },
    })
  }
  return { remove, patches }
}

/**
 * Bring a map's main-path arrows in line with its tree: one per parent→child
 * visible edge while the map is a Flow, none otherwise. Moves and drags need
 * nothing here: the arrows are bound and follow their nodes.
 *
 * @returns {boolean} whether anything changed
 */
export function syncTreeArrows(at, mapId) {
  const shapes = at.shapes
  const flow = getLayoutMode(shapes, mapId) === 'flow'
  const nodes = getMapNodes(shapes, mapId)
  const nodeIds = new Set(nodes.map(n => n.id))
  const owned = [...Object.values(shapes)].filter(s =>
    isTreeArrow(s) && (s.meta.mindEdge.mapId === mapId || nodeIds.has(s.meta.mindEdge.childId)))
  const keep = treeArrowsByChild(Object.fromEntries(owned.map(s => [s.id, s])))

  const { remove, patches } = settleTreeArrows(at, shapes, owned, { keep, flow, mapId })
  if (remove.length) at.deleteShapes(remove)
  if (patches.length) at.updateShapes(patches)

  let added = 0
  for (const child of nodes) {
    if (keep.has(child.id) && !remove.includes(keep.get(child.id).id)) continue
    if (!wantsArrow(shapes, child, flow)) continue
    const kept = mm(child).edgeStyle
    addLinkArrow(at, mm(child).parentId, child.id, {
      anchors: {
        start: kept?.start ?? TREE_ANCHORS.start,
        end: kept?.end ?? TREE_ANCHORS.end,
      },
      meta: { mindEdge: { mapId, childId: child.id } },
      props: kept?.props ?? null,
    })
    added++
  }
  return remove.length + patches.length + added > 0
}

/** An end the layout placed: the plain main-path side, or one marked `auto`. */
function layoutOwnsEnd(anchor, plain) {
  if (!anchor?.side) return true
  if (anchor.auto) return true
  return anchor.side === plain.side && anchor.t === plain.t
}

/** The sides a main-path line takes: between rows of a wrapped Flow, else right to left. */
function treeArrowSides(rows, parentId, childId) {
  const step = flowRowStep(rows, parentId, childId)
  return step ? flowRowAnchors(step) : TREE_ANCHORS
}

/**
 * After a Flow layout: the main-path line from the last step of a row to the
 * first of the next leaves the bottom and enters the top, so it runs down and
 * back between the rows instead of across them (layoutCore.js wrapFlowRows). Lines
 * go back to right-to-left when the map is one row again. Ends the person
 * dragged to a side stay.
 *
 * @param {string} mapId
 * @param {Map<string, number>} rows row of each step (layoutCore.js flowRowsOf)
 * @returns {number} lines changed
 */
export function alignTreeArrowSides(at, mapId, rows) {
  const patches = []
  for (const arrow of Object.values(at.shapes)) {
    if (!isTreeArrow(arrow) || arrow.meta.mindEdge.mapId !== mapId) continue
    const sb = arrow.props.startBinding
    const eb = arrow.props.endBinding
    const want = treeArrowSides(rows, boundId(sb), boundId(eb))
    const start = layoutOwnsEnd(sb?.anchor, TREE_ANCHORS.start) ? want.start : sb.anchor
    const end = layoutOwnsEnd(eb?.anchor, TREE_ANCHORS.end) ? want.end : eb.anchor
    if (sameSide(sb?.anchor, start) && sameSide(eb?.anchor, end)) continue
    patches.push({ id: arrow.id, props: { ...arrow.props, startBinding: { ...sb, anchor: start }, endBinding: { ...eb, anchor: end } } })
  }
  if (patches.length) at.updateShapes(patches)
  return patches.length
}

function sameSide(a, b) {
  return (a?.side ?? null) === (b?.side ?? null) && (a?.t ?? null) === (b?.t ?? null) && !!a?.auto === !!b?.auto
}

/**
 * Before main-path arrows in `ids` are deleted, unhook each child whose line
 * is going (unless the child is being deleted too): it becomes a new
 * starting point of its map. Call inside the same withHistory as the delete.
 *
 * @returns {string[]} ids of the maps that changed
 */
export function unhookDeletedTreeArrows(at, ids) {
  const shapes = at.shapes
  const going = new Set(ids)
  const maps = new Set()
  for (const id of ids) {
    const arrow = shapes[id]
    if (!isTreeArrow(arrow)) continue
    const child = shapes[arrow.meta.mindEdge.childId]
    if (!isMindNode(child) || going.has(child.id) || mm(child).parentId == null) continue
    moveNode(at, child.id, null)
    maps.add(mm(child).mapId)
  }
  return [...maps]
}
