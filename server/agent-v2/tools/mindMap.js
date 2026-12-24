/**
 * Mind-map tools — Em as a peer in native mind-maps (M3 registry, V2 port).
 *
 * Two tools:
 *  - read_map   — served ENTIRELY server-side from the request-scoped store
 *                 (mindnode shapes carry meta.mindmap structure), so reading a
 *                 map never depends on a client roundtrip.
 *  - mind_map   — mutations. Each action goes to the board as a one-step list
 *                 with a `mindmap` step (boardStep.js), like every other change
 *                 of Em's. The board engine applies it with the same rules the
 *                 human keyboard uses (tenet 3), and the answer brings the items
 *                 it changed into the request-scoped store, so a read_map later
 *                 in the turn sees the board as it is.
 *
 * Honesty contract (A6-200): a mutation that the client does not confirm in
 * time is reported as unconfirmed — never claimed as done.
 */

import { executeMoveMap, resolveMindmapCreatePlacement } from './placement/mindmapPlacement.js'
import { commitBoardStep, commitMindmapStep } from './boardStep.js'
import { lockedAnswer, lockedFields } from './change-board/lockedItems.js'

const MAX_LABELS = 7
const BUILD_MAX_NODES = 60

const MUTATING_ACTIONS = new Set([
  'create_map',
  'create_nodes',
  'expand_node',
  'restructure',
  'rename_node',
  'annotate',
  'summarize_subtree',
  'propose_delete',
  'confirm_delete',
  'set_direction',
  'link',
  'build_map',
  'move_map',
  'set_spacing',
])

/** Smallest and largest gap between map steps, in px (the canvas clamps to the same). */
const GAP_MIN = 24
const GAP_MAX = 480
/** The canvas's default gap between map steps (H_GAP in src/canvas-engine/mindmap/layout.js). */
const DEFAULT_GAP = 96

export const readSchema = {
  type: 'function',
  function: {
    name: 'read_map',
    description: 'Read a mind-map as an indented outline with node ids, plus ancestor/sibling/children context for a focus node. Use this BEFORE mind-map mutations so additions fit the existing structure. Call with no arguments to list all maps on the board.',
    parameters: {
      type: 'object',
      properties: {
        mapId: { type: 'string', description: 'Map to read (from a mindnode\'s mapId in the scene). Optional when nodeId is given.' },
        nodeId: { type: 'string', description: 'Focus node — returns its ancestors, siblings, and children alongside the outline.' },
        scope: { type: 'string', enum: ['full', 'subtree'], description: 'With nodeId: "subtree" limits the outline to that node\'s subtree. Default "full".' },
      },
    },
  },
}

