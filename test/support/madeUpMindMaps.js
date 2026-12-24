/**
 * Made-up boards with mind maps on them, and made-up mind map calls for Em.
 *
 * Every board comes from a seed, so each run makes up the same ones. The maps
 * are small and untidy on purpose: all four layouts, hand-arranged maps, pinned,
 * locked and collapsed nodes, suggestions, a node with no parent, nodes in a
 * frame or a group, and arrows between nodes. The calls name nodes that are on
 * the board, and now and then one that is not.
 */

/** A small seeded random source. */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The choices one seed makes: a whole number in a range, a yes or no, one of a list. */
export function choicesFor(seed) {
  const next = mulberry32(seed)
  const int = (low, high) => low + Math.floor(next() * (high - low + 1))
  return { int, chance: (share) => next() < share, pick: (list) => list[int(0, list.length - 1)] }
}

const LABELS = ['Plan', 'Is it valid?', 'A much longer label that has to wrap over more than one line of the node', 'Budget', 'Go?', '', 'Ship it']
const MAP_IDS = ['map0', 'map1']

/** What a map's first node says about the whole map. */
function mapSettings(t) {
  const flow = t.chance(0.45)
  return {
    layoutMode: flow ? 'flow' : t.pick(['tree', undefined, 'radial']),
    direction: flow ? 'right' : t.pick(['right', 'down', 'up', undefined]),
    layoutLocked: t.chance(0.15),
    linkSidesMarked: t.chance(0.5),
    gap: t.pick([undefined, undefined, 48, 200]),
  }
}

/** One node of map `m`: its place in the tree and its own marks. */
function madeUpNode(t, m, i, earlier, inFrame) {
  const tree = {
    mapId: MAP_IDS[m],
    parentId: i && !t.chance(0.04) ? t.pick(earlier) : null,
    order: t.pick([i * 1000, 1000, i + 1]),
    pinned: t.chance(0.05),
    author: t.pick(['human', 'muse']),
    ghost: t.chance(0.08),
    collapsed: t.chance(0.08),
    ...(i ? {} : mapSettings(t)),
  }
  return {
    id: `m${m}n${i}`,
    type: 'mindnode',
    x: t.int(-500, 2000),
    y: t.int(-500, 2000),
    w: 168,
    h: 44,
    locked: t.chance(0.08),
    parentId: inFrame && t.chance(0.2) ? 'frame' : null,
    props: { content: t.pick(LABELS) },
    meta: { mindmap: tree },
  }
}

/** An arrow between two nodes of one map, as a link or a stray line. */
function madeUpArrow(t, id, nodeIds) {
  const from = { shapeId: t.pick(nodeIds), ...(t.chance(0.2) ? { anchor: { side: 's', t: 0.5 } } : {}) }
  return {
    id,
    type: 'arrow',
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    locked: t.chance(0.1),
    props: { startX: 0, startY: 0, endX: 1, endY: 1, startBinding: from, endBinding: { shapeId: t.pick(nodeIds) } },
  }
}

/** The shapes of one made-up board, by id. */
export function madeUpMindMapShapes(t) {
  const shapes = {}
  let z = 1
  const put = (shape) => {
    shapes[shape.id] = { pageId: 'page-1', parentId: null, rotation: 0, locked: false, zIndex: z++, meta: {}, ...shape }
  }
  if (t.chance(0.4)) put({ id: 'frame', type: 'frame', x: -50, y: -50, w: 700, h: 500, props: { label: 'F' } })
  const maps = t.int(1, 2)
  for (let m = 0; m < maps; m += 1) {
    const nodeIds = []
    const count = t.int(1, 14)
    for (let i = 0; i < count; i += 1) {
      const node = madeUpNode(t, m, i, nodeIds, Boolean(shapes.frame))
      put(node)
      nodeIds.push(node.id)
    }
    const arrows = t.int(0, 3)
    for (let l = 0; l < arrows; l += 1) put(madeUpArrow(t, `m${m}l${l}`, nodeIds))
  }
  if (t.chance(0.3)) put({ id: 'note', type: 'note', x: 5, y: 5, w: 200, h: 200, props: { content: 'x' } })
  if (shapes.note && t.chance(0.6)) {
    put({ id: 'group', type: 'group', x: 0, y: 0, w: 1, h: 1, props: {} })
    shapes.note.parentId = 'group'
    shapes.m0n0.parentId = 'group'
  }
  return shapes
}

const ACTIONS = [
  'create_map',
  'create_nodes',
  'expand_node',
  'moves',
  'group',
  'rename_node',
  'annotate',
  'summarize_subtree',
  'propose_delete',
  'confirm_delete',
  'set_direction',
  'set_direction',
  'link',
  'move_map',
  'set_spacing',
]

