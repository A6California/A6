import { describe, expect, it } from 'vitest'
import { buildSceneGraph } from './sceneContract.js'
import { getTypeCatalog } from './shapeSemantics.js'

/**
 * Regression: mind-map nodes must be legible in the V2 scene graph.
 * Before this, mindnodes serialized as bare geometry (no label, no tree
 * structure) — Em reported "mindnode text isn't even showing in the
 * returned scene data" and could not verify or discuss the map.
 */

const mindnode = (id, label, mindmap) => ({
  id,
  type: 'mindnode',
  x: 700,
  y: 700,
  w: 168,
  h: 44,
  props: { content: label },
  meta: { mindmap },
})

const baseState = () => ({
  shapes: {
    root: mindnode('root', 'Pathways Demo — 30-min Showcase', {
      mapId: 'map-1', parentId: null, order: 0, author: 'human', ghost: false, collapsed: false,
    }),
    child: mindnode('child', 'Simplify the Workflow', {
      mapId: 'map-1', parentId: 'root', order: 1000, author: 'muse', ghost: true, collapsed: false,
    }),
  },
  camera: { x: 0, y: 0, zoom: 1 },
  pages: {},
})

describe('sceneContract mindnode serialization', () => {
  it('includes the label and tree structure in standard budget', () => {
    const scene = buildSceneGraph(baseState())

    const root = scene.shapes.find(s => s.id === 'root')
    expect(root.content).toBe('Pathways Demo — 30-min Showcase')
    expect(root.mapId).toBe('map-1')
    expect(root.mapRoot).toBe(true)

    const child = scene.shapes.find(s => s.id === 'child')
    expect(child.content).toBe('Simplify the Workflow')
    expect(child.parentNodeId).toBe('root')
    expect(child.author).toBe('muse')
    expect(child.ghost).toBe(true)
  })

  it('summarizes with the label in compact budget', () => {
    const scene = buildSceneGraph(baseState(), { budget: 'compact' })
    const root = scene.shapes.find(s => s.id === 'root')
    expect(root.summary).toContain('Pathways Demo')
  })

  it('describes the mindnode type in the type catalog', () => {
    const entry = getTypeCatalog().find(t => t.type === 'mindnode')
    expect(entry).toBeTruthy()
    expect(entry.keyProps).toContain('content')
  })
})