export const schema = {
  type: 'function',
  function: {
    name: 'mind_map',
    description: `Create or edit a native mind-map. Node labels are 1–5 words. Read the map first (read_map) so additions fit the structure.

Actions:
- build_map { label, direction?, children, links?, fill?, ghost?, anchorId?, side? } — a whole map in ONE call: the root, every node under it, the merges and loop backs, and node colors. Prefer it whenever you know the whole structure up front (a flowchart, a process, a breakdown). children is nested: [{ label, key?, fill?, children? }]. links: [{ from, to, label? }], where from and to are a node's key or its exact label. fill colors that node (hex, e.g. "#FFE299", a palette name, or "emphasis" for the one focal step in brick); the root's color is the top-level fill. A6 automatically finds collision-free space (checking right, below, left, above, and zooming out if crowded); pass anchorId/side when placing relative to a specific item. Returns mapId, rootId, placement, and ids (key or label → node id). Up to ${BUILD_MAX_NODES} nodes.
- create_map { label, labels?, x?, y?, direction?, anchorId?, side? } — new map: root topic + up to ${MAX_LABELS} first-level children. direction: "right" (Map, default), "down" (Tree / org chart / breakdown), "up" (Roots / foundations / causes), or "flow" (Flow, see below). Pick from the user's words; do not ask them to choose.
- move_map { mapId? | nodeId?, side?, anchorId?, x?, y?, dx?, dy? } — move an entire mind-map together in one undo step without breaking its layout. Prefer side ("below" | "right" | "left" | "above") + optional anchorId so A6 lands the whole map in clear space without covering other items; or pass x/y (target top-left of the map) or dx/dy. (change_board move on any map node also auto-expands to the whole map.)
- create_nodes { parentId, labels, ghost? } — add up to ${MAX_LABELS} children under a node.
- expand_node { nodeId, labels, ghost? } — same as create_nodes; include one lateral/unexpected angle among the expected ones.
- restructure { moves: [{nodeId, newParentId, index?}] } or { group: {nodeIds, parentId, label} } — reparent nodes, or cluster nodes under a new group node.
- rename_node { nodeId, label } — change a node's label. ALWAYS use this for renames — never change_board or other canvas tools.
- annotate { nodeId, note } — attach a short observation to a node without changing structure.
- summarize_subtree { nodeId, gist, collapse? } — persist a one-line gist on a node; optionally collapse it.
- propose_delete { nodeId } — mark a subtree for deletion when removal is YOUR idea or the user sounds tentative ("maybe cut Search?"). The human confirms before anything is removed.
- confirm_delete { nodeId } — the user has explicitly confirmed the deletion in chat. That includes a direct, unambiguous request in a single message ("go ahead and delete Search", "I've decided — remove it", "confirm the deletion"): do NOT re-propose in that case, confirm_delete directly. A prior propose_delete is not required when consent is explicit.
- set_direction { direction, mapId? | nodeId? } — reflow an existing map: "right" (Map), "down" (Tree), "up" (Roots), or "flow" (Flow). Use when the user asks to make it a tree, org chart, hierarchy, root system, flow, or grow the other way. This is an explicit tidy — it rearranges nodes.
- set_spacing { gap, mapId? | nodeId? } — more or less room between the steps of a map ("space it out", "too cramped", "120px apart"). gap is px between one step and the next (the default is 96; read_map shows the map's gap). The map is re-tidied in place as one undo step: every node moves, nothing is deleted or re-made, and every arrow keeps its ends and direction. Returns gapBefore, gap and moved.
- link { links: [{ fromId, toId, label? }] } — join two ideas of the same map with a link arrow: a merge (several paths into one step) or a loop back (a later step feeding an earlier one, e.g. a feedback loop). Up to ${MAX_LABELS} per call. label sits on the arrow ("R: more people, more births"). Linking a pair that is already linked only changes its label. The way back along a tree edge is allowed (child → parent makes a two-step loop); repeating a tree edge parent → child is not.

Map, Tree, Roots and Flow are the four layouts of one mind map (the human sees them as one picker in the map's right-click menu). Map/Tree/Roots are trees: every idea has one parent, nothing merges or loops. Flow is for processes and systems: steps run left to right along the tree, and links add merges and loop backs; the Flow tidy places a merge after every path into it and runs loop backs underneath the steps. For a flowchart, process, cycle, feedback loop, causal loop, stock-and-flow, or anything where paths join or return, use Flow (a step labelled as a question is drawn as a decision diamond): build the main path as a tree, set direction "flow", then add link for every merge and loop back. NEVER draw arrows between mind-map nodes with change_board or other canvas tools: those are loose arrows the map does not know, they don't follow the layout, and they double up the arrowheads. read_map shows the map's layout and its links.

Set ghost:true when adding ideas the user did not ask for (they render as suggestions the user accepts with Tab or dismisses with Esc). Use ghost:false when the user explicitly asked you to add these nodes. Layout is automatic — move whole maps with move_map (or change_board move, which auto-expands to the whole map); never resize, delete, or draw loose arrows on map nodes with other canvas tools. Nodes auto-size to their label (wider up to a cap, then the text wraps), so prefer short labels but don't mangle a phrase to fit — nothing truncates.

To color-code nodes (mark focus areas, delegation, status), set fill in build_map, or recolor existing nodes with a change_board update on the node ids with color (hex tint, palette name, or "emphasis"; "none" resets). Background color is the one visual property mind-map nodes take from change_board.`,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...MUTATING_ACTIONS] },
        label: { type: 'string', description: 'create_map: root topic. rename_node: the new label. restructure group: the group node label.' },
        labels: { type: 'array', items: { type: 'string' }, description: `Node labels, 1–5 words each, max ${MAX_LABELS}.` },
        parentId: { type: 'string', description: 'create_nodes: parent node id.' },
        nodeId: { type: 'string', description: 'Target node id (expand_node, rename_node, annotate, summarize_subtree, propose_delete, confirm_delete).' },
        ghost: { type: 'boolean', description: 'Render new nodes as unaccepted suggestions. Default false; use true for unsolicited ideas.' },
        note: { type: 'string', description: 'annotate: the observation text.' },
        gist: { type: 'string', description: 'summarize_subtree: the one-line summary.' },
        collapse: { type: 'boolean', description: 'summarize_subtree: collapse the subtree after summarizing.' },
        moves: {
          type: 'array',
          description: 'restructure: explicit reparenting operations.',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string' },
              newParentId: { type: 'string' },
              index: { type: 'number' },
            },
            required: ['nodeId', 'newParentId'],
          },
        },
        group: {
          type: 'object',
          description: 'restructure: cluster nodes under a new group node.',
          properties: {
            nodeIds: { type: 'array', items: { type: 'string' } },
            parentId: { type: 'string' },
            label: { type: 'string' },
          },
          required: ['nodeIds', 'parentId'],
        },
        x: { type: 'number', description: 'create_map / move_map: x position. Omit to let A6 pick clear space automatically (preferred).' },
        y: { type: 'number', description: 'create_map / move_map: y position. Omit to let A6 pick clear space automatically (preferred).' },
        gap: { type: 'number' },
        dx: { type: 'number', description: 'move_map: horizontal offset to shift every node in the map.' },
        dy: { type: 'number', description: 'move_map: vertical offset to shift every node in the map.' },
        mapId: { type: 'string', description: 'Target map id (set_direction, move_map).' },
        anchorId: { type: 'string', description: 'create_map / build_map / move_map: item id to place the map next to (e.g. a document).' },
        side: { type: 'string', enum: ['right', 'below', 'left', 'above'], description: 'create_map / build_map / move_map: preferred side relative to anchorId or current view.' },
        direction: {
          type: 'string',
          enum: ['right', 'down', 'up', 'map', 'roots', 'flow'],
          description: 'create_map / set_direction: "right" or "map" = classic left-to-right mind map; "down" = tree / org chart (children below); "up" or "roots" = root system (children above); "flow" = process / systems flow that can merge and loop back (add the merges and loops with link). Default right.',
        },
        children: {
          type: 'array',
          description: 'build_map: the nodes under the root, nested. Each is { label, key?, fill?, children? }.',
          items: { type: 'object' },
        },
        fill: { type: 'string', description: 'build_map: the root node\'s background color (hex).' },
        links: {
          type: 'array',
          description: `link: up to ${MAX_LABELS} links { fromId, toId, label? }, each from one idea to another of the same map (node ids). build_map: any number of links; each end is a node's key or exact label, as from/to or fromId/toId.`,
          items: {
            type: 'object',
            properties: {
              fromId: { type: 'string', description: 'link: source node id. build_map: a key or label.' },
              toId: { type: 'string', description: 'link: target node id. build_map: a key or label.' },
              from: { type: 'string', description: 'build_map: same as fromId.' },
              to: { type: 'string', description: 'build_map: same as toId.' },
              label: { type: 'string', description: 'Short text on the arrow.' },
            },
          },
        },
      },
      required: ['action'],
    },
  },
}