/**
 * One made-up call of Em's mind map tool on these shapes: `[action, params]`,
 * as `executeEmMindmapAction` takes them.
 */
export function madeUpMindMapCall(t, shapes) {
  const nodeIds = Object.keys(shapes).filter((id) => shapes[id].type === 'mindnode')
  const node = () => (t.chance(0.05) ? 'not-on-the-board' : t.pick(nodeIds))
  const map = () => t.pick(['map0', 'map0', 'map1'])
  const labels = () => Array.from({ length: t.int(1, 7) }, () => t.pick(LABELS))
  const direction = () => t.pick(['right', 'down', 'up', 'flow', 'flow'])
  const some = (make) => Array.from({ length: t.int(1, 3) }, make)
  const calls = {
    create_map: () => ['create_map', { label: t.pick(['Root', 'Ok?']), labels: labels(), x: t.int(0, 900), y: 3, direction: direction() }],
    create_nodes: () => ['create_nodes', { parentId: node(), labels: labels(), ghost: t.chance(0.3) }],
    expand_node: () => ['expand_node', { nodeId: node(), labels: labels() }],
    moves: () => [
      'restructure',
      { moves: some(() => ({ nodeId: node(), newParentId: node(), ...(t.chance(0.4) ? { index: t.int(0, 3) } : {}) })) },
    ],
    group: () => ['restructure', { group: { nodeIds: [node(), node()], parentId: node(), label: 'G' } }],
    rename_node: () => ['rename_node', { nodeId: node(), label: t.pick(LABELS) }],
    annotate: () => ['annotate', { nodeId: node(), note: 'n' }],
    summarize_subtree: () => ['summarize_subtree', { nodeId: node(), gist: 'g', collapse: t.chance(0.6) }],
    propose_delete: () => ['propose_delete', { nodeId: node() }],
    confirm_delete: () => ['confirm_delete', { nodeId: node() }],
    set_direction: () => ['set_direction', { mapId: map(), direction: direction() }],
    link: () => ['link', { links: some(() => ({ fromId: node(), toId: node(), ...(t.chance(0.5) ? { label: 'yes' } : {}) })) }],
    move_map: () => ['move_map', { mapId: map(), ...(t.chance(0.5) ? { dx: 40, dy: 7 } : { x: 10, y: 20 }) }],
    set_spacing: () => ['set_spacing', { mapId: map(), gap: t.pick([null, 48, 9999, 130]) }],
  }
  return calls[t.pick(ACTIONS)]()
}

/** Calls that a mind map action refuses, for the actions that madeUpMindMapCall seldom or never gets wrong. */
const REFUSED_CALLS = [
  ['create_map', { label: ' ', x: 0, y: 0 }],
  ['set_direction', { mapId: 'map0', direction: 'sideways' }],
  ['set_spacing', { mapId: 'no-such-map', gap: 48 }],
  ['set_spacing', { mapId: 'map0', gap: 'wide' }],
  ['move_map', { mapId: 'no-such-map', dx: 1, dy: 1 }],
  ['move_map', { mapId: 'map0', dx: 'far' }],
  ['link', { links: [] }],
  ['create_nodes', { parentId: 'not-on-the-board', labels: ['One'] }],
  ['expand_node', { nodeId: 'not-on-the-board', labels: ['One'] }],
]

/**
 * One made-up call for a step of the board engine: madeUpMindMapCall, with more
 * calls that are refused (a locked branch to delete too), and more that name an
 * item by its id: a map by one of its nodes, and a link between two nodes of one map. With no node left on the
 * board, it starts a new map.
 */
export function madeUpMindMapStepCall(t, shapes) {
  if (t.chance(0.12)) return t.pick(REFUSED_CALLS)
  const nodes = Object.values(shapes).filter((shape) => shape.type === 'mindnode')
  if (!nodes.length) return ['create_map', { label: 'Again', labels: ['One', 'Two'], x: 10, y: 20 }]
  if (t.chance(0.85)) return madeUpMindMapCall(t, shapes)
  const node = t.pick(nodes)
  const locked = nodes.find((other) => other.locked) || node
  const sameMap = nodes.filter((other) => other.meta.mindmap.mapId === node.meta.mindmap.mapId)
  return t.pick([
    ['set_direction', { nodeId: node.id, direction: t.pick(['flow', 'down']) }],
    ['set_spacing', { nodeId: node.id, gap: 150 }],
    ['move_map', { nodeId: node.id, x: 300, dy: 20 }],
    ['link', { links: [{ fromId: node.id, toId: t.pick(sameMap).id, label: 'next' }] }],
    ['confirm_delete', { nodeId: locked.id }],
  ])
}
