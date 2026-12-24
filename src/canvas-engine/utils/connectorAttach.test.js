import { describe, expect, it } from 'vitest'
import { anchorFromCursor, pointFromAnchor } from './connectorPorts.js'
import { resolveConnectorTerminals, snapBindingToShape } from './connectorGeometry.js'

const box = { id: 'a', type: 'primitive', x: 0, y: 0, w: 200, h: 100, props: { geo: 'rectangle' } }

describe('anchorFromCursor', () => {
  it('binds to the whole shape when the pointer is deep inside', () => {
    expect(anchorFromCursor(box, { x: 100, y: 50 })).toBeNull()
    expect(anchorFromCursor(box, { x: 60, y: 40 })).toBeNull()
  })

  it('attaches at the pointer spot near an edge, not just the middle', () => {
    const a = anchorFromCursor(box, { x: 40, y: 4 })
    expect(a).toEqual({ side: 'n', t: 0.2 })
    const b = anchorFromCursor(box, { x: 210, y: 80 })
    expect(b.side).toBe('e')
    expect(b.t).toBeCloseTo(0.8, 3)
  })

  it('pulls to the middle of an edge within a few pixels', () => {
    expect(anchorFromCursor(box, { x: 106, y: -4 })).toEqual({ side: 'n', t: 0.5 })
    expect(anchorFromCursor(box, { x: 120, y: -4 }).t).toBeCloseTo(0.6, 3)
  })

  it('pulls level with the other end so the arrow runs straight', () => {
    const a = anchorFromCursor(box, { x: -4, y: 27 }, { otherPt: { x: -300, y: 30 } })
    expect(a).toEqual({ side: 'w', t: 0.3 })
  })

  it('keeps clear of the corners', () => {
    const a = anchorFromCursor(box, { x: -2, y: -2 })
    expect(a.t).toBeGreaterThan(0)
    expect(a.t).toBeLessThan(1)
  })

  it('scales the magnets with zoom', () => {
    // 6 page px off centre: inside the magnet at zoom 1, outside at zoom 4.
    expect(anchorFromCursor(box, { x: 106, y: -1 }, { zoom: 1 }).t).toBe(0.5)
    expect(anchorFromCursor(box, { x: 106, y: -1 }, { zoom: 4 }).t).toBeCloseTo(0.53, 3)
  })
})

describe('pointFromAnchor on outlines', () => {
  it('keeps rectangles on the bbox edge', () => {
    expect(pointFromAnchor(box, { side: 'n', t: 0.25 })).toEqual({ x: 50, y: 0 })
  })

  it('lands off-centre anchors on an ellipse outline', () => {
    const e = { ...box, props: { geo: 'ellipse' } }
    const p = pointFromAnchor(e, { side: 'n', t: 0.25 })
    const nx = (p.x - 100) / 100
    const ny = (p.y - 50) / 50
    expect(nx * nx + ny * ny).toBeCloseTo(1, 6)
    expect(pointFromAnchor(e, { side: 'n', t: 0.5 })).toEqual({ x: 100, y: 0 })
  })

  it('lands off-centre anchors on a diamond edge', () => {
    const d = { ...box, props: { geo: 'diamond' } }
    const p = pointFromAnchor(d, { side: 'e', t: 0.25 })
    // Upper-right edge: from (100,0) to (200,50) → y = (x - 100) / 2
    expect(p.y).toBeCloseTo((p.x - 100) / 2, 6)
    expect(p.x).toBeLessThan(200)
  })

  it('moves a triangle side anchor onto the slanted edge', () => {
    const t = { ...box, props: { geo: 'triangle' } }
    const p = pointFromAnchor(t, { side: 'w', t: 0.5 })
    expect(p.x).toBeCloseTo(50, 6)
    expect(p.y).toBeCloseTo(50, 6)
  })

  it('leaves non-primitive shapes on the bbox', () => {
    const note = { id: 'n', type: 'note', x: 0, y: 0, w: 200, h: 100 }
    expect(pointFromAnchor(note, { side: 'e', t: 0.2 })).toEqual({ x: 200, y: 20 })
  })
})

describe('outline-aware attach', () => {
  it('draws a trapezoid with no stored taper at 0.5, like the canvas', () => {
    const tz = { ...box, props: { geo: 'trapezoid' } }
    // Top edge runs from x=50 to x=150 at taper 0.5.
    const p = pointFromAnchor(tz, { side: 'n', t: 0.3 })
    expect(p.y).toBeCloseTo(0, 6)
    expect(p.x).toBeCloseTo(60, 6)
  })

  it('a drop on a diamond slant attaches there, not to the whole shape', () => {
    const d = { ...box, w: 280, h: 140, props: { geo: 'diamond' } }
    // Middle of the upper-left slant: (70, 35), well inside the bbox.
    const a = anchorFromCursor(d, { x: 70, y: 36 })
    expect(a).not.toBeNull()
    const p = pointFromAnchor(d, a)
    expect(Math.hypot(p.x - 70, p.y - 35)).toBeLessThan(3)
    // The centre still binds to the whole diamond.
    expect(anchorFromCursor(d, { x: 140, y: 70 })).toBeNull()
  })

  it('measures each magnet from the pointer, not from an earlier snap', () => {
    // Pointer at y=58: 8px off the middle (inside the 10px magnet). Level point
    // at y=44 sits 14px from the pointer (outside) but 6px from the middle, so
    // measuring from an already-snapped t would wrongly jump to it.
    const a = anchorFromCursor(box, { x: -2, y: 58 }, { otherPt: { x: -300, y: 44 } })
    expect(a.t).toBe(0.5)
  })
})

describe('snapBindingToShape', () => {
  it('stores no anchor for a whole-shape drop, so the side follows the other end', () => {
    const snap = snapBindingToShape(box, { x: 500, y: 50 }, { x: 100, y: 50 })
    expect(snap.whole).toBe(true)
    expect(snap.binding).toEqual({ shapeId: 'a' })
    expect(snap.port.anchor.side).toBe('e')

    const other = { id: 'b', type: 'primitive', x: 0, y: 400, w: 200, h: 100, props: {} }
    const shapesMap = { a: box, b: other }
    const { endTerm } = resolveConnectorTerminals({
      startBinding: { shapeId: 'b' },
      endBinding: snap.binding,
      shapesMap,
    })
    // The other end moved below → the arrow now enters the bottom side.
    expect(endTerm.anchor.side).toBe('s')
  })

  it('stores the edge spot for a drop near an edge', () => {
    const snap = snapBindingToShape(box, { x: 500, y: 50 }, { x: 40, y: -3 })
    expect(snap.whole).toBe(false)
    expect(snap.binding.anchor).toEqual({ side: 'n', t: 0.2 })
  })
})
