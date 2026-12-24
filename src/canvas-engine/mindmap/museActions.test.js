import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { createMap, createNode, mm, labelOf, getChildren, pin, AUTHOR_EM, AUTHOR_HUMAN } from './graph.js'
import { executeEmMindmapAction } from './museActions.js'
import { getLayoutMode, isDecisionNode } from './graph.js'
import { estimateTextWidth, decisionTextWidth } from './measure.js'
import { getMapLinks } from './links.js'

const shapes = () => useCanvasStore.getState().shapes
const readMap = (params) => executeEmMindmapAction('read_map', params)

beforeEach(() => {
  useCanvasStore.getState().reset()
  history.clear()
})

describe('read_map', () => {
  it('returns D2, a key→id table, and focus context for a node', () => {
    const { mapId, rootId } = createMap({ label: 'Central' })
    const a = createNode({ mapId, parentId: rootId, label: 'Strategy' })
    createNode({ mapId, parentId: a, label: 'Positioning' })
    const b = createNode({ mapId, parentId: rootId, label: 'Risks' })

    const res = readMap({ nodeId: a })
    expect(res.mapId).toBe(mapId)
    expect(res.d2).toContain('"Strategy"')
    expect(res.nodes.find(n => n.id === a)).toBeTruthy()
    // focus gives ancestors + siblings so Em reads context before acting
    expect(res.focus.ancestors).toEqual(['Central'])
    expect(res.focus.siblings).toEqual(['Strategy', 'Risks'])
    expect(res.focus.children).toEqual(['Positioning'])
    expect(b).toBeTruthy()
  })

  it('scopes to a subtree when asked', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    createNode({ mapId, parentId: rootId, label: 'B' })
    const res = readMap({ nodeId: a, scope: 'subtree' })
    expect(res.d2).toContain('"A1"')
    expect(res.d2).not.toContain('"B"')
  })
})

describe('expand_node', () => {
  it('creates Em-authored children and caps at 7', () => {
    const { rootId } = createMap({ label: 'R' })
    const labels = Array.from({ length: 10 }, (_, i) => `idea ${i}`)
    const res = executeEmMindmapAction('expand_node', { nodeId: rootId, labels })
    expect(res.ids).toHaveLength(7) // capped
    const kids = getChildren(shapes(), rootId)
    expect(kids.every(n => mm(n).author === AUTHOR_EM)).toBe(true)
  })

  it('marks unsolicited suggestions as ghosts', () => {
    const { rootId } = createMap({ label: 'R' })
    const res = executeEmMindmapAction('expand_node', { nodeId: rootId, labels: ['maybe?'], ghost: true })
    expect(mm(shapes()[res.ids[0]]).ghost).toBe(true)
  })

  it('does not reflow existing nodes after the human has pinned one', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    useCanvasStore.getState().updateShape(a, { x: 40, y: 760 })
    pin(a)
    const bBefore = { x: shapes()[b].x, y: shapes()[b].y }
    executeEmMindmapAction('expand_node', { nodeId: rootId, labels: ['C', 'D'] })
    expect(shapes()[a].x).toBe(40)
    expect(shapes()[a].y).toBe(760)
    expect(shapes()[b].x).toBe(bBefore.x)
    expect(shapes()[b].y).toBe(bBefore.y)
  })
})

