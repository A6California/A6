import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { __resetActionRegistryForTests } from '../../../src/runtime/action-registry.js'
import { useCanvasStore } from '../../../src/canvas-engine/core/store.js'
import { mindMapOnBoard } from '../../../test/support/mindMapOnBoard.js'
import { schema, readSchema, handler, readHandler } from './mindMap.js'

/**
 * M3 registry port to V2: read_map is served server-side from the
 * request-scoped store; each mind_map action goes to the board as one step and
 * unconfirmed results are reported honestly. The calls that change a map run
 * here on the real bridge and a real board.
 */

const mindnode = (id, label, mindmap) => ({
  id,
  type: 'mindnode',
  x: 0,
  y: 0,
  w: 168,
  h: 44,
  props: { content: label },
  meta: { mindmap },
})

const demoState = () => ({
  shapes: {
    root: mindnode('root', 'Pathways Demo', { mapId: 'map-1', parentId: null, order: 0, author: 'human' }),
    a: mindnode('a', 'Simplify Workflow', { mapId: 'map-1', parentId: 'root', order: 1000, author: 'human' }),
    a1: mindnode('a1', 'Cut to 3 actions', { mapId: 'map-1', parentId: 'a', order: 1000, author: 'muse', ghost: true }),
    b: mindnode('b', 'Narrative Arc', { mapId: 'map-1', parentId: 'root', order: 2000, author: 'human', collapsed: true }),
    note: { id: 'note', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'unrelated' } },
  },
})

/** For read_map, which reads Em's copy of the board and sends nothing. */
const ctxFor = (state) => ({ ctx: { getStoreState: () => state } })

/** The tool on a real board that holds these shapes. */
const onBoard = (state = demoState(), options) => mindMapOnBoard(state.shapes, options)
const boardShapes = () => useCanvasStore.getState().shapes
const labelsOf = (ids) => ids.map((id) => boardShapes()[id].props.content)

/** What `call` answers when the window never does: the wait is played through on a fake clock. */
async function afterTheWait(call) {
  vi.useFakeTimers()
  try {
    const answer = call()
    await vi.advanceTimersByTimeAsync(2500)
    return await answer
  } finally {
    vi.useRealTimers()
  }
}
const deaf = { hears: () => false }

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  __resetActionRegistryForTests()
})

describe('read_map (server-side)', () => {
  it('lists available maps when called without a target', async () => {
    const { ctx } = ctxFor(demoState())
    const result = await readHandler({}, ctx)
    expect(result.maps).toEqual([{ mapId: 'map-1', rootLabel: 'Pathways Demo', nodeCount: 4, direction: 'right', layout: 'map' }])
  })

  it('returns an outline with ids, marks, and focus context', async () => {
    const { ctx } = ctxFor(demoState())
    const result = await readHandler({ nodeId: 'a' }, ctx)
    expect(result.mapId).toBe('map-1')
    expect(result.direction).toBe('right')
    expect(result.outline).toContain('- Pathways Demo (root)')
    expect(result.outline).toContain('  - Simplify Workflow (a)')
    expect(result.outline).toContain('    - Cut to 3 actions (a1) [Em suggestion — unaccepted]')
    expect(result.outline).toContain('  - Narrative Arc (b) [collapsed]')
    expect(result.focus).toEqual({
      nodeId: 'a',
      label: 'Simplify Workflow',
      ancestors: ['Pathways Demo'],
      siblings: ['Simplify Workflow', 'Narrative Arc'],
      children: ['Cut to 3 actions'],
    })
  })

  it('scopes the outline to a subtree', async () => {
    const { ctx } = ctxFor(demoState())
    const result = await readHandler({ nodeId: 'a', scope: 'subtree' }, ctx)
    expect(result.outline).toContain('Simplify Workflow')
    expect(result.outline).toContain('Cut to 3 actions')
    expect(result.outline).not.toContain('Narrative Arc')
  })

  it('offers create_map when the board has no maps', async () => {
    const { ctx } = ctxFor({ shapes: { note: demoState().shapes.note } })
    const result = await readHandler({}, ctx)
    expect(result.maps).toEqual([])
    expect(result.note).toContain('create_map')
  })
})

