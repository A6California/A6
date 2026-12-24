// @vitest-environment jsdom
import { createElement, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import {
  arrowRouteAvoid,
  buildConnectorRoute,
  resolveArrowEndpoints,
  resolveArrowRoute,
} from '../src/canvas-engine/utils/connectorGeometry.js'
import { ArrowLayer } from '../src/canvas-engine/rendering/ArrowLayer.jsx'
import { ArrowShape } from '../src/canvas-engine/shapes/ArrowShape.jsx'
import { useStylePopoverLogic } from '../src/canvas-engine/rendering/useStylePopoverLogic.js'
import { StylePopoverA, selectLayoutTarget } from '../src/canvas-engine/rendering/StylePopoverA.jsx'
import {
  EMPTY_EDGES,
  MindEdgeLayer,
  selectMindEdges,
} from '../src/canvas-engine/rendering/MindEdgeLayer.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
}

function noteShape(id, x, y, extra = {}) {
  return {
    id,
    type: 'note',
    pageId: 'page-1',
    parentId: null,
    x,
    y,
    w: 160,
    h: 100,
    zIndex: 1,
    props: { content: id, color: '#FFD600', ...(extra.props || {}) },
    meta: extra.meta || {},
    ...extra,
  }
}

function elbowArrow(id, fromId, toId, extra = {}) {
  return {
    id,
    type: 'arrow',
    pageId: 'page-1',
    parentId: null,
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    zIndex: 2,
    props: {
      startX: 0,
      startY: 0,
      endX: 100,
      endY: 0,
      startBinding: { shapeId: fromId },
      endBinding: { shapeId: toId },
      routing: 'elbow',
      strokeWidth: 2,
      arrowheadEnd: 'arrow',
      ...(extra.props || {}),
    },
    meta: extra.meta || {},
  }
}

/**
 * Compute every arrow's route from a completely cloned shapes map whose shape
 * object identities are brand new, bypassing cross-frame reuse.
 */
function freshUncachedRoute(shapesMap, arrowId) {
  const freshMap = {}
  for (const [id, s] of Object.entries(shapesMap)) {
    freshMap[id] = {
      ...s,
      props: s.props ? { ...s.props } : undefined,
      meta: s.meta ? { ...s.meta } : undefined,
    }
  }
  const shape = freshMap[arrowId]
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, freshMap, 1)
  const avoid = arrowRouteAvoid(shape, freshMap, { startTerm, endTerm, zoom: 1 })
  const geom = buildConnectorRoute(startTerm, endTerm, {
    bend: shape.props?.bend ?? 0,
    routing: shape.props?.routing ?? 'direct',
    strokeWidth: shape.props?.strokeWidth ?? 4,
    zoom: 1,
    avoid,
  })
  return { startTerm, endTerm, geom }
}

function settledPointsFor(shapesMap, arrowId) {
  const shape = shapesMap[arrowId]
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, shapesMap, 1)
  return arrowRouteAvoid(shape, shapesMap, { startTerm, endTerm, zoom: 1 })?.settled?.() ?? null
}

function buildMixedArrowBoard() {
  const shapes = {}
  for (let i = 0; i < 8; i += 1) {
    shapes[`n${i}`] = noteShape(`n${i}`, i * 320, 100)
  }
  // Distant note far outside REACH (640px) of early arrows
  shapes.farNote = noteShape('farNote', 4000, 3000)
  // Obstacle parked near n0..n2 initially out of the direct line
  shapes.blocker = noteShape('blocker', 320, 360)

  for (let i = 0; i < 7; i += 1) {
    shapes[`a${i}`] = elbowArrow(`a${i}`, `n${i}`, `n${i + 1}`)
  }
  // Loop-back arrow spanning n3 -> n0 so it detours around n1 and n2
  shapes.loop = elbowArrow('loop', 'n3', 'n0')
  return shapes
}

function mountElement(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  return {
    host,
    rerender(nextEl) {
      act(() => {
        root.render(nextEl)
      })
    },
    unmount() {
      act(() => {
        root.unmount()
      })
      host.remove()
    },
  }
}