describe('restructure', () => {
  it('groups nodes under a new theme node', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'apple' })
    const b = createNode({ mapId, parentId: rootId, label: 'banana' })
    const c = createNode({ mapId, parentId: rootId, label: 'car' })
    const res = executeEmMindmapAction('restructure', {
      group: { nodeIds: [a, b], parentId: rootId, label: 'Fruit' },
    })
    expect(labelOf(shapes()[res.groupId])).toBe('Fruit')
    expect(getChildren(shapes(), res.groupId).map(labelOf).sort()).toEqual(['apple', 'banana'])
    // c stays a direct child of root
    expect(getChildren(shapes(), rootId).map(n => n.id)).toContain(c)
  })

  it('applies explicit moves and never moves a pinned node', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    // pin B at a fixed spot; restructure moves A under B — B must not move.
    useCanvasStore.getState().updateShape(b, { x: 1234, y: 567 })
    pin(b)
    executeEmMindmapAction('restructure', { moves: [{ nodeId: a, newParentId: b }] })
    expect(mm(shapes()[a]).parentId).toBe(b)
    expect(shapes()[b].x).toBe(1234)
    expect(shapes()[b].y).toBe(567)
  })

  it('refuses to reparent a pinned node (Bugbot)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const pinned = createNode({ mapId, parentId: rootId, label: 'Pinned' })
    pin(pinned)
    const res = executeEmMindmapAction('restructure', { moves: [{ nodeId: pinned, newParentId: a }] })
    expect(res.error).toContain('pinned nodes cannot be moved')
    expect(mm(shapes()[pinned]).parentId).toBe(rootId)
  })
})

describe('annotate & summarize', () => {
  it('annotate stores a note without changing structure', () => {
    const { rootId } = createMap({ label: 'R' })
    const before = getChildren(shapes(), rootId).length
    executeEmMindmapAction('annotate', { nodeId: rootId, note: 'consider scope creep' })
    expect(mm(shapes()[rootId]).note).toBe('consider scope creep')
    expect(getChildren(shapes(), rootId).length).toBe(before)
  })

  it('summarize_subtree persists a gist and can collapse', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    executeEmMindmapAction('summarize_subtree', { nodeId: a, gist: 'all about A', collapse: true })
    expect(mm(shapes()[a]).summary).toBe('all about A')
    expect(mm(shapes()[a]).collapsed).toBe(true)
  })
})

describe('rename_node', () => {
  it('changes the label through the shared mutation API and is undoable (tenet 3)', () => {
    const { rootId } = createMap({ label: '2026 Planning' })
    const res = executeEmMindmapAction('rename_node', { nodeId: rootId, label: '2027 Planning' })
    expect(res.label).toBe('2027 Planning')
    expect(labelOf(shapes()[rootId])).toBe('2027 Planning')

    history.undo()
    expect(labelOf(shapes()[rootId])).toBe('2026 Planning')
    history.redo()
    expect(labelOf(shapes()[rootId])).toBe('2027 Planning')
  })

  it('rejects empty labels and non-mind-nodes', () => {
    const { rootId } = createMap({ label: 'R' })
    expect(executeEmMindmapAction('rename_node', { nodeId: rootId, label: '  ' }).error).toContain('label')
    expect(executeEmMindmapAction('rename_node', { nodeId: 'missing', label: 'x' }).error).toBeTruthy()
  })
})

describe('deletion is human-confirmed', () => {
  it('propose_delete marks pending but does not delete', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const res = executeEmMindmapAction('propose_delete', { nodeId: a })
    expect(res.requiresConfirmation).toBe(true)
    expect(res.ids.sort()).toEqual([a, a1].sort())
    expect(shapes()[a]).toBeDefined()
    expect(mm(shapes()[a]).pendingDelete).toBe(true)
  })

  it('confirm_delete removes the subtree', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    executeEmMindmapAction('propose_delete', { nodeId: a })
    const res = executeEmMindmapAction('confirm_delete', { nodeId: a })
    expect(res.deleted).toContain(a)
    expect(shapes()[a]).toBeUndefined()
  })
})

describe('dispatch safety', () => {
  it('returns an error object for unknown actions (never throws)', () => {
    expect(executeEmMindmapAction('nope', {})).toEqual({ error: 'unknown mindmap action: nope' })
  })

  it('returns an error object when a target is not a mind-node', () => {
    const res = executeEmMindmapAction('expand_node', { nodeId: 'missing', labels: ['x'] })
    expect(res.error).toBeTruthy()
  })
})