// ── read_map: pure traversal over the request-scoped store ──────────────────

const isMindNode = (shape) => !!shape && shape.type === 'mindnode' && !!shape.meta?.mindmap
const mmOf = (shape) => shape?.meta?.mindmap || {}
const labelOf = (shape) => String(shape?.props?.content ?? '').trim() || '(untitled)'
const byOrder = (a, b) => (mmOf(a).order ?? 0) - (mmOf(b).order ?? 0)

function normalizeGrow(value) {
  const v = String(value || '').toLowerCase().trim()
  if (v === 'down') return 'down'
  if (v === 'up' || v === 'roots' || v === 'root') return 'up'
  if (v === 'right' || v === 'map' || v === 'ltr') return 'right'
  return null
}

const isFlowValue = (value) => String(value || '').toLowerCase().trim() === 'flow'

/** What the map picker shows: flow, or the tree's grow direction. */
function layoutOf(root) {
  if (mmOf(root).layoutMode === 'flow') return 'flow'
  return { right: 'map', down: 'tree', up: 'roots' }[normalizeGrow(mmOf(root).direction) || 'right']
}

const boundId = (binding) => binding?.shapeId || binding?.boundShapeId || (typeof binding === 'string' ? binding : null)

const inMap = (shape, mapId) => isMindNode(shape) && mmOf(shape).mapId === mapId

/** One link arrow inside map `mapId`: bound at both ends to its nodes. Null for anything else. */
function mapLinkOf(shapes, s, mapId) {
  if (s?.type !== 'arrow') return null
  if (s.meta?.mindEdge) return null // a Flow main-path line, already in the outline
  const from = boundId(s.props?.startBinding)
  const to = boundId(s.props?.endBinding)
  if (!from || !to || from === to) return null
  if (!inMap(shapes[from], mapId) || !inMap(shapes[to], mapId)) return null
  return { id: s.id, fromId: from, toId: to, label: String(s.props?.label || '').trim() }
}

/** Link arrows inside a map: arrows bound at both ends to nodes of `mapId`. */
function mapLinks(shapes, mapId) {
  const out = []
  for (const s of Object.values(shapes)) {
    const link = mapLinkOf(shapes, s, mapId)
    if (link) out.push(link)
  }
  return out
}

function mapNodes(shapes, mapId) {
  return Object.values(shapes).filter(s => isMindNode(s) && mmOf(s).mapId === mapId)
}

function childrenOf(nodes, parentId) {
  return nodes.filter(n => (mmOf(n).parentId ?? null) === parentId).sort(byOrder)
}