describe('mind_map (mutation relay)', () => {
  it('relays expand_node to the client bridge with clean params', async () => {
    const { ctx, sent } = onBoard()
    const result = await handler({ action: 'expand_node', nodeId: 'a', labels: ['Advisor flow', 'Client view'], ghost: true }, ctx)
    expect(sent).toEqual([[
      'expand_node',
      { nodeId: 'a', labels: ['Advisor flow', 'Client view'], ghost: true },
      2500,
    ]])
    expect(result.confirmed).toBe(true)
    expect(labelsOf(result.ids)).toEqual(['Advisor flow', 'Client view'])
  })

  it('reports an unconfirmed change honestly on client timeout', async () => {
    const { ctx } = onBoard(demoState(), deaf)
    const result = await afterTheWait(() => handler({ action: 'create_map', label: 'Demo plan' }, ctx))
    expect(result.confirmed).toBe(false)
    expect(result.note).toMatch(/do not claim it is done/i)
    expect(result.error).toBeUndefined()
  })

  it('passes client errors through', async () => {
    const state = demoState()
    state.shapes.a.meta.mindmap.pinned = true
    const { ctx } = onBoard(state)
    const result = await handler({ action: 'restructure', moves: [{ nodeId: 'a', newParentId: 'b' }] }, ctx)
    expect(result.error).toContain('pinned nodes')
  })

  it('validates per-action requirements before relaying', async () => {
    const { ctx, sent } = onBoard()
    expect((await handler({ action: 'create_map' }, ctx)).error).toContain('label')
    expect((await handler({ action: 'expand_node', nodeId: 'a' }, ctx)).error).toContain('labels')
    expect((await handler({ action: 'annotate', nodeId: 'a' }, ctx)).error).toContain('note')
    expect((await handler({ action: 'restructure' }, ctx)).error).toContain('moves or group')
    expect((await handler({ action: 'expand_node', nodeId: 'a', labels: Array(8).fill('x') }, ctx)).error).toContain('max 7')
    expect((await handler({ action: 'delete_everything' }, ctx)).error).toContain('Unknown mind_map action')
    expect(sent).toEqual([])
  })

  it('declares both tool schemas', () => {
    expect(schema.function.name).toBe('mind_map')
    expect(readSchema.function.name).toBe('read_map')
    expect(schema.function.parameters.properties.action.enum).toContain('create_map')
    expect(schema.function.parameters.properties.action.enum).toContain('set_direction')
  })

  it('relays create_map direction and set_direction', async () => {
    const { ctx, sent } = onBoard()
    await handler({ action: 'create_map', label: 'Org', direction: 'down' }, ctx)
    expect(sent).toEqual([[
      'create_map',
      expect.objectContaining({ label: 'Org', direction: 'down' }),
      2500,
    ]])

    const again = onBoard()
    const result = await handler({ action: 'set_direction', nodeId: 'a', direction: 'up' }, again.ctx)
    expect(again.sent).toEqual([[
      'set_direction',
      { mapId: undefined, nodeId: 'a', direction: 'up' },
      2500,
    ]])
    expect(result.confirmed).toBe(true)
  })

  it('read_map shows a Flow map\'s layout and its labelled links', async () => {
    const state = demoState()
    state.shapes.root.meta.mindmap.layoutMode = 'flow'
    state.shapes.loop = {
      id: 'loop', type: 'arrow', x: 0, y: 0, w: 1, h: 1,
      props: { startBinding: { shapeId: 'a1' }, endBinding: { shapeId: 'root' }, label: 'R: loop' },
    }
    state.shapes.loose = {
      id: 'loose', type: 'arrow', x: 0, y: 0, w: 1, h: 1,
      props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'note' } },
    }
    const { ctx } = ctxFor(state)
    const result = await readHandler({ mapId: 'map-1' }, ctx)
    expect(result.layout).toBe('flow')
    expect(result.links).toEqual([
      { id: 'loop', fromId: 'a1', toId: 'root', label: 'R: loop', text: 'Cut to 3 actions → Pathways Demo "R: loop"' },
    ])
  })

  it('read_map keeps Flow main-path lines out of links and reports their labels', async () => {
    const state = demoState()
    state.shapes.root.meta.mindmap.layoutMode = 'flow'
    state.shapes.line = {
      id: 'line', type: 'arrow', x: 0, y: 0, w: 1, h: 1,
      meta: { mindEdge: { mapId: 'map-1', childId: 'a' } },
      props: { startBinding: { shapeId: 'root' }, endBinding: { shapeId: 'a' }, label: 'starts' },
    }
    const { ctx } = ctxFor(state)
    const result = await readHandler({ mapId: 'map-1' }, ctx)
    expect(result.links).toBeUndefined()
    expect(result.pathLabels).toEqual([{ childId: 'a', text: 'Pathways Demo → Simplify Workflow "starts"' }])
  })

  it('relays set_direction flow and link, and same-turn reads see them', async () => {
    const { ctx, state, sent } = onBoard()
    expect((await handler({ action: 'set_direction', mapId: 'map-1', direction: 'flow' }, ctx)).confirmed).toBe(true)
    expect(state.shapes.root.meta.mindmap.layoutMode).toBe('flow')

    const result = await handler({ action: 'link', links: [{ fromId: 'b', toId: 'root', label: 'B: back' }] }, ctx)
    expect(sent.at(-1)).toEqual(['link', { links: [{ fromId: 'b', toId: 'root', label: 'B: back' }] }, 2500])
    expect(result.confirmed).toBe(true)
    const read = await readHandler({ mapId: 'map-1' }, ctx)
    expect(read.layout).toBe('flow')
    expect(read.links.map(l => l.text)).toEqual(['Narrative Arc → Pathways Demo "B: back"'])
  })

  it('rejects link without ids', async () => {
    const { ctx, sent } = onBoard()
    expect((await handler({ action: 'link' }, ctx)).error).toMatch(/links/)
    expect((await handler({ action: 'link', links: [{ fromId: 'a' }] }, ctx)).error).toMatch(/toId/)
    expect(sent).toEqual([])
  })

  it('tells the model how Flow differs from Map and not to draw loose arrows', () => {
    const d = schema.function.description
    expect(d).toMatch(/Flow is for processes and systems/)
    expect(d).toMatch(/NEVER draw arrows between mind-map nodes/)
  })

  it('rejects set_direction without a target or a valid direction', async () => {
    const { ctx, sent } = onBoard()
    expect((await handler({ action: 'set_direction', direction: 'down' }, ctx)).error).toMatch(/mapId or nodeId/)
    expect((await handler({ action: 'set_direction', nodeId: 'a', direction: 'sideways' }, ctx)).error).toMatch(/direction/)
    expect(sent).toEqual([])
  })

  it('redirects propose_delete on an already-pending subtree toward confirm_delete (UXR A6-210)', async () => {
    const state = demoState()
    state.shapes.b.meta.mindmap.pendingDelete = true
    const { ctx, sent } = onBoard(state)
    const result = await handler({ action: 'propose_delete', nodeId: 'b' }, ctx)
    expect(result.alreadyPending).toBe(true)
    expect(result.note).toContain('confirm_delete')
    expect(sent).toEqual([])
  })

  it('relays propose_delete normally when the subtree is not pending', async () => {
    const { ctx, sent } = onBoard()
    const result = await handler({ action: 'propose_delete', nodeId: 'b' }, ctx)
    expect(sent).toEqual([['propose_delete', { nodeId: 'b' }, 2500]])
    expect(result.confirmed).toBe(true)
  })
})

