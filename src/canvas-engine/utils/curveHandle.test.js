import { describe, it, expect } from 'vitest'
import { curveHandle } from './curveHandle'
import { buildCurvedPortPath, SIDE_NORMALS } from './connectorPorts'
import { edgePath } from '../rendering/mindEdgeGeometry'

const nums = d => d.match(/-?\d+(\.\d+)?/g).map(Number)

describe('curveHandle', () => {
  it('eases half the gap on a straight run, as before', () => {
    expect(curveHandle(200, 0, 24)).toBe(100)
  })

  it('sweeps rounder when the far end sits far to the side', () => {
    expect(curveHandle(100, 200, 24)).toBe(60)
  })

  it('never reaches past 3/4 of the gap, so close ends do not kink', () => {
    expect(curveHandle(40, 400, 24)).toBe(30)
  })

  it('falls back when the far end is behind', () => {
    expect(curveHandle(-30, 10, 48)).toBe(48)
  })
})

describe('close ends do not fold back', () => {
  it('mind edge: both handles stay between parent and child', () => {
    const parent = { x: 0, y: 0, w: 120, h: 36 }
    const child = { x: 136, y: 160, w: 100, h: 36 }
    const [x1, , c1x, , c2x, , x2] = nums(edgePath(parent, child, 'right'))
    expect(c1x).toBeLessThanOrEqual(x2)
    expect(c2x).toBeGreaterThanOrEqual(x1)
  })

  it('arrow between close sides: leads shrink and handles do not cross', () => {
    const e = SIDE_NORMALS.e
    const w = SIDE_NORMALS.w
    const start = { x: 0, y: 0 }
    const end = { x: 40, y: 160 }
    const out = buildCurvedPortPath(start, e, end, w, {
      startStub: { x: 24, y: 0 },
      endStub: { x: 16, y: 160 },
    })
    expect(out.startStub.x).toBeLessThan(out.endStub.x)
    expect(out.cpx).toBeLessThanOrEqual(out.endStub.x)
    expect(out.c2x).toBeGreaterThanOrEqual(out.startStub.x)
  })

  it('arrow with room keeps its full lead', () => {
    const out = buildCurvedPortPath({ x: 0, y: 0 }, SIDE_NORMALS.e, { x: 300, y: 80 }, SIDE_NORMALS.w, {
      startStub: { x: 24, y: 0 },
      endStub: { x: 276, y: 80 },
    })
    expect(out.startStub).toEqual({ x: 24, y: 0 })
    expect(out.endStub).toEqual({ x: 276, y: 80 })
  })
})