function nodeMarks(node) {
  const meta = mmOf(node)
  const marks = []
  if (meta.collapsed) marks.push('[collapsed]')
  if (meta.pinned) marks.push('[pinned]')
  if (meta.pendingDelete) marks.push('[pending-delete]')
  if (meta.author === 'muse') marks.push(meta.ghost ? '[Em suggestion — unaccepted]' : '[Em]')
  return marks.length ? ` ${marks.join(' ')}` : ''
}

function outlineLines(nodes, parentId, depth, lines) {
  for (const node of childrenOf(nodes, parentId)) {
    lines.push(`${'  '.repeat(depth)}- ${labelOf(node)} (${node.id})${nodeMarks(node)}`)
    outlineLines(nodes, node.id, depth + 1, lines)
  }
}

function ancestorsOf(shapes, nodeId) {
  const out = []
  let current = shapes[nodeId]
  let guard = 0
  while (current && mmOf(current).parentId && guard++ < 100) {
    current = shapes[mmOf(current).parentId]
    if (current) out.push(current)
  }
  return out
}

/** Every map on the board, for the model to pick from. */
function listMaps(shapes, allMindnodes, note) {
  const mapIds = [...new Set(allMindnodes.map(n => mmOf(n).mapId))]
  return {
    maps: mapIds.map(id => {
      const nodes = mapNodes(shapes, id)
      const root = nodes.find(n => !mmOf(n).parentId)
      return {
        mapId: id,
        rootLabel: root ? labelOf(root) : '(no root)',
        nodeCount: nodes.length,
        direction: normalizeGrow(mmOf(root)?.direction) || 'right',
        layout: layoutOf(root),
      }
    }),
    ...(note ? { note } : {}),
  }
}

/** The map a read_map call targets: { mapId }, or { stale: true } for a node id that is no longer a mind-node. */
function readTarget(shapes, args) {
  if (args?.mapId || !args?.nodeId) return { mapId: args?.mapId }
  if (!isMindNode(shapes[args.nodeId])) return { stale: true }
  return { mapId: mmOf(shapes[args.nodeId]).mapId }
}

/** The outline lines of a map, or of one subtree when asked: { lines } or { error }. */
function outlineOf(shapes, nodes, args) {
  const subtreeRootId = args?.scope === 'subtree' && args?.nodeId ? args.nodeId : null
  const lines = []
  if (!subtreeRootId) {
    outlineLines(nodes, null, 0, lines)
    return { lines }
  }
  const rootNode = shapes[subtreeRootId]
  if (!isMindNode(rootNode)) return { error: `Node ${subtreeRootId} is not a mind-map node` }
  lines.push(`- ${labelOf(rootNode)} (${rootNode.id})${nodeMarks(rootNode)}`)
  outlineLines(nodes, subtreeRootId, 1, lines)
  return { lines }
}

/** In a Flow, main-path lines are arrows the human can label. */
function pathLabelsOf(shapes, mapId) {
  const pathLabels = Object.values(shapes).filter(s =>
    s?.type === 'arrow' && s.meta?.mindEdge && String(s.props?.label || '').trim() &&
    isMindNode(shapes[s.meta.mindEdge.childId]) && mmOf(shapes[s.meta.mindEdge.childId]).mapId === mapId)
  return pathLabels.map(s => {
    const child = shapes[s.meta.mindEdge.childId]
    const parent = shapes[mmOf(child).parentId]
    return { childId: child.id, text: `${parent ? labelOf(parent) : '?'} → ${labelOf(child)} "${String(s.props.label).trim()}"` }
  })
}

/** Ancestors, siblings and children of the focus node. */
function focusOf(shapes, nodes, nodeId) {
  const focusNode = shapes[nodeId]
  const parentId = mmOf(focusNode).parentId ?? null
  return {
    nodeId,
    label: labelOf(focusNode),
    ancestors: ancestorsOf(shapes, nodeId).map(labelOf),
    siblings: childrenOf(nodes, parentId).map(labelOf),
    children: childrenOf(nodes, nodeId).map(labelOf),
  }
}

/** What read_map answers for one map. */
function readMap(shapes, nodes, mapId, args) {
  const outline = outlineOf(shapes, nodes, args)
  if (outline.error) return { error: outline.error }

  const root = nodes.find(n => !mmOf(n).parentId)
  const result = {
    mapId,
    nodeCount: nodes.length,
    direction: normalizeGrow(mmOf(root)?.direction) || 'right',
    layout: layoutOf(root),
    gap: Number(mmOf(root)?.gap) || DEFAULT_GAP,
    outline: outline.lines.join('\n'),
  }
  const links = mapLinks(shapes, mapId)
  if (links.length) {
    result.links = links.map(l => ({
      ...l,
      text: `${labelOf(shapes[l.fromId])} → ${labelOf(shapes[l.toId])}${l.label ? ` "${l.label}"` : ''}`,
    }))
  }
  const pathLabels = pathLabelsOf(shapes, mapId)
  if (pathLabels.length) result.pathLabels = pathLabels
  if (args?.nodeId && isMindNode(shapes[args.nodeId])) result.focus = focusOf(shapes, nodes, args.nodeId)
  return result
}