describe('read_map — stale-target self-healing', () => {
  it('re-orients with the maps listing when nodeId is stale (post-restructure)', async () => {
    const { ctx } = ctxFor(demoState())
    const result = await readHandler({ nodeId: 'mindnode-gone' }, ctx)
    expect(result.error).toBeUndefined()
    expect(result.maps).toHaveLength(1)
    expect(result.note).toMatch(/re-read/i)
  })

  it('re-orients with the maps listing when mapId no longer exists', async () => {
    const { ctx } = ctxFor(demoState())
    const result = await readHandler({ mapId: 'map-rebuilt-away' }, ctx)
    expect(result.error).toBeUndefined()
    expect(result.maps).toHaveLength(1)
    expect(result.note).toContain('map-rebuilt-away')
  })
})

describe('mind_map — stale-target recovery hint', () => {
  it('appends a read_map retarget hint to "not a mind-node" client errors', async () => {
    const { ctx } = onBoard()
    const result = await handler({ action: 'create_nodes', parentId: 'mindnode-gone', labels: ['x'] }, ctx)
    expect(result.error).toContain('read_map')
  })
})

describe('mind_map — same-turn reads see the change (live-beta round 3 regression)', () => {
  it('read_map sees children created earlier in the same turn', async () => {
    const { ctx, state } = onBoard()
    const { ids: [todo1] } = await handler({ action: 'create_nodes', parentId: 'b', labels: ['TODO: Build 90-day plan', 'TODO: Schedule ask'] }, ctx)

    // Em verifying its own work mid-turn must see the new nodes.
    const read = await readHandler({ nodeId: 'b' }, ctx)
    expect(read.outline).toContain(`TODO: Build 90-day plan (${todo1})`)
    expect(read.focus.children).toEqual(['TODO: Build 90-day plan', 'TODO: Schedule ask'])
    // Parent was auto-expanded, children carry em provenance.
    expect(state.shapes[todo1].meta.mindmap.parentId).toBe('b')
    expect(state.shapes[todo1].meta.mindmap.author).toBe('muse')
  })

  it('shows create_map, restructure moves, and confirm_delete', async () => {
    const { ctx, state } = onBoard()

    await handler({ action: 'create_map', label: 'New Topic', labels: ['One'] }, ctx)
    expect((await readHandler({}, { getStoreState: () => state })).maps).toHaveLength(2)

    await handler({ action: 'restructure', moves: [{ nodeId: 'a1', newParentId: 'b' }] }, ctx)
    expect(state.shapes.a1.meta.mindmap.parentId).toBe('b')

    await handler({ action: 'confirm_delete', nodeId: 'b' }, ctx)
    expect(state.shapes.b).toBeUndefined()
    expect(state.shapes.a1).toBeUndefined()
  })

  it('relays rename_node and same-turn reads see the new label (UXR A6-210 F4)', async () => {
    const { ctx, sent } = onBoard()
    const result = await handler({ action: 'rename_node', nodeId: 'b', label: 'Story Arc' }, ctx)
    expect(sent).toEqual([['rename_node', { nodeId: 'b', label: 'Story Arc' }, 2500]])
    expect(result.confirmed).toBe(true)
    const read = await readHandler({ mapId: 'map-1' }, ctx)
    expect(read.outline).toContain('Story Arc (b)')
    expect(read.outline).not.toContain('Narrative Arc')
  })

  it('validates rename_node requirements', async () => {
    const { ctx, sent } = onBoard()
    expect((await handler({ action: 'rename_node', nodeId: 'b' }, ctx)).error).toContain('label')
    expect((await handler({ action: 'rename_node', label: 'x' }, ctx)).error).toContain('nodeId')
    expect(sent).toEqual([])
  })

  it('does not show unconfirmed (timed-out) mutations', async () => {
    const { ctx, state } = onBoard(demoState(), deaf)
    await afterTheWait(() => handler({ action: 'create_nodes', parentId: 'b', labels: ['x'] }, ctx))
    expect(Object.keys(state.shapes)).toHaveLength(5) // unchanged
  })
})