describe('create_map', () => {
  it('defaults to the viewport center so a new map is never created off-screen (round-1 F1)', () => {
    global.window = { innerWidth: 1200, innerHeight: 800 }
    try {
      const res = executeEmMindmapAction('create_map', { label: 'Visible' })
      const root = shapes()[res.rootId]
      // camera defaults to origin at z=1 → viewport center is (600, 400)
      expect(root.x).toBe(600)
      expect(root.y).toBe(400)
    } finally {
      delete global.window
    }
  })

  it('respects explicit x/y when provided', () => {
    global.window = { innerWidth: 1200, innerHeight: 800 }
    try {
      const res = executeEmMindmapAction('create_map', { label: 'Placed', x: 50, y: 60 })
      expect(shapes()[res.rootId].x).toBe(50)
      expect(shapes()[res.rootId].y).toBe(60)
    } finally {
      delete global.window
    }
  })

  it('creates an Em-authored root with first-level children in one action', () => {
    const res = executeEmMindmapAction('create_map', {
      label: 'Pathways Demo',
      labels: ['Simplify Workflow', 'Narrative Arc'],
    })
    expect(res.error).toBeUndefined()
    expect(res.rootId).toBeTruthy()
    const root = shapes()[res.rootId]
    expect(labelOf(root)).toBe('Pathways Demo')
    expect(mm(root).author).toBe(AUTHOR_EM)
    const kids = getChildren(shapes(), res.rootId)
    expect(kids.map(labelOf)).toEqual(['Simplify Workflow', 'Narrative Arc'])
    expect(res.ids).toHaveLength(2)
  })

  it('requires a root label and caps children at 7', () => {
    expect(executeEmMindmapAction('create_map', {}).error).toContain('label')
    const res = executeEmMindmapAction('create_map', {
      label: 'Big topic',
      labels: Array.from({ length: 10 }, (_, i) => `Idea ${i}`),
    })
    expect(getChildren(shapes(), res.rootId)).toHaveLength(7)
  })

  it('honours direction so a tree grows down', () => {
    const res = executeEmMindmapAction('create_map', {
      label: 'Org',
      labels: ['Eng', 'Ops'],
      direction: 'down',
      x: 0,
      y: 0,
    })
    expect(mm(shapes()[res.rootId]).direction).toBe('down')
    const kids = getChildren(shapes(), res.rootId)
    expect(kids[0].y).toBeGreaterThan(shapes()[res.rootId].y)
  })
})

describe('set_direction', () => {
  it('reflows an existing map to roots', () => {
    const res = executeEmMindmapAction('create_map', {
      label: 'Idea',
      labels: ['Cause'],
      x: 100,
      y: 200,
    })
    const flipped = executeEmMindmapAction('set_direction', { mapId: res.mapId, direction: 'up' })
    expect(flipped.direction).toBe('up')
    const child = getChildren(shapes(), res.rootId)[0]
    expect(child.y + child.h).toBeLessThanOrEqual(shapes()[res.rootId].y)
  })

  it('rejects an unknown direction', () => {
    const res = executeEmMindmapAction('create_map', { label: 'X', x: 0, y: 0 })
    const err = executeEmMindmapAction('set_direction', { mapId: res.mapId, direction: 'diagonal' })
    expect(err.error).toMatch(/direction/)
  })
})

