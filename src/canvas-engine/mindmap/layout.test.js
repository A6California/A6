import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, setCollapsed, pin, setLayoutMode, getLayoutMode, getDirection, mm, NODE_W, NODE_H } from './graph.js'
import { computeLayout, applyLayout, applyDirection, H_GAP, V_GAP, layoutAfterHumanAdd, layoutAfterStructuralChange, placeAddedNode, mapHasPinnedNode } from './layout.js'

const shapes = () => useCanvasStore.getState().shapes
const boxOf = (id) => {
  const s = shapes()[id]
  return { minX: s.x, minY: s.y, maxX: s.x + s.w, maxY: s.y + s.h }
}
const overlaps = (a, b) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY

beforeEach(() => {
  useCanvasStore.getState().reset()
})

function buildTree() {
  // R ─ A ─ A1
  //   │   └ A2
  //   └ B ─ B1
  const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
  const a = createNode({ mapId, parentId: rootId, label: 'A' })
  const b = createNode({ mapId, parentId: rootId, label: 'B' })
  const a1 = createNode({ mapId, parentId: a, label: 'A1' })
  const a2 = createNode({ mapId, parentId: a, label: 'A2' })
  const b1 = createNode({ mapId, parentId: b, label: 'B1' })
  return { mapId, rootId, a, b, a1, a2, b1 }
}

describe('computeLayout', () => {
  it('places deeper nodes in further-right columns', () => {
    const { mapId, rootId, a, a1 } = buildTree()
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    expect(pos[a].x).toBeGreaterThan(pos[rootId].x)
    expect(pos[a1].x).toBeGreaterThan(pos[a].x)
    expect(pos[a1].x - pos[a].x).toBe(NODE_W + H_GAP)
  })

  it('produces no overlapping node boxes', () => {
    const { mapId } = buildTree()
    const pos = computeLayout(shapes(), mapId)
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const bi = { minX: pos[i].x, minY: pos[i].y, maxX: pos[i].x + NODE_W, maxY: pos[i].y + NODE_H }
        const bj = { minX: pos[j].x, minY: pos[j].y, maxX: pos[j].x + NODE_W, maxY: pos[j].y + NODE_H }
        expect(overlaps(bi, bj)).toBe(false)
      }
    }
  })

  it('centres a parent within its children span', () => {
    const { mapId, a, a1, a2 } = buildTree()
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    const mid = (pos[a1].y + pos[a2].y) / 2
    expect(pos[a].y).toBeCloseTo(mid, 5)
  })

  it('omits descendants of a collapsed node', () => {
    const { mapId, a, a1, a2 } = buildTree()
    setCollapsed(a, true)
    const ids = computeLayout(shapes(), mapId).map(p => p.id)
    expect(ids).toContain(a)
    expect(ids).not.toContain(a1)
    expect(ids).not.toContain(a2)
  })
})

describe('applyLayout', () => {
  it('moves nodes into their computed positions', () => {
    const { mapId, a1 } = buildTree()
    applyLayout(mapId)
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    expect(shapes()[a1].x).toBe(pos[a1].x)
    expect(shapes()[a1].y).toBe(pos[a1].y)
  })

  it('never moves a pinned node', () => {
    const { mapId, b1 } = buildTree()
    useCanvasStore.getState().updateShape(b1, { x: 999, y: 777 })
    pin(b1)
    applyLayout(mapId)
    expect(shapes()[b1].x).toBe(999)
    expect(shapes()[b1].y).toBe(777)
  })

  it('does not move anyone else after the first pin (map is now manual)', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const parent = createNode({ mapId, parentId: rootId, label: 'Pinned' })
    const c1 = createNode({ mapId, parentId: parent, label: 'C1' })
    const c2 = createNode({ mapId, parentId: parent, label: 'C2' })
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(parent, { x: 500, y: 300 })
    pin(parent)
    const c1Before = { x: shapes()[c1].x, y: shapes()[c1].y }
    const c2Before = { x: shapes()[c2].x, y: shapes()[c2].y }
    expect(applyLayout(mapId)).toBe(0)
    expect(shapes()[parent].x).toBe(500)
    expect(shapes()[parent].y).toBe(300)
    expect(shapes()[c1].x).toBe(c1Before.x)
    expect(shapes()[c1].y).toBe(c1Before.y)
    expect(shapes()[c2].x).toBe(c2Before.x)
    expect(shapes()[c2].y).toBe(c2Before.y)
  })

  it('places only new nodes after the map is locked', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(a, { x: 40, y: 820 })
    pin(a)
    const aBefore = { x: shapes()[a].x, y: shapes()[a].y }
    const child = createNode({ mapId, parentId: a, label: 'A1' })
    expect(applyLayout(mapId, { placeIds: [child] })).toBe(1)
    expect(shapes()[a].x).toBe(aBefore.x)
    expect(shapes()[a].y).toBe(aBefore.y)
    expect(shapes()[child].x).toBe(40 + shapes()[a].w + H_GAP)
    expect(shapes()[child].y).toBe(820)
  })

  it('separates multiple radial roots (Bugbot)', () => {
    const { mapId } = createMap({ label: 'R1', x: 0, y: 0 })
    createNode({ mapId, parentId: null, label: 'R2' })
    createNode({ mapId, parentId: null, label: 'R3' })
    setLayoutMode(mapId, 'radial')
    applyLayout(mapId)
    const roots = Object.values(shapes()).filter(s => mm(s).parentId == null)
    expect(roots).toHaveLength(3)
    for (let i = 0; i < roots.length; i++) {
      for (let j = i + 1; j < roots.length; j++) {
        expect(overlaps(boxOf(roots[i].id), boxOf(roots[j].id))).toBe(false)
      }
    }
  })

  it('honours the per-map radial mode with no overlaps', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    for (let i = 0; i < 6; i++) createNode({ mapId, parentId: rootId, label: `C${i}` })
    setLayoutMode(mapId, 'radial')
    expect(getLayoutMode(shapes(), mapId)).toBe('radial')
    applyLayout(mapId)
    const ids = Object.values(shapes()).map(s => s.id)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(overlaps(boxOf(ids[i]), boxOf(ids[j]))).toBe(false)
      }
    }
    // Children sit off-centre from the root (fanned onto a ring).
    const root = shapes()[rootId]
    const child = Object.values(shapes()).find(s => s.meta?.mindmap?.parentId === rootId)
    const dist = Math.hypot((child.x - root.x), (child.y - root.y))
    expect(dist).toBeGreaterThan(NODE_W) // pushed out onto the first ring
  })

  it('produces no overlaps after applying to a wide tree', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    for (let i = 0; i < 12; i++) {
      const c = createNode({ mapId, parentId: rootId, label: `C${i}` })
      createNode({ mapId, parentId: c, label: `C${i}.1` })
      createNode({ mapId, parentId: c, label: `C${i}.2` })
    }
    applyLayout(mapId)
    const ids = Object.values(shapes()).map(s => s.id)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(overlaps(boxOf(ids[i]), boxOf(ids[j]))).toBe(false)
      }
    }
  })
})

