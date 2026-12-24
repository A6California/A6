import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import {
  createMap,
  createNode,
  updateNode,
  getRoots,
  getChildren,
  getMapNodes,
  getMapIds,
  mm,
  labelOf,
  AUTHOR_EM,
  AUTHOR_HUMAN,
  NODE_W,
} from './graph.js'
import { H_GAP } from './layout.js'
import { remapPastedMindNodes } from './paste.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

/** Snapshot shapes the way copy does — JSON round-trip via the system clipboard. */
function copyShapes(ids) {
  return ids.map(id => JSON.parse(JSON.stringify(shapes()[id])))
}

/**
 * Mirror of the CanvasRoot/NativeContextMenu paste path: clone each source
 * under a fresh id (shallow props/meta copy, parentId stripped), then repair
 * mind-map meta through the same old→new mapping.
 */
function simulatePaste(sources, offset = 0) {
  const store = useCanvasStore.getState()
  const oldToNew = new Map()
  for (const s of sources) {
    const id = store.addShape({
      type: s.type,
      x: s.x + offset,
      y: s.y + offset,
      w: s.w,
      h: s.h,
      rotation: s.rotation,
      locked: s.locked,
      props: { ...(s.props ?? {}) },
      meta: { ...(s.meta ?? {}) },
      parentId: null,
    })
    oldToNew.set(s.id, id)
  }
  const newMapIds = remapPastedMindNodes(oldToNew)
  return { oldToNew, newMapIds }
}

/** Build R → (A → A1, B) and return all the ids. */
function buildSourceMap() {
  const { mapId, rootId } = createMap({ label: 'R', x: 100, y: 100 })
  const a = createNode({ mapId, parentId: rootId, label: 'A' })
  const b = createNode({ mapId, parentId: rootId, label: 'B' })
  const a1 = createNode({ mapId, parentId: a, label: 'A1' })
  return { mapId, rootId, a, b, a1, allIds: [rootId, a, b, a1] }
}

describe('remapPastedMindNodes — full-map paste', () => {
  it('recreates the tree structure identically under a fresh mapId', () => {
    const src = buildSourceMap()
    const { oldToNew, newMapIds } = simulatePaste(copyShapes(src.allIds), 40)

    expect(newMapIds).toHaveLength(1)
    const newMapId = newMapIds[0]
    expect(newMapId).not.toBe(src.mapId)

    // Pasting a map onto a canvas that already contains it must not merge
    // into the source map (this is the same-mapId collision case).
    expect(getMapNodes(shapes(), src.mapId)).toHaveLength(4)
    expect(getMapNodes(shapes(), newMapId)).toHaveLength(4)

    const roots = getRoots(shapes(), newMapId)
    expect(roots).toHaveLength(1)
    expect(roots[0].id).toBe(oldToNew.get(src.rootId))
    expect(getChildren(shapes(), roots[0].id).map(labelOf)).toEqual(['A', 'B'])
    const newA = oldToNew.get(src.a)
    expect(getChildren(shapes(), newA).map(labelOf)).toEqual(['A1'])
  })

  it('leaves the source map untouched', () => {
    const src = buildSourceMap()
    simulatePaste(copyShapes(src.allIds), 40)

    expect(getRoots(shapes(), src.mapId).map(s => s.id)).toEqual([src.rootId])
    expect(getChildren(shapes(), src.rootId).map(s => s.id)).toEqual([src.a, src.b])
    expect(mm(shapes()[src.a1]).parentId).toBe(src.a)
  })

  it('preserves order/pinned/collapsed/author and clears ghost/pendingDelete', () => {
    const src = buildSourceMap()
    updateNode(src.a, { pinned: true, collapsed: true })
    updateNode(src.b, { author: AUTHOR_EM, ghost: true, pendingDelete: true })

    const { oldToNew } = simulatePaste(copyShapes(src.allIds), 40)
    const newA = mm(shapes()[oldToNew.get(src.a)])
    const newB = mm(shapes()[oldToNew.get(src.b)])

    expect(newA.pinned).toBe(true)
    expect(newA.collapsed).toBe(true)
    expect(newA.author).toBe(AUTHOR_HUMAN)
    expect(newB.author).toBe(AUTHOR_EM)
    expect(newB.ghost).toBe(false)
    expect(newB.pendingDelete).toBe(false)

    // Ghost stays set on the source node — only the paste is "accepted".
    expect(mm(shapes()[src.b]).ghost).toBe(true)
  })

  it('applies layout so children sit one column right of the pasted root', () => {
    const src = buildSourceMap()
    const { oldToNew } = simulatePaste(copyShapes(src.allIds), 500)

    const newRoot = shapes()[oldToNew.get(src.rootId)]
    const newB = shapes()[oldToNew.get(src.b)]
    // Root anchors the layout at its pasted position.
    expect(newRoot.x).toBe(100 + 500)
    expect(newB.x).toBe(newRoot.x + NODE_W + H_GAP)
  })
})