describe('flow and links', () => {
  // Births → Population → Deaths, with the two feedback loops of a stock.
  const buildPopulation = (direction) => {
    const res = executeEmMindmapAction('create_map', { label: 'Births', x: 0, y: 0, direction })
    const [population] = executeEmMindmapAction('create_nodes', { parentId: res.rootId, labels: ['Population'] }).ids
    const [deaths] = executeEmMindmapAction('create_nodes', { parentId: population, labels: ['Deaths'] }).ids
    return { mapId: res.mapId, births: res.rootId, population, deaths, res }
  }
  // Links only: in a Flow the main-path lines are arrows too (meta.mindEdge).
  const arrowsOf = () => Object.values(shapes()).filter(s => s.type === 'arrow' && !s.meta?.mindEdge)

  it('create_map with direction flow starts a Flow map', () => {
    const { mapId, res } = buildPopulation('flow')
    expect(res.layout).toBe('flow')
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
  })

  it('set_direction flow switches an existing map to Flow, and a direction switches back', () => {
    const { mapId } = buildPopulation()
    expect(executeEmMindmapAction('set_direction', { mapId, direction: 'flow' })).toMatchObject({ layout: 'flow' })
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
    executeEmMindmapAction('set_direction', { mapId, direction: 'right' })
    expect(getLayoutMode(shapes(), mapId)).toBe('tree')
  })

  it('link draws labelled loop-backs as real map links, one arrowhead each', () => {
    const { mapId, births, population, deaths } = buildPopulation('flow')
    const out = executeEmMindmapAction('link', {
      links: [
        { fromId: population, toId: births, label: 'R: more people, more births' },
        { fromId: deaths, toId: population, label: 'B: more deaths, fewer people' },
      ],
    })
    expect(out.error).toBeUndefined()
    expect(out.links).toHaveLength(2)
    const links = getMapLinks(shapes(), mapId)
    expect(links.map(l => [l.from, l.to])).toEqual(expect.arrayContaining([[population, births], [deaths, population]]))
    for (const a of arrowsOf()) {
      expect(a.props.arrowheadStart).toBe('none')
      expect(a.props.arrowheadEnd).toBe('arrow')
    }
    expect(arrowsOf().map(a => a.props.label).sort()).toEqual(['B: more deaths, fewer people', 'R: more people, more births'])
  })

  it('linking the same pair again relabels instead of doubling the arrow', () => {
    const { population, births } = buildPopulation('flow')
    executeEmMindmapAction('link', { links: [{ fromId: population, toId: births, label: 'R' }] })
    const again = executeEmMindmapAction('link', { links: [{ fromId: population, toId: births, label: 'R: reinforcing' }] })
    expect(again.links[0].existed).toBe(true)
    expect(arrowsOf()).toHaveLength(1)
    expect(arrowsOf()[0].props.label).toBe('R: reinforcing')
  })

  it('refuses a link that only repeats a tree edge', () => {
    const { births, population } = buildPopulation('flow')
    const err = executeEmMindmapAction('link', { links: [{ fromId: births, toId: population }] })
    expect(err.error).toMatch(/child/)
    expect(arrowsOf()).toHaveLength(0)
  })

  it('one undo removes the links', () => {
    const { population, births } = buildPopulation('flow')
    executeEmMindmapAction('link', { links: [{ fromId: population, toId: births, label: 'R' }] })
    history.undo()
    expect(arrowsOf()).toHaveLength(0)
  })
})

describe('move_map', () => {
  it('translates every node in the map together as one undoable step', () => {
    const created = executeEmMindmapAction('create_map', {
      label: 'Central',
      labels: ['Branch A', 'Branch B', 'Branch C'],
      x: 500,
      y: 400,
    })
    const beforeRoot = { x: shapes()[created.rootId].x, y: shapes()[created.rootId].y }
    const beforeChild = { x: shapes()[created.ids[0]].x, y: shapes()[created.ids[0]].y }
    const relX = beforeChild.x - beforeRoot.x
    const relY = beforeChild.y - beforeRoot.y

    const moved = executeEmMindmapAction('move_map', { mapId: created.mapId, x: 100, y: 1200 })
    expect(moved.error).toBeUndefined()
    expect(moved.moved).toBe(4)
    expect(moved.bounds.x).toBe(100)
    expect(moved.bounds.y).toBe(1200)
    expect(shapes()[created.ids[0]].x - shapes()[created.rootId].x).toBe(relX)
    expect(shapes()[created.ids[0]].y - shapes()[created.rootId].y).toBe(relY)

    history.undo()
    expect(shapes()[created.rootId].x).toBe(beforeRoot.x)
    expect(shapes()[created.rootId].y).toBe(beforeRoot.y)
    expect(shapes()[created.ids[0]].x).toBe(beforeChild.x)
    expect(shapes()[created.ids[0]].y).toBe(beforeChild.y)
  })
})

