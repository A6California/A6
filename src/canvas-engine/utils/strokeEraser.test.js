import { describe, it, expect } from 'vitest'
import {
  splitPointsIntoRuns,
  filterPointsOutsideEraser,
  pixelEraseDrawShape,
  drawShapesInEraserBounds,
  eraserRadiusFromSize,
  pointToSegmentDistSq,
  interpolateEraserSegment,
} from './strokeEraser.js'

describe('strokeEraser', () => {
  it('splitPointsIntoRuns splits on large gaps', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 50, y: 0 },
      { x: 51, y: 0 },
    ]
    const runs = splitPointsIntoRuns(pts, 8)
    expect(runs).toHaveLength(2)
    expect(runs[0]).toHaveLength(2)
    expect(runs[1]).toHaveLength(2)
  })

  it('filterPointsOutsideEraser removes points inside circle', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]
    const out = filterPointsOutsideEraser(pts, 0, 0, 10, 0, 5)
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ x: 0, y: 0 })
    expect(out[1]).toEqual({ x: 20, y: 0 })
  })

  it('pixelEraseDrawShape deletes when fully erased', () => {
    const shape = {
      id: 'a',
      type: 'draw',
      x: 0,
      y: 0,
      w: 100,
      h: 10,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 25, y: 5 }],
        tool: 'draw',
        color: '#000',
      },
    }
    const result = pixelEraseDrawShape(shape, 15, 5, 20)
    expect(result.delete).toBe(true)
  })

  it('pixelEraseDrawShape splits stroke when middle erased', () => {
    const shape = {
      id: 'b',
      type: 'draw',
      x: 0,
      y: 0,
      w: 100,
      h: 10,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [
          { x: 0, y: 5 },
          { x: 4, y: 5 },
          { x: 8, y: 5 },
          { x: 24, y: 5 },
          { x: 28, y: 5 },
          { x: 32, y: 5 },
        ],
        tool: 'draw',
        color: '#000',
      },
    }
    const result = pixelEraseDrawShape(shape, 16, 5, 20)
    expect(result.replace).toBeDefined()
    expect(result.replace.length).toBeGreaterThanOrEqual(1)
    expect(result.deleteId).toBe('b')
  })

  it('pixel erase gesture tracks only original shapes for undo (not fragments)', () => {
    const original = {
      id: 'stroke-1',
      type: 'draw',
      x: 0,
      y: 0,
      w: 100,
      h: 10,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [
          { x: 0, y: 5 },
          { x: 10, y: 5 },
          { x: 20, y: 5 },
          { x: 40, y: 5 },
          { x: 50, y: 5 },
          { x: 60, y: 5 },
        ],
        tool: 'draw',
        color: '#000',
      },
    }

    const pixelBefore = new Map()
    const pixelCreatedIds = new Set()
    const pixelAddedIds = []

    const applyErase = (shape, eraserX, eraserY, radius) => {
      const result = pixelEraseDrawShape(shape, eraserX, eraserY, radius)
      if (result.unchanged) return shape
      if (!pixelBefore.has(shape.id) && !pixelCreatedIds.has(shape.id)) {
        pixelBefore.set(shape.id, {
          ...shape,
          props: { ...shape.props, points: shape.props.points.map((p) => ({ ...p })) },
        })
      }
      if (result.delete) return null
      const replacements = result.replace.map((rep, idx) => ({
        ...rep,
        id: `${shape.id}-frag-${pixelAddedIds.length + idx}`,
      }))
      for (const rep of replacements) {
        pixelAddedIds.push(rep.id)
        pixelCreatedIds.add(rep.id)
      }
      return replacements
    }

    let shapes = [original]
    let next = applyErase(shapes[0], 15, 5, 16)
    shapes = next ?? []
    next = shapes.length ? applyErase(shapes[0], 45, 5, 16) : null
    if (next) shapes = next

    expect([...pixelBefore.keys()]).toEqual(['stroke-1'])
    expect(pixelBefore.size).toBe(1)
    expect(pixelBefore.get('stroke-1').props.points).toHaveLength(6)
  })

  it('drawShapesInEraserBounds filters by page and bbox', () => {
    const shapes = {
      a: { id: 'a', type: 'draw', pageId: 'p1', x: 0, y: 0, w: 50, h: 50 },
      b: { id: 'b', type: 'note', pageId: 'p1', x: 0, y: 0, w: 50, h: 50 },
      c: { id: 'c', type: 'draw', pageId: 'p2', x: 0, y: 0, w: 50, h: 50 },
    }
    const hits = drawShapesInEraserBounds(shapes, 'p1', 25, 25, 10)
    expect(hits.map((s) => s.id)).toEqual(['a'])
  })

  it('pixelEraseDrawShape does NOT split at natural fast-draw gaps', () => {
    // Simulate fast drawing: points 15px apart (natural gap from velocity)
    // Eraser hits near end — should produce exactly 2 runs (before + after erase), not fragment the whole stroke
    const shape = {
      id: 'fast',
      type: 'draw',
      x: 0,
      y: 0,
      w: 200,
      h: 10,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [
          { x: 0, y: 5 },
          { x: 15, y: 5 },
          { x: 30, y: 5 },   // gap of 15px between consecutive (fast drawing)
          { x: 45, y: 5 },
          { x: 60, y: 5 },
          { x: 75, y: 5 },
          { x: 90, y: 5 },
          { x: 105, y: 5 },
          { x: 120, y: 5 },
        ],
        tool: 'draw',
        color: '#000',
      },
    }
    // Erase at x=75 with radius=10 — hits only point at x=75 (within 10px)
    const result = pixelEraseDrawShape(shape, 75, 5, 10)
    expect(result.replace).toBeDefined()
    // Old distance-based splitting (runGap=8) would have fragmented into 9 pieces.
    // Index-based: should produce exactly 2 runs (before and after the erased point).
    expect(result.replace).toHaveLength(2)
  })

  it('eraserRadiusFromSize treats eraser size as diameter', () => {
    expect(eraserRadiusFromSize(16)).toBe(8)
    expect(eraserRadiusFromSize(32)).toBe(16)
    expect(eraserRadiusFromSize(0)).toBe(8)
    expect(eraserRadiusFromSize(-5)).toBe(8)
    expect(eraserRadiusFromSize(NaN)).toBe(8)
  })

  it('pixelEraseDrawShape treats size as diameter (radius size / 2)', () => {
    const shape = {
      id: 'diam',
      type: 'draw',
      x: 0,
      y: 0,
      w: 30,
      h: 20,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [
          { x: 0, y: 0 },
          { x: 3, y: 0 },
          { x: 10, y: 0 }, // dist 10 from (0,0) -> outside radius 8
          { x: 20, y: 0 },
        ],
        tool: 'draw',
        color: '#000',
      },
    }
    // Eraser at (10, 0) with size=16 (radius=8) erases x=10 (dist 0) and x=3 (dist 7 <= 8), keeps x=0 (dist 10) and x=20 (dist 10).
    const hitShape = {
      id: 'diam-hit',
      type: 'draw',
      x: 0,
      y: 0,
      w: 30,
      h: 10,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: [
          { x: 0, y: 0 },
          { x: 3, y: 0 },
          { x: 20, y: 0 },
          { x: 24, y: 0 },
        ],
        tool: 'draw',
        color: '#000',
      },
    }
    const result = pixelEraseDrawShape(hitShape, 10, 0, 16)
    expect(result.replace).toHaveLength(1)
    expect(result.replace[0].props.points.map((p) => p.x + result.replace[0].x)).toEqual([20, 24])

    const miss = pixelEraseDrawShape(shape, 0, 10, 16)
    expect(miss.unchanged).toBe(true)
  })

  it('drawShapesInEraserBounds uses radius size / 2', () => {
    const shapes = {
      close: { id: 'close', type: 'draw', pageId: 'p1', x: 10, y: 10, w: 10, h: 10 },
      far: { id: 'far', type: 'draw', pageId: 'p1', x: 32, y: 10, w: 10, h: 10 },
    }
    // At (20, 15) with size=16 (radius=8): close ends at x=20 (dist 0), far starts at x=32 (dist 12 > 8).
    const hits = drawShapesInEraserBounds(shapes, 'p1', 20, 15, 16)
    expect(hits.map((s) => s.id)).toEqual(['close'])
  })

  it('pointToSegmentDistSq and interpolateEraserSegment handle fast swipes accurately', () => {
    expect(pointToSegmentDistSq(50, 50, 0, 50, 100, 50)).toBe(0)
    expect(pointToSegmentDistSq(50, 56, 0, 50, 100, 50)).toBe(36)
    expect(pointToSegmentDistSq(-3, 4, 0, 0, 10, 0)).toBe(25)
    expect(pointToSegmentDistSq(3, 4, 5, 5, 5, 5)).toBe(5)

    const samples = interpolateEraserSegment({ x: 0, y: 50 }, { x: 100, y: 50 }, 16)
    expect(samples.length).toBeGreaterThanOrEqual(26)
    expect(samples[0]).toEqual({ x: 0, y: 50 })
    expect(samples[samples.length - 1]).toEqual({ x: 100, y: 50 })
    for (let i = 1; i < samples.length; i++) {
      expect(Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)).toBeLessThanOrEqual(4.0001)
    }
    expect(interpolateEraserSegment(null, { x: 12, y: 34 }, 16)).toEqual([{ x: 12, y: 34 }])
  })

  it('fast swipe across a vertical stroke interpolates segment bounds, filter, and pixel erase', () => {
    const vertical = {
      id: 'vert',
      type: 'draw',
      x: 50,
      y: 0,
      w: 1,
      h: 100,
      pageId: 'p1',
      zIndex: 1,
      props: {
        points: Array.from({ length: 11 }, (_, i) => ({ x: 0, y: i * 10 })),
        tool: 'draw',
        color: '#000',
      },
    }
    const prev = { x: 0, y: 50 }
    expect(drawShapesInEraserBounds({ vert: vertical }, 'p1', 100, 50, 16, prev).map((s) => s.id)).toEqual(['vert'])

    const filtered = filterPointsOutsideEraser(vertical.props.points, vertical.x, vertical.y, 100, 50, 16, prev)
    expect(filtered.some((p) => p.y === 50)).toBe(false)
    expect(filtered.some((p) => p.y === 40)).toBe(true)
    expect(filtered.some((p) => p.y === 60)).toBe(true)

    const result = pixelEraseDrawShape(vertical, 100, 50, 16, prev)
    expect(result.unchanged).toBeUndefined()
    expect(result.deleteId).toBe('vert')
    expect(result.replace).toHaveLength(2)
  })
})