export async function readHandler(args, ctx) {
  const state = ctx.getStoreState?.()
  if (!state?.shapes) return { error: 'No canvas state available' }
  const shapes = state.shapes

  const allMindnodes = Object.values(shapes).filter(isMindNode)
  if (!allMindnodes.length) {
    return { maps: [], note: 'No mind-maps on this board. Use mind_map create_map to start one.' }
  }

  const target = readTarget(shapes, args)
  if (target.stale) {
    // Stale/wrong node id (e.g. remembered from before a restructure) —
    // re-orient instead of erroring: hand back the live maps to re-read.
    return listMaps(shapes, allMindnodes, `Node ${args.nodeId} is not a mind-map node on this board (it may have been replaced). Current maps listed — re-read before targeting nodes.`)
  }
  // No target — list the maps so the model can pick one.
  if (!target.mapId) return listMaps(shapes, allMindnodes)

  const nodes = mapNodes(shapes, target.mapId)
  if (!nodes.length) {
    return listMaps(shapes, allMindnodes, `No mind-map with mapId ${target.mapId} (it may have been rebuilt). Current maps listed — use one of these mapIds.`)
  }
  return readMap(shapes, nodes, target.mapId, args)
}

// ── mind_map: each action as one step on the board ─────────────────────

function paramsFor(action, args) {
  switch (action) {
    case 'create_map':
      return { label: args.label, labels: args.labels, x: args.x, y: args.y, direction: args.direction }
    case 'set_direction':
      return { mapId: args.mapId, nodeId: args.nodeId, direction: args.direction }
    case 'link':
      return {
        links: (args.links || []).map(l => ({
          fromId: l.fromId,
          toId: l.toId,
          ...(l.label != null ? { label: String(l.label) } : {}),
        })),
      }
    case 'create_nodes':
      return { parentId: args.parentId, labels: args.labels, ghost: args.ghost === true }
    case 'expand_node':
      return { nodeId: args.nodeId, labels: args.labels, ghost: args.ghost === true }
    case 'restructure':
      return args.group ? { group: args.group } : { moves: args.moves }
    case 'rename_node':
      return { nodeId: args.nodeId, label: args.label }
    case 'annotate':
      return { nodeId: args.nodeId, note: args.note }
    case 'summarize_subtree':
      return { nodeId: args.nodeId, gist: args.gist, collapse: args.collapse === true }
    case 'propose_delete':
    case 'confirm_delete':
      return { nodeId: args.nodeId }
    default:
      return {}
  }
}

/** What is wrong with a set_spacing call, or null. */
function spacingProblem(args) {
  if (!args.mapId && !args.nodeId) return 'set_spacing requires mapId or nodeId.'
  if (args.gap === null) return null
  const gap = Number(args.gap)
  if (args.gap === undefined || typeof args.gap === 'boolean' || !Number.isFinite(gap)) {
    return `set_spacing requires gap: px between one step and the next (${GAP_MIN}–${GAP_MAX}), or null for the default.`
  }
  return null
}

/** What the canvas gets for actions that have their own params. */
const OWN_PARAMS = {
  set_spacing: (args) => ({ mapId: args.mapId, nodeId: args.nodeId, gap: args.gap ?? null }),
}

function buildMapProblem(args) {
  if (!String(args.label || '').trim()) return 'build_map requires label (the root topic).'
  if (!Array.isArray(args.children) || !args.children.length) return 'build_map requires children: [{ label, children? }].'
  if (args.direction != null && !normalizeGrow(args.direction) && !isFlowValue(args.direction)) return 'build_map direction must be right, down, up or flow.'
  return null
}

function createMapProblem(args) {
  if (!String(args.label || '').trim()) return 'create_map requires label (the root topic).'
  if (args.direction != null && !normalizeGrow(args.direction) && !isFlowValue(args.direction)) {
    return 'create_map direction must be flow, right (map), down (tree), or up (roots).'
  }
  return null
}

function setDirectionProblem(args) {
  if (!args.mapId && !args.nodeId) return 'set_direction requires mapId or nodeId.'
  if (!normalizeGrow(args.direction) && !isFlowValue(args.direction)) return 'set_direction requires direction: flow, right (map), down (tree), or up (roots).'
  return null
}

function linkProblem(args) {
  if (!Array.isArray(args.links) || !args.links.length) return 'link requires links: [{ fromId, toId, label? }].'
  if (args.links.some(l => !l?.fromId || !l?.toId)) return 'Every link needs fromId and toId (node ids from read_map).'
  if (args.links.length > MAX_LABELS) return `Too many links — max ${MAX_LABELS} per call.`
  return null
}

