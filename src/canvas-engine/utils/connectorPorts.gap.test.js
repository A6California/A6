import { describe, it, expect } from 'vitest'
import { connectorGapPage, resolvePort } from './connectorPorts.js'
import { resolveConnectorTerminals } from './connectorGeometry.js'

describe('connector ends', () => {
  it('sit on the shape edge, with no gap at any zoom', () => {
    for (const zoom of [0.25, 1, 4]) expect(connectorGapPage(zoom)).toBe(0)
  })

  it('a bound end lands on the edge of the shape, not short of it', () => {
    const shape = { x: 100, y: 100, w: 200, h: 100 }
    const { edge, outer } = resolvePort(shape, { side: 'e', t: 0.5 }, { x: 600, y: 150 }, 1)
    expect(edge).toEqual({ x: 300, y: 150 })
    expect(outer).toEqual(edge)
  })

  it('honors optional anchor.gap for editorial breathing room off callout notes', () => {
    const shape = { x: 100, y: 100, w: 200, h: 100 }
    const east = resolvePort(shape, { side: 'e', t: 0.35, gap: 14 }, { x: 600, y: 135 }, 1)
    expect(east.edge).toEqual({ x: 300, y: 135 })
    expect(east.outer).toEqual({ x: 314, y: 135 })
    const west = resolvePort(shape, { side: 'w', t: 0.35, gap: 14 }, { x: 0, y: 135 }, 1)
    expect(west.outer).toEqual({ x: 86, y: 135 })
  })

  it('preserves measured phrase t and gap on end anchors and keeps gap on level anchors', () => {
    const note = { id: 'n1', x: 50, y: 200, w: 120, h: 40 }
    const para = { id: 'p1', x: 300, y: 100, w: 400, h: 300 }
    const { endTerm } = resolveConnectorTerminals({
      startBinding: { shapeId: 'n1', anchor: { side: 'e', t: 0.5, gap: 14 } },
      endBinding: { shapeId: 'p1', anchor: { side: 'w', t: 0.2, gap: 10 } },
      shapesMap: { n1: note, p1: para },
    })
    expect(endTerm.edge).toEqual({ x: 300, y: 160 })
    expect(endTerm.outer).toEqual({ x: 290, y: 160 })

    const leveled = resolveConnectorTerminals({
      startBinding: { shapeId: 'n1', anchor: { side: 'e', t: 0.5 } },
      endBinding: { shapeId: 'p1', anchor: { side: 'w', t: 0.2, level: true, gap: 10 } },
      shapesMap: { n1: note, p1: para },
    })
    expect(leveled.endTerm.edge).toEqual({ x: 300, y: 220 })
    expect(leveled.endTerm.outer).toEqual({ x: 290, y: 220 })
  })
})
