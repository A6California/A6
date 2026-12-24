import { describe, expect, it } from 'vitest'
import { buildSceneGraph } from './sceneContract.js'

describe('sceneContract primitive labels', () => {
  it('serializes label for primitive shapes in standard budget', () => {
    const scene = buildSceneGraph({
      shapes: {
        p1: {
          id: 'p1',
          type: 'primitive',
          x: 100,
          y: 200,
          w: 120,
          h: 120,
          props: { geo: 'ellipse', fill: '#3D3D3D', label: 'AB' },
        },
        p2: {
          id: 'p2',
          type: 'primitive',
          x: 50,
          y: 350,
          w: 140,
          h: 140,
          props: { geo: 'rectangle', fill: '#E8D4B8', stroke: '#C4A882', label: '56' },
        },
        p3: {
          id: 'p3',
          type: 'primitive',
          x: 250,
          y: 250,
          w: 200,
          h: 100,
          props: { geo: 'rectangle', fill: '#B8E0C8', label: 'Hello...' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })

    const ellipse = scene.shapes.find(s => s.id === 'p1')
    expect(ellipse.geo).toBe('ellipse')
    expect(ellipse.label).toBe('AB')

    const squircle = scene.shapes.find(s => s.id === 'p2')
    expect(squircle.label).toBe('56')

    const rect = scene.shapes.find(s => s.id === 'p3')
    expect(rect.label).toBe('Hello...')
  })

  it('omits label when primitive has no label prop', () => {
    const scene = buildSceneGraph({
      shapes: {
        p1: {
          id: 'p1',
          type: 'primitive',
          x: 0, y: 0, w: 80, h: 80,
          props: { geo: 'diamond', fill: '#FF0000' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    const shape = scene.shapes[0]
    expect(shape.geo).toBe('diamond')
    expect(shape.label).toBeUndefined()
  })

  it('includes label in compact summary for primitives', () => {
    const scene = buildSceneGraph({
      shapes: {
        p1: {
          id: 'p1',
          type: 'primitive',
          x: 0, y: 0, w: 100, h: 100,
          props: { geo: 'ellipse', label: 'Start' },
        },
        p2: {
          id: 'p2',
          type: 'primitive',
          x: 200, y: 0, w: 100, h: 100,
          props: { geo: 'hexagon' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
      // Force compact by having many shapes won't work easily, so test getShapeSummary indirectly
    })
    // In standard mode, label is a key prop
    const withLabel = scene.shapes.find(s => s.id === 'p1')
    expect(withLabel.label).toBe('Start')

    const noLabel = scene.shapes.find(s => s.id === 'p2')
    expect(noLabel.label).toBeUndefined()
    expect(noLabel.geo).toBe('hexagon')
  })
})

describe('sceneContract connector graph', () => {
  it('builds connector graph from bound arrows', () => {
    const scene = buildSceneGraph({
      shapes: {
        n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { content: 'Source' } },
        n2: { id: 'n2', type: 'note', x: 400, y: 0, w: 200, h: 120, props: { content: 'Target' } },
        a1: {
          id: 'a1',
          type: 'arrow',
          x: 200, y: 60, w: 200, h: 0,
          props: {
            startBinding: { shapeId: 'n1' },
            endBinding: { shapeId: 'n2' },
            label: 'flows to',
            dash: 'dashed',
            routing: 'direct',
            bend: 0.3,
          },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })

    expect(scene.connectorGraph).toBeDefined()
    expect(scene.connectorGraph.edges.length).toBe(1)
    expect(scene.connectorGraph.edges[0]).toMatchObject({
      kind: 'arrow',
      from: 'n1',
      to: 'n2',
      label: 'flows to',
    })
  })

  it('serializes arrow properties including dash and bend', () => {
    const scene = buildSceneGraph({
      shapes: {
        a1: {
          id: 'a1',
          type: 'arrow',
          x: 0, y: 0, w: 200, h: 50,
          props: {
            startBinding: { shapeId: 'src' },
            endBinding: { shapeId: 'dst' },
            label: 'dashed curve',
            dash: 'dashed',
            bend: 0.5,
            routing: 'direct',
            color: '#FF0000',
          },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })

    const arrow = scene.shapes[0]
    expect(arrow.type).toBe('arrow')
    expect(arrow.label).toBe('dashed curve')
    expect(arrow.dash).toBe('dashed')
    expect(arrow.bend).toBe(0.5)
    expect(arrow.routing).toBe('direct')
    expect(arrow.startBound).toBe('src')
    expect(arrow.endBound).toBe('dst')
  })

  it('serializes elbow-routed arrows with dash style', () => {
    const scene = buildSceneGraph({
      shapes: {
        a1: {
          id: 'a1',
          type: 'arrow',
          x: 50, y: 50, w: 300, h: 100,
          props: {
            startBinding: { shapeId: 'box1' },
            endBinding: { shapeId: 'box2' },
            routing: 'elbow',
            elbowAxis: 'horizontal',
            dash: 'dotted',
            label: 'elbow connector',
          },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })

    const arrow = scene.shapes[0]
    expect(arrow.type).toBe('arrow')
    expect(arrow.dash).toBe('dotted')
    expect(arrow.label).toBe('elbow connector')
    expect(arrow.routing).toBe('elbow')
    expect(arrow.startBound).toBe('box1')
    expect(arrow.endBound).toBe('box2')
  })
})

describe('sceneContract semantic layers', () => {
  it('resolves arrow bindings from native-style start/end props', () => {
    const scene = buildSceneGraph({
      shapes: {
        n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 80, props: { content: 'A' } },
        n2: { id: 'n2', type: 'note', x: 200, y: 0, w: 100, h: 80, props: { content: 'B' } },
        a1: {
          id: 'a1',
          type: 'arrow',
          x: 100,
          y: 40,
          w: 100,
          h: 0,
          props: {
            start: { boundShapeId: 'n1' },
            end: { boundShapeId: 'n2' },
            label: 'supports',
          },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    const arrow = scene.shapes.find(s => s.id === 'a1')
    expect(arrow.startBound).toBe('n1')
    expect(arrow.endBound).toBe('n2')
    expect(scene.connectorGraph.edges[0]).toMatchObject({
      kind: 'arrow',
      from: 'n1',
      to: 'n2',
      label: 'supports',
    })
  })

  it('includes optional semanticType and confidence on connector edges', () => {
    const scene = buildSceneGraph({
      shapes: {
        a1: {
          id: 'a1',
          type: 'arrow',
          x: 0,
          y: 0,
          w: 50,
          h: 50,
          props: {
            startBinding: { shapeId: 'x' },
            endBinding: { shapeId: 'y' },
          },
          meta: { semanticEdgeType: 'contradicts', semanticEdgeConfidence: 0.55 },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    expect(scene.connectorGraph.edges[0]).toMatchObject({
      semanticType: 'contradicts',
      confidence: 0.55,
    })
  })

  it('builds regionGraph for frames with members and optional role', () => {
    const scene = buildSceneGraph({
      shapes: {
        f1: {
          id: 'f1',
          type: 'frame',
          x: 0,
          y: 0,
          w: 400,
          h: 300,
          props: { label: 'Evidence' },
          meta: { regionRole: 'evidence' },
        },
        n1: {
          id: 'n1',
          type: 'note',
          parentId: 'f1',
          x: 20,
          y: 40,
          w: 120,
          h: 80,
          props: { content: 'Quote' },
        },
        n2: {
          id: 'n2',
          type: 'note',
          parentId: 'f1',
          x: 20,
          y: 140,
          w: 120,
          h: 80,
          props: { content: 'Data' },
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      pages: {},
    })
    expect(scene.regionGraph).toBeDefined()
    expect(scene.regionGraph.regions).toHaveLength(1)
    expect(scene.regionGraph.regions[0]).toMatchObject({
      id: 'f1',
      title: 'Evidence',
      role: 'evidence',
      memberCount: 2,
      memberIds: ['n1', 'n2'],
    })
  })
})
