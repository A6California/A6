import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, setCollapsed, getLayoutMode, getDirection, mm, pin, isMapLayoutLocked } from './graph.js'
import { computeLayout, applyLayout, applyDirection, applyFlow } from './layout.js'
import { getMapLinks, canLink, createLink, isConnected, LINK_STYLE } from './links.js'
import { collectMindEdges } from '../rendering/mindEdgeGeometry.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

// A systems-thinking flow:
//   Notice ─ Map ─ Loop ─ Lever ─ Test
//          ├ Talk ┄┄┘      ┆        ┆
//          └ Data ┄┄┄┄┄┄┄┄┄┘        ┆
//   Test ┄┄ loops back to Notice ┄┄┄┘
// ─ tree edges, ┄ links (arrows between nodes).
function buildFlow() {
  const { mapId, rootId: notice } = createMap({ label: 'Notice', x: 0, y: 0 })
  const map = createNode({ mapId, parentId: notice, label: 'Map' })
  const talk = createNode({ mapId, parentId: notice, label: 'Talk' })
  const data = createNode({ mapId, parentId: notice, label: 'Data' })
  const loop = createNode({ mapId, parentId: map, label: 'Loop' })
  const lever = createNode({ mapId, parentId: loop, label: 'Lever' })
  const test = createNode({ mapId, parentId: lever, label: 'Test' })
  const links = {
    talkLoop: createLink(talk, loop),
    dataLoop: createLink(data, loop),
    dataLever: createLink(data, lever),
    testNotice: createLink(test, notice),
  }
  return { mapId, notice, map, talk, data, loop, lever, test, links }
}

const flowPos = (mapId) =>
  Object.fromEntries(computeLayout(shapes(), mapId, { mode: 'flow' }).map(p => [p.id, p]))

describe('mind-map links', () => {
  it('counts arrows bound to two nodes of the map as links', () => {
    const { mapId, talk, loop, test, notice } = buildFlow()
    const links = getMapLinks(shapes(), mapId)
    expect(links).toHaveLength(4)
    expect(links).toContainEqual(expect.objectContaining({ from: talk, to: loop }))
    expect(links).toContainEqual(expect.objectContaining({ from: test, to: notice }))
  })

  it('creates the link as a bound arrow with no fixed anchor', () => {
    const { links, talk, loop } = buildFlow()
    const arrow = shapes()[links.talkLoop]
    expect(arrow.type).toBe('arrow')
    expect(arrow.props.startBinding).toEqual({ shapeId: talk })
    expect(arrow.props.endBinding).toEqual({ shapeId: loop })
  })

  it('draws links in the same family as the map edges: thin, grey, solid', () => {
    const { links } = buildFlow()
    const props = shapes()[links.talkLoop].props
    expect(props).toMatchObject({ color: LINK_STYLE.color, strokeWidth: 1.5, dash: 'solid', arrowheadEnd: 'arrow' })
  })

  it('refuses self links, duplicates, tree edges and links across maps', () => {
    const { notice, map, talk, loop } = buildFlow()
    expect(canLink(shapes(), talk, talk)).toBe(false)
    expect(canLink(shapes(), talk, loop)).toBe(false)
    expect(canLink(shapes(), notice, map)).toBe(false)
    expect(isConnected(shapes(), map, notice)).toBe(true)
    const other = createMap({ label: 'Other', x: 0, y: 900 })
    expect(canLink(shapes(), talk, other.rootId)).toBe(false)
    expect(createLink(talk, other.rootId)).toBeNull()
  })

  it('allows the way back, so two steps can form a loop', () => {
    const { notice, map, talk, loop } = buildFlow()
    // Against an existing link, and against a tree edge.
    expect(canLink(shapes(), loop, talk)).toBe(true)
    expect(canLink(shapes(), map, notice)).toBe(true)
    const back = createLink(map, notice)
    expect(back).toBeTruthy()
    expect(canLink(shapes(), map, notice)).toBe(false)
  })

  it('ignores arrows into a collapsed subtree', () => {
    const { mapId, map } = buildFlow()
    setCollapsed(map, true)
    const links = getMapLinks(shapes(), mapId)
    // Loop, Lever and Test sit under Map, so every link touches a hidden node.
    expect(links).toHaveLength(0)
  })

  it('refuses to link from or to a node hidden under a collapsed ancestor', () => {
    const { mapId, rootId: root } = createMap({ label: 'Root', x: 0, y: 0 })
    const branch = createNode({ mapId, parentId: root, label: 'Branch' })
    const peer = createNode({ mapId, parentId: root, label: 'Peer' })
    const hiddenChild = createNode({ mapId, parentId: branch, label: 'Hidden child' })
    const hiddenGrand = createNode({ mapId, parentId: hiddenChild, label: 'Hidden grand' })

    expect(canLink(shapes(), peer, hiddenChild)).toBe(true)
    expect(canLink(shapes(), hiddenChild, peer)).toBe(true)

    setCollapsed(branch, true)
    expect(canLink(shapes(), peer, hiddenChild)).toBe(false)
    expect(canLink(shapes(), peer, hiddenGrand)).toBe(false)
    expect(canLink(shapes(), hiddenChild, peer)).toBe(false)
    expect(createLink(peer, hiddenChild)).toBeNull()
    expect(createLink(hiddenChild, peer)).toBeNull()
    // The collapsed node itself stays visible and linkable.
    expect(canLink(shapes(), peer, branch)).toBe(true)

    setCollapsed(branch, false)
    expect(canLink(shapes(), peer, hiddenChild)).toBe(true)
  })
})