describe('incremental elbow-arrow route cache and ArrowLayer memoization', () => {
  it('reuses settled points and resolvedRoute refs when dragging an unrelated distant note', () => {
    const shapes0 = buildMixedArrowBoard()
    const route0 = {}
    const settled0 = {}
    for (const id of ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'loop']) {
      route0[id] = resolveArrowRoute(shapes0[id], shapes0, 1)
      settled0[id] = settledPointsFor(shapes0, id)
    }

    const shapes1 = {
      ...shapes0,
      farNote: { ...shapes0.farNote, x: 4045, y: 3025 },
    }
    const ids = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'loop']
    const nextRoutes = {}
    const nextSettled = {}
    for (const id of ids) {
      nextRoutes[id] = resolveArrowRoute(shapes1[id], shapes1, 1)
      nextSettled[id] = settledPointsFor(shapes1, id)
    }
    for (const id of ids) {
      expect(nextRoutes[id]).toBe(route0[id])
      expect(nextSettled[id]).toBe(settled0[id])
      const fresh = freshUncachedRoute(shapes1, id)
      expect(nextRoutes[id].geom.points).toEqual(fresh.geom.points)
      expect(nextRoutes[id].geom.d).toBe(fresh.geom.d)
    }
  })

  it('invalidates bound and nearby arrows when dragging n0 while preserving distant arrows', () => {
    const shapes0 = buildMixedArrowBoard()
    const initialRoutes = Object.fromEntries(
      ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'loop'].map(id => [id, resolveArrowRoute(shapes0[id], shapes0, 1)]),
    )

    const shapes1 = {
      ...shapes0,
      n0: { ...shapes0.n0, x: 20, y: 260 },
    }

    const rA0 = resolveArrowRoute(shapes1.a0, shapes1, 1)
    const rLoop = resolveArrowRoute(shapes1.loop, shapes1, 1)
    const distant = Object.fromEntries(['a4', 'a5', 'a6'].map(id => [id, resolveArrowRoute(shapes1[id], shapes1, 1)]))

    expect(rA0).not.toBe(initialRoutes.a0)
    expect(rA0.geom.points).toEqual(freshUncachedRoute(shapes1, 'a0').geom.points)
    expect(rLoop.geom.points).toEqual(freshUncachedRoute(shapes1, 'loop').geom.points)

    // Distant arrows beyond n0 + REACH remain identical by reference
    for (const id of ['a4', 'a5', 'a6']) {
      expect(distant[id]).toBe(initialRoutes[id])
      expect(distant[id].geom.points).toEqual(freshUncachedRoute(shapes1, id).geom.points)
    }
  })

  it('invalidates and reroutes when an obstacle slides into an arrow path', () => {
    const shapes0 = {
      b0: noteShape('b0', 0, 100),
      b1: noteShape('b1', 600, 100),
      obs: noteShape('obs', 300, 420),
      a0: elbowArrow('a0', 'b0', 'b1'),
    }
    const before = resolveArrowRoute(shapes0.a0, shapes0, 1)

    const shapes1 = {
      ...shapes0,
      obs: { ...shapes0.obs, x: 300, y: 100 },
    }
    const after = resolveArrowRoute(shapes1.a0, shapes1, 1)
    const fresh = freshUncachedRoute(shapes1, 'a0')
    expect(after).not.toBe(before)
    expect(after.geom.points).toEqual(fresh.geom.points)
    expect(after.geom.d).toBe(fresh.geom.d)
  })

  it('invalidates an earlier endpoint-sharing arrow when the later arrow moves its other end', () => {
    const shapes0 = {
      b0: noteShape('b0', 0, 100),
      b1: noteShape('b1', 300, 100),
      b2: noteShape('b2', 600, 100),
      // Both share b1; moving b2 moves a1's port on b1's east/north/south side
      a0: elbowArrow('a0', 'b0', 'b1'),
      a1: elbowArrow('a1', 'b2', 'b1'),
    }
    const beforeA0 = resolveArrowRoute(shapes0.a0, shapes0, 1)
    expect(beforeA0.geom.points.length).toBeGreaterThanOrEqual(2)

    // Move b2 above b1 so a1's planned port on b1 changes side/spot
    const shapes1 = {
      ...shapes0,
      b2: { ...shapes0.b2, x: 300, y: -120 },
    }
    const afterA0 = resolveArrowRoute(shapes1.a0, shapes1, 1)
    const afterA1 = resolveArrowRoute(shapes1.a1, shapes1, 1)
    expect(afterA0.geom.points).toEqual(freshUncachedRoute(shapes1, 'a0').geom.points)
    expect(afterA1.geom.points).toEqual(freshUncachedRoute(shapes1, 'a1').geom.points)
  })

  it('propagates transitive invalidation when an earlier arrow changes route and breaks cascade when unchanged', () => {
    const shapes0 = {
      s0: noteShape('s0', 0, 100),
      s1: noteShape('s1', 320, 100),
      s2: noteShape('s2', 320, 260),
      s3: noteShape('s3', 0, 260),
      s4: noteShape('s4', 2500, 2500),
      s5: noteShape('s5', 2800, 2500),
      a0: elbowArrow('a0', 's0', 's1'),
      a1: elbowArrow('a1', 's3', 's2'),
      a2: elbowArrow('a2', 's4', 's5'),
    }
    const r0Before = resolveArrowRoute(shapes0.a0, shapes0, 1)
    const r1Before = resolveArrowRoute(shapes0.a1, shapes0, 1)
    const r2Before = resolveArrowRoute(shapes0.a2, shapes0, 1)

    // Move s0 down near a1's path so a0 reroutes into a1's area
    const shapes1 = {
      ...shapes0,
      s0: { ...shapes0.s0, x: 0, y: 260 },
    }
    const r0After = resolveArrowRoute(shapes1.a0, shapes1, 1)
    const r1After = resolveArrowRoute(shapes1.a1, shapes1, 1)
    const r2After = resolveArrowRoute(shapes1.a2, shapes1, 1)

    expect(r0After).not.toBe(r0Before)
    expect(r0After.geom.points).toEqual(freshUncachedRoute(shapes1, 'a0').geom.points)
    expect(r1After.geom.points).toEqual(freshUncachedRoute(shapes1, 'a1').geom.points)
    expect(r2After).toBe(r2Before)
    // Verify a1 matched fresh even if rerouted
    expect(r1Before.geom.points.length).toBeGreaterThanOrEqual(2)
  })

  it('ArrowLayer keeps unaffected ArrowShape path untouched and ArrowShape shapesMap fallback still works', () => {
    const shapes0 = {
      n0: noteShape('n0', 50, 50),
      n1: noteShape('n1', 300, 50),
      n2: noteShape('n2', 50, 900),
      n3: noteShape('n3', 300, 900),
      a0: elbowArrow('a0', 'n0', 'n1'),
      a1: elbowArrow('a1', 'n2', 'n3'),
    }
    const arrows0 = [shapes0.a0, shapes0.a1]
    const selectedIds = new Set()
    const camera = { x: 0, y: 0, z: 1 }

    const mounted = mountElement(
      createElement(ArrowLayer, {
        arrows: arrows0,
        selectedIds,
        camera,
        shapesMap: shapes0,
      }),
    )

    const getPathD = (id) => mounted.host.querySelector(`.nce-arrow[data-id="${id}"] path`)?.getAttribute('d')
    const d0Before = getPathD('a0')
    const d1Before = getPathD('a1')
    expect(d0Before).toBeTruthy()
    expect(d1Before).toBeTruthy()

    const shapes1 = {
      ...shapes0,
      n0: { ...shapes0.n0, x: 70, y: 90 },
    }
    mounted.rerender(
      createElement(ArrowLayer, {
        arrows: [shapes1.a0, shapes1.a1],
        selectedIds,
        camera,
        shapesMap: shapes1,
      }),
    )

    expect(getPathD('a0')).not.toBe(d0Before)
    expect(getPathD('a1')).toBe(d1Before)
    mounted.unmount()

    // Direct unit usage of <ArrowShape shapesMap={...} /> without resolvedRoute prop
    const fallbackMount = mountElement(
      createElement(
        'svg',
        null,
        createElement(ArrowShape, {
          shape: shapes1.a0,
          selected: false,
          shapesMap: shapes1,
          zoom: 1,
        }),
      ),
    )
    const fallbackD = fallbackMount.host.querySelector('.nce-arrow[data-id="a0"] path')?.getAttribute('d')
    expect(fallbackD).toBeTruthy()
    expect(fallbackD).toContain('M ')
    fallbackMount.unmount()
  })
})

