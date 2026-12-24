import { describe, expect, it } from 'vitest'
import { connectorHandleHitRadius, connectorHandlePickStroke, connectorHitSlop, hitConnectorStroke } from './connectorHit.js'
import { unbindArrowInPlace } from './connectorGeometry.js'

describe('hitConnectorStroke', () => {
  const shapes = {
    note: { id: 'note', type: 'note', pageId: 'p', x: 0, y: 0, w: 200, h: 80, zIndex: 2 },
    line: {
      id: 'line',
      type: 'line',
      pageId: 'p',
      x: 40,
      y: 200,
      w: 160,
      h: 8,
      zIndex: 3,
      props: { points: [{ x: 0, y: 4 }, { x: 160, y: 4 }], strokeWidth: 1 },
    },
  }

  it('grabs a 1px line a short distance off the ink', () => {
    const hit = hitConnectorStroke(shapes, 'p', 100, 200 + 4 + 10, 1)
    expect(hit?.id).toBe('line')
    expect(connectorHitSlop(1)).toBeGreaterThanOrEqual(12)
  })

  it('does not steal a click far from the stroke', () => {
    const hit = hitConnectorStroke(shapes, 'p', 100, 40, 1)
    expect(hit).toBeNull()
  })
})

describe('selected connector handle size', () => {
  it('stays within a few screen pixels at zoom 0.57', () => {
    const z = 0.57
    const screen = connectorHandleHitRadius(z) * z
    expect(screen).toBeGreaterThanOrEqual(6)
    expect(screen).toBeLessThanOrEqual(10)
  })

  it('does not grow into a neighboring note as you zoom out', () => {
    for (const z of [0.25, 0.57, 1, 2]) {
      expect(connectorHandleHitRadius(z) * z).toBeLessThanOrEqual(10)
      expect(connectorHandlePickStroke(z, 2) * z).toBeLessThanOrEqual(16)
    }
  })
})

describe('unbindArrowInPlace', () => {
  it('keeps the visible ends and clears shape bindings', () => {
    const noteA = { id: 'a', type: 'note', x: 0, y: 0, w: 100, h: 80 }
    const noteB = { id: 'b', type: 'note', x: 300, y: 0, w: 100, h: 80 }
    const arrow = {
      id: 'arr',
      type: 'arrow',
      x: 10,
      y: 10,
      w: 200,
      h: 20,
      props: {
        startX: 0,
        startY: 0,
        endX: 180,
        endY: 0,
        startBinding: { shapeId: 'a' },
        endBinding: { shapeId: 'b' },
        routing: 'direct',
      },
    }
    const shapes = { a: noteA, b: noteB, arr: arrow }
    const patch = unbindArrowInPlace(arrow, shapes)
    expect(patch.props.startBinding).toBeUndefined()
    expect(patch.props.endBinding).toBeUndefined()
    expect(Number.isFinite(patch.props.startX)).toBe(true)
    expect(Number.isFinite(patch.props.endX)).toBe(true)
    expect(Math.abs((arrow.x + patch.props.endX) - (arrow.x + patch.props.startX))).toBeGreaterThan(20)
  })
})

describe('hitConnectorStroke on curves', () => {
  it('follows the real curve, not a chord through the middle', () => {
    const shapes = {
      a: { id: 'a', type: 'note', pageId: 'p', x: 0, y: 0, w: 100, h: 40 },
      b: { id: 'b', type: 'note', pageId: 'p', x: 600, y: 0, w: 100, h: 40 },
      arrow: {
        id: 'arrow', type: 'arrow', pageId: 'p', x: 0, y: 0, w: 700, h: 40,
        props: {
          startX: 650, startY: 40, endX: 50, endY: 40, routing: 'curved', strokeWidth: 1.5,
          startBinding: { shapeId: 'b', anchor: { side: 's', t: 0.5 } },
          endBinding: { shapeId: 'a', anchor: { side: 's', t: 0.5 } },
        },
      },
    }
    // The loop dips well below both notes; a point just under the notes,
    // halfway across, is far from the ink.
    expect(hitConnectorStroke(shapes, 'p', 350, 60, 1)).toBeNull()
  })
})