const needsNodeId = (action) => (args) => (args.nodeId ? null : `${action} requires nodeId.`)

/** Checks whose answer is the whole check for that action. */
const ACTION_PROBLEMS = { set_spacing: spacingProblem, build_map: buildMapProblem }

/** Checks for one action; the label count is checked after them. */
const ARGUMENT_PROBLEMS = {
  create_map: createMapProblem,
  create_nodes: (args) => (!args.parentId || !args.labels?.length ? 'create_nodes requires parentId and labels.' : null),
  expand_node: (args) => (!args.nodeId || !args.labels?.length ? 'expand_node requires nodeId and labels.' : null),
  restructure: (args) => (!args.moves?.length && !args.group ? 'restructure requires moves or group.' : null),
  rename_node: (args) => (!args.nodeId || !String(args.label || '').trim() ? 'rename_node requires nodeId and label.' : null),
  annotate: (args) => (!args.nodeId || !String(args.note || '').trim() ? 'annotate requires nodeId and note.' : null),
  summarize_subtree: (args) => (!args.nodeId || !String(args.gist || '').trim() ? 'summarize_subtree requires nodeId and gist.' : null),
  propose_delete: needsNodeId('propose_delete'),
  confirm_delete: needsNodeId('confirm_delete'),
  set_direction: setDirectionProblem,
  link: linkProblem,
}

function labelCountProblem(args) {
  return args.labels?.length > MAX_LABELS ? `Too many labels — max ${MAX_LABELS} per call. Ask before adding more.` : null
}

function validate(action, args) {
  if (ACTION_PROBLEMS[action]) return ACTION_PROBLEMS[action](args)
  return ARGUMENT_PROBLEMS[action]?.(args) || labelCountProblem(args)
}

/** Flatten the outline: every node gets a path key; children keep their order. */
function flattenOutline(children) {
  const nodes = []
  const walk = (list, parentPath) => {
    list.forEach((raw, i) => {
      const label = String(raw?.label ?? '').trim()
      if (!label) return
      const path = `${parentPath}/${i}`
      nodes.push({ path, parentPath, label, key: raw.key != null ? String(raw.key) : null, fill: raw.fill || null })
      if (Array.isArray(raw.children)) walk(raw.children, path)
    })
  }
  walk(children, 'root')
  return nodes
}

/** The keys in an outline: { keys }, or { error } when one is used twice. */
function outlineKeys(nodes) {
  const keys = new Set()
  for (const n of nodes) {
    if (!n.key) continue
    if (keys.has(n.key)) return { error: `build_map: the key "${n.key}" is used twice. Keys must be unique.` }
    keys.add(n.key)
  }
  return { keys }
}

/** Every name a link can use (root label, labels, keys) and the labels that name more than one node. */
function outlineNames(rootLabel, nodes, keys) {
  const pathByName = new Map([[rootLabel, 'root']])
  const ambiguous = new Set()
  for (const n of nodes) {
    if (keys.has(n.label) && n.key !== n.label) continue // a key wins over a label with the same text
    if (pathByName.has(n.label) && pathByName.get(n.label) !== n.path) ambiguous.add(n.label)
    else pathByName.set(n.label, n.path)
  }
  for (const n of nodes) if (n.key) pathByName.set(n.key, n.path)
  return { pathByName, ambiguous, keys }
}

/** The outline path a link end names: { path } or { error }. */
function linkEndPath(names, name) {
  const k = String(name ?? '').trim()
  if (!k) return { error: 'a link is missing an end: give from and to (or fromId and toId)' }
  if (names.ambiguous.has(k) && !names.keys.has(k)) return { error: `"${k}" names more than one node; give those nodes a key and link by key` }
  if (!names.pathByName.has(k)) return { error: `no node named "${k}" to link` }
  return { path: names.pathByName.get(k) }
}

/** Every link as a pair of outline paths: { planned }, or { refusal } before anything is built. */
function planLinks(links, names) {
  const planned = []
  for (const l of links || []) {
    const from = linkEndPath(names, l?.from ?? l?.fromId)
    const to = linkEndPath(names, l?.to ?? l?.toId)
    const bad = from.error || to.error
    if (bad) return { refusal: { action: 'build_map', confirmed: false, error: `build_map: ${bad}. Nothing was built.` } }
    planned.push({ from: from.path, to: to.path, ...(l.label ? { label: String(l.label) } : {}) })
  }
  return { planned }
}