describe('set_spacing', () => {
  /** A signup flow: a chain, a decision with two outcomes, and a retry loop back. */
  function buildSignup() {
    const made = executeEmMindmapAction('create_map', { label: 'Open app', labels: ['Enter email'], x: 0, y: 0, direction: 'flow' })
    const [enter] = made.ids
    const [valid] = executeEmMindmapAction('create_nodes', { parentId: enter, labels: ['Valid input?'] }).ids
    const [send, error] = executeEmMindmapAction('create_nodes', { parentId: valid, labels: ['Yes: send code', 'No: show error'] }).ids
    const [done] = executeEmMindmapAction('create_nodes', { parentId: send, labels: ['Account active'] }).ids
    executeEmMindmapAction('link', { links: [{ fromId: error, toId: enter, label: 'retry' }] })
    return { mapId: made.mapId, rootId: made.rootId, enter, valid, send, error, done }
  }
  const nodeIds = () => Object.values(shapes()).filter(s => s.type === 'mindnode').map(s => s.id).sort()
  const links = () => Object.values(shapes()).filter(s => s.type === 'arrow' && !s.meta?.mindEdge)
    .map(a => ({ id: a.id, from: a.props.startBinding?.shapeId, to: a.props.endBinding?.shapeId, label: a.props.label, start: a.props.arrowheadStart, end: a.props.arrowheadEnd }))
  const gapAfter = (a, b) => shapes()[b].x - (shapes()[a].x + shapes()[a].w)

  it('moves every step in place to the asked gap, and keeps every node and link as it was', () => {
    const m = buildSignup()
    const idsBefore = nodeIds()
    const linksBefore = links()
    expect(gapAfter(m.enter, m.valid)).toBe(96)

    const out = executeEmMindmapAction('set_spacing', { mapId: m.mapId, gap: 200 })
    expect(out.error).toBeUndefined()
    expect(out).toMatchObject({ mapId: m.mapId, gapBefore: 96, gap: 200 })
    expect(out.moved).toBeGreaterThan(0)
    expect(gapAfter(m.enter, m.valid)).toBe(200)
    expect(gapAfter(m.valid, m.send)).toBeGreaterThanOrEqual(200)
    // Nothing deleted or re-made: same nodes, same links, same direction and heads.
    expect(nodeIds()).toEqual(idsBefore)
    expect(links()).toEqual(linksBefore)
    expect(links()[0]).toMatchObject({ from: m.error, to: m.enter, label: 'retry', start: 'none', end: 'arrow' })
    // The root stays put; the map grows from it.
    expect(shapes()[m.rootId]).toMatchObject({ x: 0, y: 0 })
  })

  it('keeps the gap for steps added later, and one undo puts it back', () => {
    const m = buildSignup()
    const before = Object.fromEntries(nodeIds().map(id => [id, { x: shapes()[id].x, y: shapes()[id].y }]))
    executeEmMindmapAction('set_spacing', { nodeId: m.valid, gap: 160 })
    const [extra] = executeEmMindmapAction('create_nodes', { parentId: m.done, labels: ['Dashboard'] }).ids
    expect(gapAfter(m.done, extra)).toBe(160)
    history.undo() // the add
    history.undo() // the spacing
    for (const [id, at] of Object.entries(before)) expect({ x: shapes()[id].x, y: shapes()[id].y }).toEqual(at)
  })

  it('re-tidies a map the person had arranged, and clamps the gap', () => {
    const m = buildSignup()
    pin(m.send)
    const out = executeEmMindmapAction('set_spacing', { mapId: m.mapId, gap: 5000 })
    expect(out.gap).toBe(480)
    expect(gapAfter(m.enter, m.valid)).toBe(480)
  })

  it('names what is missing', () => {
    expect(executeEmMindmapAction('set_spacing', { gap: 120 }).error).toMatch(/mapId or nodeId/)
    const m = buildSignup()
    expect(executeEmMindmapAction('set_spacing', { mapId: m.mapId, gap: 'lots' }).error).toMatch(/number/)
  })
})

