import { describe, expect, it } from 'vitest'
import { arrowRouteAvoid, buildConnectorRoute, resolveArrowEndpoints } from './connectorGeometry'
import { segmentCrossesRect, sharedLength, simplifyPolyline } from './elbowAvoid'

const box = (id, x, y) => ({ id, type: 'primitive', x, y, w: 260, h: 105, props: { geo: 'rectangle' } })
const arrow = (id, from, to, extra = {}) => ({
  id, type: 'arrow', x: 0, y: 0,
  props: { startX: 0, startY: 0, endX: 0, endY: 0, startBinding: { shapeId: from }, endBinding: { shapeId: to }, routing: 'elbow', ...extra },
})

function routeOf(shapes, id) {
  const shape = shapes[id]
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, shapes, 1)
  return buildConnectorRoute(startTerm, endTerm, { routing: 'elbow', strokeWidth: 2, avoid: arrowRouteAvoid(shape, shapes, { startTerm, endTerm, zoom: 1 }) })
}

const legs = (points) => points.slice(1).map((p, i) => [points[i], p])
const crossesAny = (points, rects) => rects.some((r) => legs(points).some(([a, b]) => segmentCrossesRect(a, b, r)))

// Test run 2026-11-22: six boxes in a 3×2 grid, 40px apart, made in reading order;
// the loop-back from box 6 (bottom right) to box 1 ran through box 2 and along 1→2.
function grid() {
  const shapes = {
    b1: box('b1', 0, 0), b2: box('b2', 300, 0), b3: box('b3', 600, 0),
    b4: box('b4', 0, 145), b5: box('b5', 300, 145), b6: box('b6', 600, 145),
  }
  shapes.a12 = arrow('a12', 'b1', 'b2')
  shapes.a23 = arrow('a23', 'b2', 'b3')
  shapes.a34 = arrow('a34', 'b3', 'b4')
  shapes.a45 = arrow('a45', 'b4', 'b5')
  shapes.a56 = arrow('a56', 'b5', 'b6')
  shapes.a61 = arrow('a61', 'b6', 'b1', { label: 'Refine and repeat' })
  return shapes
}

describe('elbow routes around other shapes', () => {
  it('a loop-back goes around the boxes between its ends, not through them', () => {
    const shapes = grid()
    const route = routeOf(shapes, 'a61')
    const others = ['b2', 'b3', 'b4', 'b5'].map((id) => shapes[id])
    expect(crossesAny(route.points, others)).toBe(false)
    expect(crossesAny(route.points, [shapes.b1, shapes.b6])).toBe(false)
  })

  it('does not run along another arrow\'s line', () => {
    const shapes = grid()
    const route = routeOf(shapes, 'a61')
    for (const id of ['a12', 'a45', 'a56']) {
      const other = routeOf(shapes, id).points
      let shared = 0
      for (const [a, b] of legs(route.points)) for (const [c, d] of legs(other)) shared += sharedLength(a, b, c, d)
      expect(shared, id).toBeLessThanOrEqual(8)
    }
  })

  it('keeps its label off the boxes', () => {
    const shapes = grid()
    const { mid } = routeOf(shapes, 'a61')
    const inside = Object.values(shapes).filter((s) => s.type === 'primitive')
      .some((r) => mid.x > r.x && mid.x < r.x + r.w && mid.y > r.y && mid.y < r.y + r.h)
    expect(inside).toBe(false)
  })

  it('leaves a clear route as it was', () => {
    const shapes = grid()
    const { startTerm, endTerm } = resolveArrowEndpoints(shapes.a12, shapes, 1)
    const plain = buildConnectorRoute(startTerm, endTerm, { routing: 'elbow', strokeWidth: 2 })
    expect(routeOf(shapes, 'a12').points).toEqual(plain.points)
  })

  it('keeps a pinned end on its side', () => {
    const shapes = grid()
    shapes.a61.props.endBinding = { shapeId: 'b1', anchor: { side: 'e', t: 0.5 } }
    const route = routeOf(shapes, 'a61')
    const last = route.points[route.points.length - 1]
    expect(last.x).toBe(shapes.b1.x + shapes.b1.w)
  })

  it('does not treat the frame an arrow lives in as in its way', () => {
    const shapes = { frame: { id: 'frame', type: 'primitive', x: -100, y: -100, w: 1200, h: 500 }, ...grid() }
    expect(crossesAny(routeOf(shapes, 'a61').points, ['b2', 'b3', 'b4', 'b5'].map((id) => shapes[id]))).toBe(false)
  })
})

describe('elbowAvoid helpers', () => {
  it('segmentCrossesRect ignores a leg on the edge', () => {
    const r = { x: 0, y: 0, w: 100, h: 100 }
    expect(segmentCrossesRect({ x: -10, y: 50 }, { x: 110, y: 50 }, r)).toBe(true)
    expect(segmentCrossesRect({ x: 100, y: 50 }, { x: 200, y: 50 }, r)).toBe(false)
    expect(segmentCrossesRect({ x: -10, y: 0 }, { x: 110, y: 0 }, r)).toBe(false)
  })

  it('sharedLength measures collinear overlap only', () => {
    expect(sharedLength({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 1 }, { x: 200, y: 1 })).toBe(50)
    expect(sharedLength({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -50 }, { x: 50, y: 50 })).toBe(0)
  })

  it('simplifyPolyline drops repeats and straight-run middles', () => {
    expect(simplifyPolyline([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 5 }]))
      .toEqual([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 5 }])
  })
})

describe('short elbow paths', () => {
  it('give a midpoint, so a straight route around shapes can carry a label', async () => {
    const { filletedPolylinePathD } = await import('./connectorPorts.js')
    expect(filletedPolylinePathD([{ x: 0, y: 0 }, { x: 100, y: 0 }]).mid).toEqual({ x: 50, y: 0 })
    expect(filletedPolylinePathD([{ x: 4, y: 6 }]).mid).toEqual({ x: 4, y: 6 })
    expect(filletedPolylinePathD([]).mid).toEqual({ x: 0, y: 0 })
  })
})