/** Check every name before anything lands, so a bad link never leaves a half-built map. */
function planBuild(args) {
  const nodes = flattenOutline(args.children)
  if (!nodes.length) return { refusal: { error: 'build_map: every child needs a label.' } }
  if (nodes.length > BUILD_MAX_NODES) return { refusal: { error: `build_map takes up to ${BUILD_MAX_NODES} nodes; this outline has ${nodes.length}. Build the first part, then add to it with create_nodes.` } }
  const rootLabel = String(args.label).trim()
  const { keys, error } = outlineKeys(nodes)
  if (error) return { refusal: { error } }
  const names = outlineNames(rootLabel, nodes, keys)
  const links = planLinks(args.links, names)
  if (links.refusal) return { refusal: links.refusal }
  return { nodes, rootLabel, names, plannedLinks: links.planned }
}

/** One build_map step through the same handler an agent would call. Throws when it does not land. */
async function buildStep(sub, ctx) {
  const result = await handler(sub, ctx)
  if (result?.error || result?.confirmed === false) {
    throw Object.assign(new Error(result?.error || result?.note || `${sub.action} was not confirmed`), { step: sub.action })
  }
  return result
}

/** create_map with the first level. create_map takes no ghost flag: for suggestions, the first level goes through create_nodes too. */
async function buildRoot(run, start) {
  const first = run.ghost ? [] : run.plan.nodes.filter((n) => n.parentPath === 'root').slice(0, MAX_LABELS)
  const created = await buildStep({
    action: 'create_map', label: run.plan.rootLabel, x: start.x, y: start.y,
    direction: run.args.direction, labels: first.map((n) => n.label),
  }, run.ctx)
  run.idOf.set('root', created.rootId)
  first.forEach((n, i) => run.idOf.set(n.path, created.ids?.[i]))
  run.done.nodes += 1 + first.length
  return created
}

/** Breadth first: a parent exists before its children are added. */
async function buildChildren(run) {
  const { nodes } = run.plan
  const parents = ['root', ...nodes.map((n) => n.path)]
  for (const parentPath of parents) {
    const kids = nodes.filter((n) => n.parentPath === parentPath && !run.idOf.has(n.path))
    for (let i = 0; i < kids.length; i += MAX_LABELS) {
      const chunk = kids.slice(i, i + MAX_LABELS)
      const parentId = run.idOf.get(parentPath)
      if (!parentId) throw Object.assign(new Error(`no id for the parent of "${chunk[0].label}"`), { step: 'create_nodes' })
      const added = await buildStep({ action: 'create_nodes', parentId, labels: chunk.map((n) => n.label), ghost: run.ghost }, run.ctx)
      chunk.forEach((n, j) => run.idOf.set(n.path, added.ids?.[j]))
      run.done.nodes += chunk.length
    }
  }
}

async function buildLinks(run) {
  const { idOf } = run
  const links = run.plan.plannedLinks.map((l) => ({ fromId: idOf.get(l.from), toId: idOf.get(l.to), ...(l.label ? { label: l.label } : {}) }))
  for (let i = 0; i < links.length; i += MAX_LABELS) {
    await buildStep({ action: 'link', links: links.slice(i, i + MAX_LABELS) }, run.ctx)
    run.done.links += Math.min(MAX_LABELS, links.length - i)
  }
}

/** One style call per color. */
async function buildColors(run) {
  const fills = new Map()
  const addFill = (fill, id) => { if (fill && id) fills.set(fill, [...(fills.get(fill) || []), id]) }
  addFill(run.args.fill, run.idOf.get('root'))
  for (const n of run.plan.nodes) addFill(n.fill, run.idOf.get(n.path))
  for (const [fill, targets] of fills) {
    const step = { id: 'map-colour', actionType: 'manipulate', params: { operation: 'style', targets, params: { fill } } }
    const styled = await commitBoardStep(run.ctx, step, { goal: 'Em style shapes', label: 'Canvas arrangement' })
    if (styled.error) throw Object.assign(new Error(styled.error), { step: 'style' })
    run.done.colored += targets.length
  }
}

/** The name → node id table build_map answers with (names that are not ambiguous, and keys). */
function builtIds(run) {
  const { pathByName, ambiguous, keys } = run.plan.names
  return Object.fromEntries([...pathByName].filter(([name]) => !ambiguous.has(name) || keys.has(name)).map(([name, path]) => [name, run.idOf.get(path)]))
}

/**
 * build_map: one call for a whole map. It runs the same steps an agent would
 * (create_map, create_nodes per parent, link, then one style per color), so
 * the map, its layout and its undo history are exactly what those make.
 */