describe('flow layout', () => {
  it('puts a merge point after every path that feeds it', () => {
    const { mapId, notice, map, talk, data, loop, lever, test } = buildFlow()
    const p = flowPos(mapId)
    for (const id of [map, talk, data]) {
      expect(p[id].x).toBeGreaterThan(p[notice].x)
      expect(p[loop].x).toBeGreaterThan(p[id].x)
    }
    expect(p[lever].x).toBeGreaterThan(p[loop].x)
    expect(p[test].x).toBeGreaterThan(p[lever].x)
  })

  it('does not let a loop back push the start node to the right', () => {
    const { mapId, notice, test } = buildFlow()
    const p = flowPos(mapId)
    expect(p[notice].x).toBeLessThan(p[test].x)
    expect(Math.min(...Object.values(p).map(q => q.x))).toBe(p[notice].x)
  })

  it('keeps nodes in the same column from overlapping', () => {
    const { mapId } = buildFlow()
    const pos = computeLayout(shapes(), mapId, { mode: 'flow' })
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const a = { ...pos[i], ...sizeOf(pos[i].id) }
        const b = { ...pos[j], ...sizeOf(pos[j].id) }
        const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(hit).toBe(false)
      }
    }
  })

  it('keeps a decision\'s direct path in sight when a side step rejoins it', () => {
    // Onboarding (benchmark T2): Choose diet → Plan size, or Choose diet →
    // Quiz → back to Plan size. Plan size sits after the quiz, so the direct
    // arrow skips a column; it used to run straight through the quiz step.
    const { mapId, rootId: account } = createMap({ label: 'Create an account', x: 0, y: 0 })
    const diet = createNode({ mapId, parentId: account, label: 'Choose diet preference' })
    const plan = createNode({ mapId, parentId: diet, label: 'Diet chosen: pick plan size' })
    const quiz = createNode({ mapId, parentId: diet, label: 'Not sure: 3-question quiz' })
    const address = createNode({ mapId, parentId: plan, label: 'Enter delivery address' })
    createLink(quiz, plan)
    const p = flowPos(mapId)
    const box = (id) => ({ x: p[id].x, y: p[id].y, w: shapes()[id].w, h: shapes()[id].h })
    const mid = (id) => { const b = box(id); return { x: b.x + b.w, y: b.y + b.h / 2 } }

    // The merge sits after the quiz, and the main path stays level.
    expect(p[plan].x).toBeGreaterThan(p[quiz].x)
    expect(mid(plan).y).toBeCloseTo(mid(diet).y, 5)
    expect(mid(address).y).toBeCloseTo(mid(diet).y, 5)

    // The direct arrow (diet's right edge → plan's left edge) misses the quiz box.
    const from = mid(diet)
    const to = { x: box(plan).x, y: box(plan).y + box(plan).h / 2 }
    const q = box(quiz)
    const yAt = (x) => from.y + ((to.y - from.y) * (x - from.x)) / (to.x - from.x)
    const crosses = [q.x, q.x + q.w].some((x) => yAt(x) > q.y && yAt(x) < q.y + q.h)
    expect(crosses).toBe(false)
  })

  it('keeps a straight chain level', () => {
    const { mapId, loop, lever, test } = buildFlow()
    const p = flowPos(mapId)
    const mid = id => p[id].y + shapes()[id].h / 2
    expect(mid(test)).toBeCloseTo(mid(lever), 5)
    expect(mid(lever)).toBeGreaterThanOrEqual(mid(loop) - shapes()[loop].h)
  })

  it('without links, lays a plain tree out left to right', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const p = flowPos(mapId)
    expect(p[a].x).toBeGreaterThan(p[rootId].x)
    expect(p[a1].x).toBeGreaterThan(p[a].x)
  })
})