describe('mind_map build_map', () => {
  /** Every step the tool sent, a colour as `style:<fill>`. */
  const callsIn = (steps) => steps.map(({ actionType, params: { action, ...params } }) => (
    actionType === 'mindmap' ? { action, params } : { action: `style:${params.params.fill}`, ids: params.targets }))
  /** An empty board; `calls()` is every step the tool ran on it. */
  const emptyBoard = (options) => {
    const { ctx, steps } = onBoard({ shapes: {} }, options)
    return { ctx, calls: () => callsIn(steps) }
  }

  const onboarding = {
    action: 'build_map',
    label: 'Download the app',
    direction: 'flow',
    fill: '#B3EFBD',
    children: [{
      label: 'Create an account',
      children: [{
        label: 'Choose diet preference', fill: '#FFE299',
        children: [
          { label: 'Diet chosen: pick plan size', key: 'plan', children: [{ label: 'Enter delivery address', fill: '#FFE299' }] },
          { label: 'Not sure: 3-question quiz', key: 'quiz' },
        ],
      }],
    }],
    links: [{ from: 'quiz', to: 'plan', label: 'after quiz' }],
  }

  it('builds a whole flow in one tool call: nodes, merge link and colors', async () => {
    const { ctx, calls: sentCalls } = emptyBoard()
    const result = await handler(onboarding, ctx)
    const calls = sentCalls()
    expect(result.confirmed).toBe(true)
    const root = Object.values(boardShapes()).find((s) => s.type === 'mindnode' && !s.meta.mindmap.parentId)
    expect(result).toMatchObject({ mapId: root.meta.mindmap.mapId, rootId: root.id, nodeCount: 6, linkCount: 1, coloredCount: 3 })
    expect(calls.map((c) => c.action)).toEqual(['create_map', 'create_nodes', 'create_nodes', 'create_nodes', 'link', 'style:#B3EFBD', 'style:#FFE299'])
    expect(calls[0].params).toMatchObject({ label: 'Download the app', direction: 'flow', labels: ['Create an account'] })
    // The diet decision gets both outcomes, in order, under the right parent.
    const diet = result.ids['Choose diet preference']
    expect(calls.find((c) => c.params?.parentId === diet).params.labels).toEqual(['Diet chosen: pick plan size', 'Not sure: 3-question quiz'])
    expect(calls.find((c) => c.action === 'link').params.links).toEqual([{ fromId: result.ids.quiz, toId: result.ids.plan, label: 'after quiz' }])
  })

  it('refuses a link by a label that names two nodes, before building anything', async () => {
    const { ctx, calls } = emptyBoard()
    const result = await handler({
      action: 'build_map', label: 'Root',
      children: [{ label: 'Same', children: [{ label: 'Leaf' }] }, { label: 'Same' }],
      links: [{ from: 'Leaf', to: 'Same' }],
    }, ctx)
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/names more than one node/)
    expect(result.error).toMatch(/Nothing was built/)
    expect(calls()).toHaveLength(0)
  })

  it('links with the schema\'s own names, fromId and toId, by key or label', async () => {
    const { ctx, calls } = emptyBoard()
    const { links: _l, ...rest } = onboarding
    const result = await handler({ ...rest, links: [{ fromId: 'Not sure: 3-question quiz', toId: 'plan' }] }, ctx)
    expect(result.confirmed).toBe(true)
    expect(calls().find((c) => c.action === 'link').params.links).toEqual([{ fromId: result.ids.quiz, toId: result.ids.plan }])
  })

  it('refuses a link to a name that is not in the outline, before building anything', async () => {
    const { ctx, calls } = emptyBoard()
    const result = await handler({ action: 'build_map', label: 'R', children: [{ label: 'A' }], links: [{ from: 'A', to: 'Nowhere' }] }, ctx)
    expect(result.error).toMatch(/no node named "Nowhere"/)
    expect(calls()).toHaveLength(0)
  })

  it('refuses a key used twice', async () => {
    const { ctx, calls } = emptyBoard()
    const result = await handler({ action: 'build_map', label: 'R', children: [{ label: 'A', key: 'k' }, { label: 'B', key: 'k' }] }, ctx)
    expect(result.error).toMatch(/key "k" is used twice/)
    expect(calls()).toHaveLength(0)
  })

  it('makes every node a suggestion with ghost, the first level included', async () => {
    const { ctx, calls: sentCalls } = emptyBoard()
    await handler({ action: 'build_map', label: 'R', ghost: true, children: [{ label: 'A', children: [{ label: 'B' }] }] }, ctx)
    const calls = sentCalls()
    expect(calls[0]).toMatchObject({ action: 'create_map', params: { labels: [] } })
    const adds = calls.filter((c) => c.action === 'create_nodes')
    expect(adds.map((c) => c.params.labels)).toEqual([['A'], ['B']])
    expect(adds.every((c) => c.params.ghost === true)).toBe(true)
  })

  it('splits more than seven children into several create_nodes calls', async () => {
    const { ctx, calls } = emptyBoard()
    const labels = Array.from({ length: 9 }, (_, i) => ({ label: `Step ${i + 1}` }))
    const result = await handler({ action: 'build_map', label: 'Root', children: [{ label: 'Hub', children: labels }] }, ctx)
    expect(result.nodeCount).toBe(11)
    expect(calls().filter((c) => c.action === 'create_nodes').map((c) => c.params.labels.length)).toEqual([7, 2])
  })

  it('stops honestly when the canvas does not confirm a step', async () => {
    const { ctx } = emptyBoard({ hears: (action) => action === 'create_map' })
    const result = await afterTheWait(() => handler({ action: 'build_map', label: 'R', children: [{ label: 'A', children: [{ label: 'B' }] }] }, ctx))
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/stopped at create_nodes/)
  })

  it('needs a label and children', async () => {
    const { ctx } = emptyBoard()
    expect((await handler({ action: 'build_map', label: 'R' }, ctx)).error).toMatch(/requires children/)
    expect((await handler({ action: 'build_map', children: [{ label: 'A' }] }, ctx)).error).toMatch(/requires label/)
  })

  it('lands a new map below the document when an image blocks the right side', async () => {
    const { ctx, state, steps } = onBoard({
      shapes: {
        'doc-1': { id: 'doc-1', type: 'document', x: 103, y: 248, w: 705, h: 876, props: { title: 'Prompt' } },
        'img-1': { id: 'img-1', type: 'image', x: 843, y: 248, w: 600, h: 448, props: {} },
      },
    }, { viewport: { x: 0, y: 150, w: 1500, h: 950 } })
    state.selectedIds = ['doc-1']
    const result = await handler({
      action: 'build_map',
      label: 'A6 Em System Prompt',
      children: [
        { label: 'Three Modes', children: [{ label: 'Studio Manager' }, { label: 'Creative Partner' }, { label: 'Coach' }] },
        { label: 'Voice', children: [{ label: 'Warm and direct' }, { label: 'Match energy' }] },
        { label: 'Safety', children: [{ label: 'Single undo step' }, { label: 'Ask before delete' }] },
      ],
    }, ctx)
    const calls = callsIn(steps)

    expect(result.confirmed).toBe(true)
    expect(result.placement.side).toBe('below')
    expect(result.placement.overlaps).toBe(false)
    expect(result.placement.bounds.y).toBeGreaterThanOrEqual(248 + 876 + 64)
    expect(calls[0].params.x).toBe(103)
    expect(calls[0].params.y).toBeGreaterThan(result.placement.bounds.y + 100)
  })
})