async function buildMap(args, ctx) {
  const plan = planBuild(args)
  if (plan.refusal) return plan.refusal

  const run = { args, ctx, plan, ghost: args.ghost === true, idOf: new Map(), done: { nodes: 0, links: 0, colored: 0 } }
  const autoPlace = resolveMindmapCreatePlacement({
    args,
    tree: { label: plan.rootLabel, children: args.children },
    state: ctx.getStoreState?.() || {},
    ctx,
  })
  const start = { x: args.x ?? autoPlace?.x, y: args.y ?? autoPlace?.y }
  try {
    const created = await buildRoot(run, start)
    await buildChildren(run)
    await buildLinks(run)
    await buildColors(run)
    return {
      action: 'build_map', confirmed: true, mapId: created.mapId, rootId: run.idOf.get('root'),
      nodeCount: run.done.nodes, linkCount: run.done.links, coloredCount: run.done.colored, ids: builtIds(run),
      ...(created.layout ? { layout: created.layout } : {}),
      ...(autoPlace?.placement ? { placement: autoPlace.placement } : {}),
    }
  } catch (err) {
    return {
      action: 'build_map',
      confirmed: false,
      error: `build_map stopped at ${err.step || 'a step'}: ${err.message}. Built so far: ${run.done.nodes} nodes, ${run.done.links} links. Read the map (read_map) before you continue.`,
      ...(run.idOf.get('root') ? { rootId: run.idOf.get('root') } : {}),
    }
  }
}

function createRelay(action, args, ctx) {
  if (OWN_PARAMS[action]) return { params: OWN_PARAMS[action](args), placement: null }
  if (action !== 'create_map') return { params: paramsFor(action, args), placement: null }
  const tree = { label: String(args.label || '').trim(), children: (args.labels || []).map((label) => ({ label })) }
  const autoPlace = resolveMindmapCreatePlacement({ args, tree, state: ctx.getStoreState?.() || {}, ctx })
  const base = paramsFor(action, args)
  return {
    params: autoPlace ? { ...base, x: autoPlace.x, y: autoPlace.y } : base,
    placement: autoPlace?.placement || null,
  }
}

/** Why a mind_map call cannot go to the canvas at all, or null. */
function callProblem(action, args, ctx) {
  if (!MUTATING_ACTIONS.has(action)) {
    return `Unknown mind_map action "${action}". Use one of: ${[...MUTATING_ACTIONS].join(', ')} (read via read_map).`
  }
  const invalid = validate(action, args || {})
  if (invalid) return invalid
  if (typeof ctx?.clientBridge?.applyCanvasBatch !== 'function') return 'Mind-map actions are not available in this context.'
  return null
}

/**
 * Re-proposing an already-pending subtree is the "user thinks they
 * confirmed, Em only re-proposed" trap (UXR A6-210 failure 3). Surface the
 * pending state so the model either confirms or tells the user the truth.
 */
function alreadyPendingAnswer(action, args, ctx) {
  if (action !== 'propose_delete') return null
  const target = ctx.getStoreState?.()?.shapes?.[args.nodeId]
  if (!isMindNode(target) || !mmOf(target).pendingDelete) return null
  return {
    action,
    alreadyPending: true,
    note: 'This subtree is ALREADY marked pending deletion — proposing again changes nothing. If the user has confirmed the deletion, call confirm_delete with this nodeId. Otherwise tell them it still awaits their confirmation.',
  }
}

const shapesOf = (ctx) => ctx.getStoreState?.()?.shapes

/** The answer when the canvas did not confirm the change, or null when it did. */
function unconfirmedAnswer(action, result, shapes) {
  if (result?.error && result.locked?.length) return lockedAnswer(action, result.locked, shapes)
  if (result?.error) {
    // Stale target ids (common after a rename/restructure turn) get a
    // recovery hint instead of a dead end.
    const staleTarget = /not a mind-node/i.test(result.error)
    return {
      error: staleTarget
        ? `${result.error} — the id may be stale after a restructure. Call read_map and retarget before retrying.`
        : result.error,
      action,
    }
  }
  if (result?._synthetic) {
    return {
      action,
      confirmed: false,
      note: 'The canvas did not confirm this mind-map change in time. Do not claim it is done — ask the user to check the board or retry.',
    }
  }
  if (result?.success === false) return { error: `The canvas rejected ${action}.`, action }
  return null
}

export async function handler(args, ctx) {
  const action = args?.action
  const problem = callProblem(action, args, ctx)
  if (problem) return { error: problem }

  if (action === 'build_map') return buildMap(args, ctx)
  if (action === 'move_map') return executeMoveMap(args, ctx)

  const pending = alreadyPendingAnswer(action, args, ctx)
  if (pending) return pending

  const { params: relayParams, placement } = createRelay(action, args, ctx)
  const result = await commitMindmapStep(ctx, action, relayParams)
  const unconfirmed = unconfirmedAnswer(action, result, shapesOf(ctx))
  if (unconfirmed) return unconfirmed

  const { action: _a, success: _s, ...rest } = result || {}
  const left = lockedFields(rest.locked, shapesOf(ctx))
  return { action, confirmed: true, ...rest, ...(placement ? { placement } : {}), ...left }
}