describe('useStylePopoverLogic and StylePopoverA LayoutSection zero-drag renders', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })

  afterEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })

  it('does not re-render useStylePopoverLogic during position drag and preserves live applyColor', () => {
    act(() => {
      const s = useCanvasStore.getState()
      s.setCurrentTool('select')
      s.addShape({
        id: 'drag-note',
        type: 'note',
        x: 100,
        y: 100,
        w: 180,
        h: 120,
        props: { content: 'Drag me', color: '#FFD600' },
      })
      s.setSelection(['drag-note'])
    })

    let renderCount = 0
    let latestLogic = null
    function Harness() {
      renderCount += 1
      latestLogic = useStylePopoverLogic()
      return null
    }

    const mounted = mountElement(createElement(Harness))
    const countAfterMount = renderCount
    expect(latestLogic.resolvedActiveColor).toBe('#FFD600')

    // Drag across 10 x/y ticks — props ref stays identical, so 0 extra renders
    act(() => {
      for (let i = 1; i <= 10; i += 1) {
        useCanvasStore.getState().updateShape('drag-note', { x: 100 + i * 10, y: 100 + i * 5 })
      }
    })
    expect(renderCount).toBe(countAfterMount)

    // Calling applyColor after drag updates color while keeping the dragged position
    act(() => {
      latestLogic.applyColor('#00AA88')
    })
    const moved = useCanvasStore.getState().shapes['drag-note']
    expect(moved.x).toBe(200)
    expect(moved.y).toBe(150)
    expect(moved.props.color).toBe('#00AA88')
    expect(renderCount).toBeGreaterThan(countAfterMount)
    expect(latestLogic.resolvedActiveColor).toBe('#00AA88')

    mounted.unmount()
  })

  it('LayoutSection returns null for dragged notes and keeps stable target ref for dragged layout frames', () => {
    act(() => {
      const s = useCanvasStore.getState()
      s.setCurrentTool('select')
      s.addShape({
        id: 'plain-note',
        type: 'note',
        x: 50,
        y: 50,
        w: 160,
        h: 100,
        props: { content: 'Note', color: '#FFD600' },
      })
      s.addShape({
        id: 'grid-frame',
        type: 'frame',
        x: 400,
        y: 100,
        w: 500,
        h: 400,
        props: { label: 'Grid', background: '#FFFFFF', layout: { mode: 'grid', columns: 2, gap: 16, padding: 24 } },
      })
      s.setSelection(['plain-note'])
    })

    expect(selectLayoutTarget(useCanvasStore.getState())).toBeNull()
    const popoverMount = mountElement(
      createElement(StylePopoverA, { anchorRef: { current: null }, onClose: () => {} }),
    )
    expect(popoverMount.host.querySelector('[data-testid="layout-section"]')).toBeNull()

    // Select the grid frame — LayoutSection renders and target ref stays stable across drags
    act(() => {
      useCanvasStore.getState().setSelection(['grid-frame'])
    })
    expect(popoverMount.host.querySelector('[data-testid="layout-section"]')).not.toBeNull()

    const targetBefore = selectLayoutTarget(useCanvasStore.getState())
    expect(targetBefore).not.toBeNull()

    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        useCanvasStore.getState().updateShape('grid-frame', { x: 400 + i * 12, y: 100 + i * 8 })
      }
    })
    const targetAfterDrag = selectLayoutTarget(useCanvasStore.getState())
    expect(targetAfterDrag).toBe(targetBefore)

    // Changing layout props produces a new target with updated columns
    act(() => {
      const frame = useCanvasStore.getState().shapes['grid-frame']
      useCanvasStore.getState().updateShape('grid-frame', {
        props: { ...frame.props, layout: { ...frame.props.layout, columns: 4 } },
      })
    })
    const targetAfterEdit = selectLayoutTarget(useCanvasStore.getState())
    expect(targetAfterEdit).not.toBe(targetBefore)
    expect(targetAfterEdit.layout.columns).toBe(4)

    popoverMount.unmount()
  })
})