describe('mind_map move_map', () => {
  it('moves the whole map below an anchor without overlapping obstacles, in the turn\'s store too', async () => {
    const { ctx, state, sent } = onBoard({
      shapes: {
        doc: { id: 'doc', type: 'document', x: 100, y: 200, w: 700, h: 800, props: {} },
        root: { ...mindnode('root', 'Root', { mapId: 'map-1', parentId: null, order: 0 }), x: 850, y: 400 },
        c1: { ...mindnode('c1', 'Branch 1', { mapId: 'map-1', parentId: 'root', order: 1000 }), x: 1110, y: 360 },
        c2: { ...mindnode('c2', 'Branch 2', { mapId: 'map-1', parentId: 'root', order: 2000 }), x: 1110, y: 440 },
      },
    })

    const res = await handler({ action: 'move_map', mapId: 'map-1', side: 'below', anchorId: 'doc' }, ctx)
    expect(res.confirmed).toBe(true)
    expect(res.placement.side).toBe('below')
    expect(sent[0]).toEqual(['move_map', { mapId: 'map-1', x: 100, y: 1064 }, 2500])
    expect(state.shapes.root.x).toBe(100)
    expect(state.shapes.c1.x).toBe(360)
    expect(state.shapes.c2.x).toBe(360)
    expect(state.shapes.c1.y).toBe(1064)
  })
})