describe('variable-size nodes', () => {
  const LONG = 'A considerably longer label that needs more horizontal room'
  const boxAt = (pos, id) => {
    const s = shapes()[id]
    const p = pos[id]
    return { minX: p.x, minY: p.y, maxX: p.x + s.w, maxY: p.y + s.h }
  }

  it('a wide node pushes the next depth column right of its real edge', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const wide = createNode({ mapId, parentId: rootId, label: LONG })
    const child = createNode({ mapId, parentId: wide, label: 'C' })
    expect(shapes()[wide].w).toBeGreaterThan(NODE_W)
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    expect(pos[child].x - pos[wide].x).toBe(shapes()[wide].w + H_GAP)
    expect(pos[child].x).toBeGreaterThanOrEqual(pos[wide].x + shapes()[wide].w + H_GAP)
  })

  it('tall (wrapped) siblings pack without overlap using their real heights', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const tallLabel = `${LONG} ${LONG}` // forces wrap past the width cap
    const t1 = createNode({ mapId, parentId: rootId, label: tallLabel })
    const t2 = createNode({ mapId, parentId: rootId, label: 'Short' })
    const t3 = createNode({ mapId, parentId: rootId, label: tallLabel })
    expect(shapes()[t1].h).toBeGreaterThan(NODE_H)
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    const ids = [rootId, t1, t2, t3]
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(overlaps(boxAt(pos, ids[i]), boxAt(pos, ids[j]))).toBe(false)
      }
    }
  })

  it('applyLayout refreshes stale boxes (migrates pre-autosize maps)', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const n = createNode({ mapId, parentId: rootId, label: 'X' })
    // Simulate a node persisted before auto-sizing: long label, default box.
    useCanvasStore.getState().updateShape(n, { w: NODE_W, h: NODE_H, props: { content: LONG } })
    applyLayout(mapId)
    expect(shapes()[n].w).toBeGreaterThan(NODE_W)
  })

  it('a parent taller than its children cannot overlap the next subtree', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const tallParent = createNode({ mapId, parentId: rootId, label: `${LONG} ${LONG}` })
    createNode({ mapId, parentId: tallParent, label: 'only child' })
    const below = createNode({ mapId, parentId: rootId, label: 'below' })
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    expect(overlaps(boxAt(pos, tallParent), boxAt(pos, below))).toBe(false)
  })
})