describe('applyFlow', () => {
  it('stores flow, tidies the map and releases a manual arrangement', () => {
    const { mapId, notice, map } = buildFlow()
    useCanvasStore.getState().updateShape(map, { x: 900, y: 900 })
    pin(map)
    applyFlow(mapId)
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
    expect(getDirection(shapes(), mapId)).toBe('right')
    expect(mm(shapes()[map]).pinned).toBe(false)
    expect(isMapLayoutLocked(shapes(), mapId)).toBe(false)
    expect(shapes()[map].x).toBeGreaterThan(shapes()[notice].x)
    expect(shapes()[map].x).toBeLessThan(900)
  })

  it('keeps the start node where it was', () => {
    const { mapId, notice } = buildFlow()
    useCanvasStore.getState().updateShape(notice, { x: 120, y: 340 })
    applyFlow(mapId)
    expect(shapes()[notice].x).toBe(120)
    expect(shapes()[notice].y).toBe(340)
  })

  it('sends loop-backs under the steps and spreads merging arrows along the side', () => {
    const { mapId, links } = buildFlow()
    applyFlow(mapId)
    const arrow = id => shapes()[id].props
    expect(arrow(links.testNotice).startBinding.anchor).toEqual({ side: 's', t: 0.5, auto: true })
    expect(arrow(links.testNotice).endBinding.anchor).toEqual({ side: 's', t: 0.5, auto: true })
    const ins = [links.talkLoop, links.dataLoop].map(id => arrow(id).endBinding.anchor)
    expect(ins.every(a => a.side === 'w')).toBe(true)
    expect(ins[0].t).not.toBe(ins[1].t)
    // Loop's tree edge (from Map) owns the middle of the side.
    expect(ins.every(a => a.t !== 0.5)).toBe(true)
  })

  it('keeps a side the human chose through later layouts', () => {
    const { mapId, notice, test, links } = buildFlow()
    applyFlow(mapId)
    // The human drags the loop-back's end onto Notice's top side.
    const props = shapes()[links.testNotice].props
    useCanvasStore.getState().updateShape(links.testNotice, {
      props: { ...props, endBinding: { shapeId: notice, anchor: { side: 'n', t: 0.5 } } },
    })
    createNode({ mapId, parentId: test, label: 'Share' })
    applyLayout(mapId, { force: true })
    const after = shapes()[links.testNotice].props
    expect(after.endBinding.anchor).toEqual({ side: 'n', t: 0.5 })
    // The end the human did not touch is still tidied by the layout.
    expect(after.startBinding.anchor).toEqual({ side: 's', t: 0.5, auto: true })
  })

  it('a chosen side leaves the other arrows on that side spread without it', () => {
    const { mapId, loop, links } = buildFlow()
    applyFlow(mapId)
    const props = shapes()[links.talkLoop].props
    useCanvasStore.getState().updateShape(links.talkLoop, {
      props: { ...props, endBinding: { shapeId: loop, anchor: { side: 'n', t: 0.5 } } },
    })
    applyLayout(mapId, { force: true })
    // Data's arrow is now the only automatic one entering Loop from below its tree edge.
    expect(shapes()[links.dataLoop].props.endBinding.anchor).toMatchObject({ side: 'w', auto: true })
  })

  it('sorts unmarked link ends from before the auto mark once: layout-picked go auto, dragged stay', () => {
    const { mapId, notice, links } = buildFlow()
    applyFlow(mapId)
    // A map saved by the earlier Flow: ends without `auto`, and no mark on the root.
    for (const id of Object.values(links)) {
      const p = shapes()[id].props
      const strip = b => ({ ...b, anchor: { side: b.anchor.side, t: b.anchor.t } })
      useCanvasStore.getState().updateShape(id, { props: { ...p, startBinding: strip(p.startBinding), endBinding: strip(p.endBinding) } })
    }
    const root = shapes()[notice]
    useCanvasStore.getState().updateShape(notice, { meta: { ...root.meta, mindmap: { ...mm(root), linkSidesMarked: undefined } } })
    // Before the first tidy, the human drags the loop-back's end to Notice's top.
    const loop = shapes()[links.testNotice].props
    useCanvasStore.getState().updateShape(links.testNotice, {
      props: { ...loop, endBinding: { shapeId: notice, anchor: { side: 'n', t: 0.5 } } },
    })
    applyLayout(mapId, { force: true })
    // The dragged end stays; the layout's own unmarked ends become automatic.
    expect(shapes()[links.testNotice].props.endBinding.anchor).toEqual({ side: 'n', t: 0.5 })
    expect(shapes()[links.testNotice].props.startBinding.anchor).toEqual({ side: 's', t: 0.5, auto: true })
    expect(shapes()[links.talkLoop].props.endBinding.anchor).toMatchObject({ side: 'w', auto: true })
    expect(mm(shapes()[notice]).linkSidesMarked).toBe(true)
  })

  it('picking Flow again tidies a chosen side back to auto', () => {
    const { mapId, notice, links } = buildFlow()
    applyFlow(mapId)
    const props = shapes()[links.testNotice].props
    useCanvasStore.getState().updateShape(links.testNotice, {
      props: { ...props, endBinding: { shapeId: notice, anchor: { side: 'n', t: 0.5 } } },
    })
    applyFlow(mapId)
    expect(shapes()[links.testNotice].props.endBinding.anchor).toEqual({ side: 's', t: 0.5, auto: true })
  })

  it('a grow direction hands link arrows back to automatic sides', () => {
    const { mapId, links } = buildFlow()
    applyFlow(mapId)
    applyDirection(mapId, 'right')
    for (const id of Object.values(links)) {
      expect(shapes()[id].props.startBinding.anchor).toBeUndefined()
      expect(shapes()[id].props.endBinding.anchor).toBeUndefined()
    }
  })

  it('gives tree edges an arrowhead in Flow only', () => {
    const { mapId } = buildFlow()
    const nodes = () => Object.values(shapes())
    const heads = () => collectMindEdges(shapes(), nodes()).map(e => (e.d.match(/M /g) || []).length)
    expect(heads().every(n => n === 1)).toBe(true)
    expect(heads().length).toBeGreaterThan(0)
    applyFlow(mapId)
    // In Flow each main-path line is an arrow with an arrowhead…
    const lines = nodes().filter(s => s.meta?.mindEdge)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.every(a => a.props.arrowheadEnd === 'arrow')).toBe(true)
    // …and the projected fallback (an export that leaves the arrows out) has one too.
    const mindNodes = nodes().filter(s => s.type === 'mindnode')
    const fallback = collectMindEdges(shapes(), mindNodes, { parentIds: new Set(mindNodes.map(s => s.id)) })
    expect(fallback.length).toBeGreaterThan(0)
    expect(fallback.every(e => (e.d.match(/M /g) || []).length === 2)).toBe(true)
  })

  it('a later layout keeps flow until a grow direction is picked', () => {
    const { mapId } = buildFlow()
    applyFlow(mapId)
    applyLayout(mapId)
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
    applyDirection(mapId, 'down')
    expect(getLayoutMode(shapes(), mapId)).toBe('tree')
  })
})

function sizeOf(id) {
  const s = shapes()[id]
  return { w: s.w, h: s.h }
}