describe('mind_map set_spacing', () => {
  it('relays the gap, has it on the root, and read_map reports it', async () => {
    const { ctx, state, sent } = onBoard()
    const result = await handler({ action: 'set_spacing', nodeId: 'a', gap: 120 }, ctx)
    expect(sent).toEqual([['set_spacing', { mapId: undefined, nodeId: 'a', gap: 120 }, 2500]])
    expect(result).toMatchObject({ action: 'set_spacing', confirmed: true, gapBefore: 96, gap: 120, moved: 3 })
    expect(state.shapes.root.meta.mindmap.gap).toBe(120)
    const read = await readHandler({ mapId: 'map-1' }, ctx)
    expect(read.gap).toBe(120)
  })

  it('a map with no gap of its own reads as the default', async () => {
    const { ctx } = ctxFor(demoState())
    expect((await readHandler({ mapId: 'map-1' }, ctx)).gap).toBe(96)
  })

  it('names a missing map or gap before anything is sent', async () => {
    const { ctx, sent } = onBoard()
    expect((await handler({ action: 'set_spacing', gap: 120 }, ctx)).error).toMatch(/mapId or nodeId/)
    expect((await handler({ action: 'set_spacing', mapId: 'map-1' }, ctx)).error).toMatch(/gap/)
    expect((await handler({ action: 'set_spacing', mapId: 'map-1', gap: 'wide' }, ctx)).error).toMatch(/gap/)
    expect(sent).toEqual([])
  })

  it('does not claim a spacing the canvas did not confirm', async () => {
    const { ctx } = onBoard(demoState(), deaf)
    const result = await afterTheWait(() => handler({ action: 'set_spacing', mapId: 'map-1', gap: 120 }, ctx))
    expect(result.confirmed).toBe(false)
  })
})