describe('MindEdgeLayer fast path and selectMindEdges stability', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  afterEach(() => {
    useCanvasStore.getState().reset()
  })

  it('returns EMPTY_EDGES on non-mindmap boards even as notes move', () => {
    act(() => {
      useCanvasStore.getState().addShape({
        id: 'n1',
        type: 'note',
        x: 10,
        y: 20,
        w: 160,
        h: 100,
        props: { content: 'Regular note' },
      })
    })
    const e0 = selectMindEdges(useCanvasStore.getState())
    expect(e0).toBe(EMPTY_EDGES)

    act(() => {
      useCanvasStore.getState().updateShape('n1', { x: 200, y: 180 })
    })
    expect(selectMindEdges(useCanvasStore.getState())).toBe(EMPTY_EDGES)
  })

  it('skips recomputing mind edges on unrelated note drag and reacts to mindnode/tree-arrow changes', () => {
    act(() => {
      const s = useCanvasStore.getState()
      s.addShape({
        id: 'mm-root',
        type: 'mindnode',
        x: 100,
        y: 200,
        w: 160,
        h: 48,
        props: { content: 'Root' },
        meta: { mindmap: { mapId: 'map-1', parentId: null, order: 0 } },
      })
      s.addShape({
        id: 'mm-child',
        type: 'mindnode',
        x: 340,
        y: 200,
        w: 160,
        h: 48,
        props: { content: 'Child' },
        meta: { mindmap: { mapId: 'map-1', parentId: 'mm-root', order: 0 } },
      })
      s.addShape({
        id: 'other-note',
        type: 'note',
        x: 800,
        y: 400,
        w: 180,
        h: 120,
        props: { content: 'Unrelated' },
      })
    })

    let mindEdgeRenderCount = 0
    function ProbeWrapper() {
      const [, setTick] = useState(0)
      mindEdgeRenderCount += 1
      return createElement(
        'div',
        { 'data-renders': mindEdgeRenderCount, onClick: () => setTick(t => t + 1) },
        createElement(MindEdgeLayer),
      )
    }

    const mounted = mountElement(createElement(ProbeWrapper))
    const pathEl = () => mounted.host.querySelector('path.nce-mindedge')
    const initialPath = pathEl()?.getAttribute('d')
    expect(initialPath).toBeTruthy()

    const edgesBefore = selectMindEdges(useCanvasStore.getState())
    expect(edgesBefore).toHaveLength(1)

    // Dragging an unrelated note preserves exact edges array reference
    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        useCanvasStore.getState().updateShape('other-note', { x: 800 + i * 20, y: 400 + i * 10 })
      }
    })
    expect(selectMindEdges(useCanvasStore.getState())).toBe(edgesBefore)
    expect(pathEl()?.getAttribute('d')).toBe(initialPath)

    // Dragging a mindnode updates the edge path
    act(() => {
      useCanvasStore.getState().updateShape('mm-child', { x: 420, y: 310 })
    })
    const edgesAfterNodeMove = selectMindEdges(useCanvasStore.getState())
    expect(edgesAfterNodeMove).not.toBe(edgesBefore)
    expect(pathEl()?.getAttribute('d')).not.toBe(initialPath)

    // Adding a Flow tree arrow (`meta.mindEdge`) hides the projected edge; removing restores it
    act(() => {
      useCanvasStore.getState().addShape({
        id: 'flow-edge-arrow',
        type: 'arrow',
        x: 0,
        y: 0,
        w: 100,
        h: 40,
        props: {
          startX: 0,
          startY: 0,
          endX: 100,
          endY: 0,
          startBinding: { shapeId: 'mm-root' },
          endBinding: { shapeId: 'mm-child' },
          routing: 'curved',
        },
        meta: { mindEdge: { mapId: 'map-1', childId: 'mm-child' } },
      })
    })
    expect(selectMindEdges(useCanvasStore.getState())).toBe(EMPTY_EDGES)
    expect(mounted.host.querySelector('.nce-mindedge-layer')).toBeNull()

    act(() => {
      useCanvasStore.getState().deleteShape('flow-edge-arrow')
    })
    expect(selectMindEdges(useCanvasStore.getState())).toHaveLength(1)
    expect(pathEl()).not.toBeNull()

    mounted.unmount()
  })
})
