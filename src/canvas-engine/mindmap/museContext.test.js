import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, pin, setCollapsed, AUTHOR_EM } from './graph.js'
import { buildMindmapContext } from './museContext.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

describe('buildMindmapContext', () => {
  it('returns a provenance-rich row set for each map', () => {
    const { mapId, rootId } = createMap({ label: 'Plan', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'Core' })
    createNode({ mapId, parentId: rootId, label: 'Idea', author: AUTHOR_EM, ghost: true })
    pin(a)

    const [ctx] = buildMindmapContext(shapes())
    expect(ctx.title).toBe('Plan')
    expect(ctx.nodeCount).toBe(3)
    expect(ctx.layout).toBe('tree')
    expect(ctx.direction).toBe('right')

    const core = ctx.rows.find(r => r.label === 'Core')
    expect(core.pinned).toBe(true)
    expect(core.depth).toBe(1)

    const suggestion = ctx.rows.find(r => r.label === 'Idea')
    expect(suggestion.author).toBe(AUTHOR_EM)
    expect(suggestion.ghost).toBe(true)
  })

  it('includes collapsed descendants (structure is truth, collapse is a view)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    setCollapsed(a, true)
    const [ctx] = buildMindmapContext(shapes())
    expect(ctx.rows.map(r => r.label)).toContain('A1')
    expect(ctx.rows.find(r => r.label === 'A').collapsed).toBe(true)
  })

  it('viewport-scopes: excludes maps with no node in view', () => {
    // Map near the origin
    const near = createMap({ label: 'Near', x: 100, y: 100 })
    createNode({ mapId: near.mapId, parentId: near.rootId, label: 'x' })
    // Map far away
    const far = createMap({ label: 'Far', x: 9000, y: 9000 })
    createNode({ mapId: far.mapId, parentId: far.rootId, label: 'y' })

    const viewport = { x: 0, y: 0, w: 1000, h: 1000 }
    const ctxs = buildMindmapContext(shapes(), { viewport })
    expect(ctxs.map(c => c.title)).toEqual(['Near'])
  })

  it('caps large maps and flags truncated', () => {
    const { mapId, rootId } = createMap({ label: 'Big' })
    for (let i = 0; i < 100; i++) createNode({ mapId, parentId: rootId, label: `n${i}` })
    const [ctx] = buildMindmapContext(shapes(), { maxNodesPerMap: 20 })
    expect(ctx.truncated).toBe(true)
    expect(ctx.rows).toHaveLength(20)
    expect(ctx.nodeCount).toBe(101)
  })

  it('returns [] when there are no maps', () => {
    useCanvasStore.getState().addShape({ type: 'note', x: 0, y: 0, w: 10, h: 10, props: {} })
    expect(buildMindmapContext(shapes())).toEqual([])
  })
})
