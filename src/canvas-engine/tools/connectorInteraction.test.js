import { describe, it, expect } from 'vitest'
import {
  snapPointToAngle,
  mergeLineStyle,
  LINE_STYLE_DEFAULTS,
  resolveDraggedEndpointSnap,
} from './connectorInteraction.js'
import { resolveConnectorTerminals } from '../utils/connectorGeometry.js'

describe('snapPointToAngle', () => {
  it('snaps to nearest 45° while preserving length', () => {
    const from = { x: 0, y: 0 }
    const to = { x: 100, y: 40 }
    const len = Math.hypot(to.x - from.x, to.y - from.y)
    const snapped = snapPointToAngle(from, to, 45)
    const angle = (Math.atan2(snapped.y - from.y, snapped.x - from.x) * 180) / Math.PI
    expect(Math.round(angle / 45) * 45).toBeCloseTo(angle, 0)
    expect(Math.hypot(snapped.x - from.x, snapped.y - from.y)).toBeCloseTo(len, 1)
  })

  it('returns original point when length is zero', () => {
    const from = { x: 10, y: 10 }
    const to = { x: 10, y: 10 }
    expect(snapPointToAngle(from, to)).toEqual(to)
  })
})

describe('mergeLineStyle', () => {
  it('defaults to 1px hairline stroke', () => {
    expect(mergeLineStyle({})).toEqual(LINE_STYLE_DEFAULTS)
    expect(mergeLineStyle({}).strokeWidth).toBe(1)
  })
})

describe('interior sticky anchors and human nudging', () => {
  const textShape = { id: 't1', type: 'text', x: 200, y: 100, w: 400, h: 300 }
  const noteShape = { id: 'n1', type: 'text', x: 660, y: 180, w: 140, h: 40 }

  it('moves interior-pinned endpoints with the target shape when the shape moves', () => {
    const binding = { shapeId: 't1', anchor: { rx: 0.65, ry: 0.3 } }
    const before = resolveConnectorTerminals({
      startBinding: { shapeId: 'n1' },
      endBinding: binding,
      startFallback: { x: 660, y: 200 },
      endFallback: { x: 460, y: 190 },
      shapesMap: { t1: textShape, n1: noteShape },
    })
    expect(before.endTerm.outer).toEqual({ x: 460, y: 190 })

    const movedText = { ...textShape, x: 300, y: 150 }
    const after = resolveConnectorTerminals({
      startBinding: { shapeId: 'n1' },
      endBinding: binding,
      startFallback: { x: 660, y: 200 },
      endFallback: { x: 460, y: 190 },
      shapesMap: { t1: movedText, n1: noteShape },
    })
    expect(after.endTerm.outer).toEqual({ x: 560, y: 240 })
  })

  it('lets a human nudge an interior pin 10px up smoothly without snapping back to whole-shape center', () => {
    const existing = { shapeId: 't1', anchor: { rx: 0.65, ry: 0.3 } }
    const nudged = resolveDraggedEndpointSnap(existing, textShape, { x: 660, y: 200 }, { x: 460, y: 180 }, 1)
    expect(nudged.whole).toBe(false)
    expect(nudged.binding).toEqual({ shapeId: 't1', anchor: { rx: 0.65, ry: 0.267 } })
    expect(nudged.point.x).toBeCloseTo(460, 0)
    expect(nudged.point.y).toBeCloseTo(180, 0)
  })

  it('snaps to an edge when an interior pin is dragged to the shape border', () => {
    const existing = { shapeId: 't1', anchor: { rx: 0.65, ry: 0.3 } }
    const nearRightEdge = resolveDraggedEndpointSnap(existing, textShape, { x: 660, y: 200 }, { x: 595, y: 180 }, 1)
    expect(nearRightEdge.binding.anchor?.side).toBe('e')
  })
})