describe('locked nodes in Em\'s copy of the board', () => {
  const lockedState = (...ids) => {
    const state = demoState()
    for (const id of ids) state.shapes[id].locked = true
    return state
  }
  const parentOf = (state, id) => state.shapes[id].meta.mindmap.parentId

  it('move_map shifts the others only', async () => {
    const { ctx, state } = onBoard(lockedState('a'))
    const result = await handler({ action: 'move_map', mapId: 'map-1', dx: 10, dy: 0 }, ctx)
    expect(result.note).toBe('Left alone because locked: a mindnode "Simplify Workflow". Nothing to fix or send again; the person can unlock it.')
    expect([state.shapes.a.x, state.shapes.b.x]).toEqual([0, 10])
  })

  it('restructure keeps a locked node under its parent, in moves and in a group', async () => {
    const { ctx, state } = onBoard(lockedState('a1'))
    await handler({ action: 'restructure', moves: [{ nodeId: 'a1', newParentId: 'b' }, { nodeId: 'b', newParentId: 'a1' }] }, ctx)
    expect([parentOf(state, 'a1'), parentOf(state, 'b')]).toEqual(['a', 'root'])
    const { groupId } = await handler({ action: 'restructure', group: { nodeIds: ['a1', 'b'], parentId: 'root', label: 'G' } }, ctx)
    expect(labelsOf([groupId])).toEqual(['G'])
    expect([parentOf(state, 'a1'), parentOf(state, 'b')]).toEqual(['a', groupId])
  })

  it('a locked node that outlives its branch is a starting point', async () => {
    const { ctx, state } = onBoard(lockedState('a1'))
    const result = await handler({ action: 'confirm_delete', nodeId: 'a' }, ctx)
    expect(result.locked).toEqual(['a1 mindnode "Cut to 3 actions"'])
    expect(parentOf(state, 'a1')).toBe(null)
  })

  it.each(['move_map', 'confirm_delete'])('%s is not done when the locks left nothing to do', async (action) => {
    // The locked node is the whole map, so a move has nothing left to move either.
    const { a } = lockedState('a').shapes
    a.meta.mindmap.parentId = null
    const { ctx } = onBoard({ shapes: { a } })
    expect(await handler({ action, nodeId: 'a', dx: 1 }, ctx)).toEqual({
      action, confirmed: false, locked: ['a mindnode "Simplify Workflow"'],
      error: 'Nothing was changed. Left alone because locked: a mindnode "Simplify Workflow". Nothing to fix or send again; the person can unlock it.',
    })
  })
})