describe('layoutAfterHumanAdd', () => {
  it('tidies the whole map when nothing is pinned', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    applyLayout(mapId)
    const aBefore = { x: shapes()[a].x, y: shapes()[a].y }
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    layoutAfterHumanAdd(mapId, b)
    expect(shapes()[a].y).not.toBe(aBefore.y) // tidy recentres A to make room
    expect(mapHasPinnedNode(shapes(), mapId)).toBe(false)
  })

  it('keeps pinned nodes put and only places the new child', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(a, { x: 400, y: 900 })
    pin(a)
    const bBefore = { x: shapes()[b].x, y: shapes()[b].y }
    const child = createNode({ mapId, parentId: a, label: 'A1' })
    layoutAfterHumanAdd(mapId, child)
    expect(shapes()[a].x).toBe(400)
    expect(shapes()[a].y).toBe(900)
    expect(shapes()[b].x).toBe(bBefore.x)
    expect(shapes()[b].y).toBe(bBefore.y)
    expect(shapes()[child].x).toBe(400 + shapes()[a].w + H_GAP)
    expect(shapes()[child].y).toBe(900)
  })

  it('placeAddedNode stacks a second child under the previous sibling', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 10, y: 20 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    pin(rootId)
    placeAddedNode(a)
    const c = createNode({ mapId, parentId: rootId, label: 'C' })
    placeAddedNode(c)
    expect(shapes()[c].x).toBe(shapes()[a].x)
    expect(shapes()[c].y).toBe(shapes()[a].y + shapes()[a].h + V_GAP)
  })
})

describe('vertical grow directions', () => {
  it('tree (down) places children below the root and packs siblings across', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    const pos = Object.fromEntries(computeLayout(shapes(), mapId, { direction: 'down' }).map(p => [p.id, p]))
    expect(pos[a].y).toBeGreaterThan(pos[rootId].y)
    expect(pos[b].y).toBeGreaterThan(pos[rootId].y)
    expect(pos[a].y).toBe(pos[b].y)
    expect(pos[b].x).toBeGreaterThan(pos[a].x)
    expect(pos[a].y - pos[rootId].y).toBe(NODE_H + H_GAP)
  })

  it('roots (up) places children above the root', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const pos = Object.fromEntries(computeLayout(shapes(), mapId, { direction: 'up' }).map(p => [p.id, p]))
    expect(pos[a].y + NODE_H).toBeLessThanOrEqual(pos[rootId].y)
    expect(pos[rootId].y - (pos[a].y + NODE_H)).toBe(H_GAP)
  })

  it('applyDirection reflows a map to a tree and stores the direction', () => {
    const { mapId, rootId } = buildTree()
    applyLayout(mapId)
    applyDirection(mapId, 'down')
    expect(getDirection(shapes(), mapId)).toBe('down')
    const root = shapes()[rootId]
    const child = Object.values(shapes()).find(s => s.meta?.mindmap?.parentId === rootId)
    expect(child.y).toBeGreaterThan(root.y)
    expect(child.y).toBeGreaterThanOrEqual(root.y + root.h)
  })

  it('vertical trees produce no overlapping boxes', () => {
    const { mapId } = buildTree()
    for (const direction of ['down', 'up']) {
      const pos = computeLayout(shapes(), mapId, { direction })
      for (let i = 0; i < pos.length; i++) {
        for (let j = i + 1; j < pos.length; j++) {
          const a = shapes()[pos[i].id]
          const b = shapes()[pos[j].id]
          const bi = { minX: pos[i].x, minY: pos[i].y, maxX: pos[i].x + a.w, maxY: pos[i].y + a.h }
          const bj = { minX: pos[j].x, minY: pos[j].y, maxX: pos[j].x + b.w, maxY: pos[j].y + b.h }
          expect(overlaps(bi, bj), direction).toBe(false)
        }
      }
    }
  })

  it('placeAddedNode parks a new child below a locked tree parent', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 10, y: 20, direction: 'down' })
    pin(rootId)
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    placeAddedNode(a)
    expect(shapes()[a].y).toBe(20 + shapes()[rootId].h + H_GAP)
    expect(shapes()[a].x).toBe(10)
  })

  it('first pin freezes existing nodes when several children are added', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(a, { x: 50, y: 800 })
    pin(a)
    const bBefore = { x: shapes()[b].x, y: shapes()[b].y }
    const c = createNode({ mapId, parentId: rootId, label: 'C' })
    const d = createNode({ mapId, parentId: rootId, label: 'D' })
    layoutAfterStructuralChange(mapId, [c, d])
    expect(shapes()[a].x).toBe(50)
    expect(shapes()[a].y).toBe(800)
    expect(shapes()[b].x).toBe(bBefore.x)
    expect(shapes()[b].y).toBe(bBefore.y)
  })

  it('on a hand-arranged map, places exactly the new nodes it is given', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(a, { x: 50, y: 800 })
    pin(a)
    const c = createNode({ mapId, parentId: a, label: 'C' })
    const d = createNode({ mapId, parentId: a, label: 'D' })
    const asMade = { c: boxOf(c), d: boxOf(d) }
    // With no new node named, a hand-arranged map is left as it is.
    expect(layoutAfterStructuralChange(mapId)).toBe(0)
    expect({ c: boxOf(c), d: boxOf(d) }).toEqual(asMade)
    // Named, both are put beside their parent, one under the other.
    expect(layoutAfterStructuralChange(mapId, [c, d])).toBe(2)
    expect(shapes()[c].x).toBe(50 + shapes()[a].w + H_GAP)
    expect(shapes()[d].x).toBe(shapes()[c].x)
    expect(shapes()[d].y).toBeGreaterThan(shapes()[c].y)
    expect(overlaps(boxOf(c), boxOf(d))).toBe(false)
    expect(shapes()[a]).toMatchObject({ x: 50, y: 800 })
  })
})