describe('remapPastedMindNodes — partial subtree paste', () => {
  it('promotes the selection root to a map root and keeps its descendants', () => {
    const src = buildSourceMap()
    const { oldToNew, newMapIds } = simulatePaste(copyShapes([src.a, src.a1]), 40)

    const newA = oldToNew.get(src.a)
    const roots = getRoots(shapes(), newMapIds[0])
    expect(roots.map(s => s.id)).toEqual([newA])
    expect(mm(shapes()[newA]).parentId).toBe(null)
    expect(getChildren(shapes(), newA).map(s => s.id)).toEqual([oldToNew.get(src.a1)])
  })
})

describe('remapPastedMindNodes — cross-canvas paste onto a canvas with an existing map', () => {
  it('creates a distinct map and never collides with the resident one', () => {
    const src = buildSourceMap()
    const clipboard = copyShapes(src.allIds)

    // Fresh "canvas" that already has its own mind-map.
    useCanvasStore.getState().reset()
    const resident = createMap({ label: 'Resident', x: 0, y: 0 })
    createNode({ mapId: resident.mapId, parentId: resident.rootId, label: 'Kid' })

    const { newMapIds } = simulatePaste(clipboard, 40)

    expect(newMapIds[0]).not.toBe(resident.mapId)
    expect(newMapIds[0]).not.toBe(src.mapId)
    expect(getMapIds(shapes()).sort()).toEqual([resident.mapId, newMapIds[0]].sort())
    expect(getMapNodes(shapes(), resident.mapId)).toHaveLength(2)
    expect(getMapNodes(shapes(), newMapIds[0])).toHaveLength(4)
    // Structure survived the trip: R → (A → A1, B)
    const [root] = getRoots(shapes(), newMapIds[0])
    expect(labelOf(root)).toBe('R')
    expect(getChildren(shapes(), root.id).map(labelOf)).toEqual(['A', 'B'])
  })

  it('pasting the same clipboard twice yields two independent maps', () => {
    const src = buildSourceMap()
    const clipboard = copyShapes(src.allIds)

    const first = simulatePaste(clipboard, 40)
    const second = simulatePaste(clipboard, 80)

    expect(first.newMapIds[0]).not.toBe(second.newMapIds[0])
    expect(getMapNodes(shapes(), first.newMapIds[0])).toHaveLength(4)
    expect(getMapNodes(shapes(), second.newMapIds[0])).toHaveLength(4)
  })
})

describe('remapPastedMindNodes — non-mindmap pastes', () => {
  it('ignores plain shapes and returns no map ids', () => {
    const store = useCanvasStore.getState()
    const noteId = store.addShape({ type: 'note', x: 0, y: 0, w: 280, h: 200, props: { content: 'hi' } })
    const { newMapIds } = simulatePaste(copyShapes([noteId]), 24)
    expect(newMapIds).toEqual([])
  })
})