describe('Flow decisions', () => {
  const decisionFlow = (direction = 'flow') => {
    const made = executeEmMindmapAction('create_map', { label: 'Open app', labels: ['Valid input?'], x: 0, y: 0, direction })
    const [valid] = made.ids
    const [yes, no] = executeEmMindmapAction('create_nodes', { parentId: valid, labels: ['Yes: create account', 'No: show error'] }).ids
    return { ...made, valid, yes, no }
  }

  it('draws a question in a Flow map as a diamond its words fit inside', () => {
    const m = decisionFlow()
    const valid = shapes()[m.valid]
    expect(isDecisionNode(shapes(), valid)).toBe(true)
    expect(isDecisionNode(shapes(), shapes()[m.yes])).toBe(false)
    // Taller than a step, and the words' box sits inside the diamond: tw/w + th/h < 1.
    expect(valid.h).toBeGreaterThanOrEqual(72)
    const tw = Math.min(150, estimateTextWidth('Valid input?'))
    expect(tw / valid.w + 18.2 / valid.h).toBeLessThan(1)
    // Every step is one font: the diamond grows around its words, the words do not shrink.
    expect(shapes()[m.yes].h).toBe(44)
  })

  it('a long question wraps and the diamond grows to keep it inside', () => {
    const m = decisionFlow()
    executeEmMindmapAction('rename_node', { nodeId: m.valid, label: 'Does this email already have an account with us?' })
    const node = shapes()[m.valid]
    // Wrap the words greedily at the width the diamond gives them, as CSS does.
    const width = decisionTextWidth(node.w)
    let lines = 1
    let run = 0
    for (const word of labelOf(node).split(' ')) {
      const w = estimateTextWidth(word)
      if (run && run + estimateTextWidth(' ') + w > width) { lines += 1; run = w } else run = run ? run + estimateTextWidth(' ') + w : w
    }
    expect(lines).toBeGreaterThan(1)
    expect(width / node.w + (lines * 18.2) / node.h).toBeLessThan(1)
  })

  it('a question in a Map or Tree stays a box, and turns into a diamond when the map becomes a Flow', () => {
    const m = decisionFlow('right')
    expect(isDecisionNode(shapes(), shapes()[m.valid])).toBe(false)
    expect(shapes()[m.valid].h).toBe(44)
    executeEmMindmapAction('set_direction', { mapId: m.mapId, direction: 'flow' })
    expect(isDecisionNode(shapes(), shapes()[m.valid])).toBe(true)
    expect(shapes()[m.valid].h).toBeGreaterThanOrEqual(72)
    executeEmMindmapAction('set_direction', { mapId: m.mapId, direction: 'down' })
    expect(shapes()[m.valid].h).toBe(44)
  })

  it('links into and out of a decision meet its diamond at the middle of a side', () => {
    const m = decisionFlow()
    executeEmMindmapAction('link', { links: [{ fromId: m.valid, toId: m.rootId, label: 'retry' }, { fromId: m.no, toId: m.valid }] })
    for (const a of Object.values(shapes()).filter(s => s.type === 'arrow')) {
      for (const b of [a.props.startBinding, a.props.endBinding]) {
        if (b?.shapeId === m.valid && b.anchor) expect(b.anchor.t).toBe(0.5)
      }
    }
  })
})

describe('deleting map nodes takes their arrows along', () => {
  it('confirm_delete on the first step leaves no line to nowhere, and undo brings them back', () => {
    const made = executeEmMindmapAction('create_map', { label: 'Start', labels: ['Check?'], x: 0, y: 0, direction: 'flow' })
    const [check] = made.ids
    const [fix] = executeEmMindmapAction('create_nodes', { parentId: check, labels: ['No: fix'] }).ids
    executeEmMindmapAction('link', { links: [{ fromId: fix, toId: made.rootId, label: 'retry' }] })
    const arrows = () => Object.values(shapes()).filter(s => s.type === 'arrow')
    expect(arrows().length).toBeGreaterThan(0)
    executeEmMindmapAction('confirm_delete', { nodeId: made.rootId })
    expect(Object.values(shapes())).toEqual([])
    history.undo()
    expect(arrows().length).toBeGreaterThan(0)
    expect(shapes()[made.rootId]).toBeTruthy()
  })
})

describe('Em leaves locked nodes alone', () => {
  const lock = (...ids) => ids.forEach((id) => useCanvasStore.getState().updateShape(id, { locked: true }))
  const box = (id) => { const { x, y, w, h } = shapes()[id]; return { x, y, w, h } }
  /** Root > A > (A1 > A11, A2), Root > B. */
  function map() {
    const { mapId, rootId: root } = createMap({ label: 'Root' })
    const add = (label, parentId) => createNode({ mapId, parentId, label })
    const a = add('A', root)
    const a1 = add('A1', a)
    const ids = { mapId, root, a, a1, a11: add('A11', a1), a2: add('A2', a), b: add('B', root) }
    executeEmMindmapAction('set_direction', { mapId, direction: 'right' })
    history.clear()
    return ids
  }

  it('a branch goes without its locked nodes; the topmost one starts a tree of its own, with what hangs under it', () => {
    const m = map()
    lock(m.a1, m.a11)
    const before = structuredClone(shapes())
    const places = [box(m.a1), box(m.a11)]
    expect(executeEmMindmapAction('confirm_delete', { nodeId: m.a })).toEqual({ deleted: [m.a, m.a2], locked: [m.a1, m.a11] })
    expect([mm(shapes()[m.a1]).parentId, mm(shapes()[m.a11]).parentId]).toEqual([null, m.a1])
    expect([box(m.a1), box(m.a11)]).toEqual(places)
    history.undo()
    expect(shapes()).toEqual(before)
  })

  it('a locked root: nothing is deleted, and nothing can be undone', () => {
    const m = map()
    lock(m.root)
    expect(executeEmMindmapAction('confirm_delete', { nodeId: m.root })).toEqual({ error: `Locked, so left alone: ${m.root}`, locked: [m.root] })
    expect(history.canUndo()).toBe(false)
  })

  it('a map of only locked nodes does not move', () => {
    const m = map()
    lock(m.root, m.a, m.a1, m.a11, m.a2, m.b)
    expect(executeEmMindmapAction('move_map', { mapId: m.mapId, dx: 5 })).toMatchObject({ error: expect.stringMatching(/^Locked, so left alone: /) })
    expect(history.canUndo()).toBe(false)
  })

  it('names nothing when the layout did not move a locked node', () => {
    const m = map()
    lock(m.root)
    expect(executeEmMindmapAction('set_spacing', { mapId: m.mapId, gap: 200 })).not.toHaveProperty('locked')
  })

  it('a flow does not resize a locked question into a diamond', () => {
    const m = map()
    useCanvasStore.getState().updateShape(m.b, { props: { content: 'Is it valid?' } })
    lock(m.b)
    const before = box(m.b)
    expect(executeEmMindmapAction('set_direction', { mapId: m.mapId, direction: 'flow' }).locked).toEqual([m.b])
    expect(box(m.b)).toEqual(before)
  })
})
