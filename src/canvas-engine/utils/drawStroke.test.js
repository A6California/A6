import { describe, it, expect, vi } from 'vitest'
import getStroke from 'perfect-freehand'
import {
  appendDrawSamples,
  appendFinalDrawPoint,
  buildDotOutline,
  computeOutlineScreenBounds,
  computeVelocityPressure,
  drawStrokeOutlineOnCanvas,
  extractCoalescedEvents,
  finalizeDrawPoints,
  finalizeTapDot,
  isDrawingStroke,
  minDrawSampleDist,
  resolveStylusPressure,
  setDrawingStroke,
  shouldAcceptDrawPoint,
  simplifyDrawPoints,
} from './drawStroke'
import { computeStrokeOutline, getStrokeOptions } from '../rendering/DrawLayer'
import { pixelEraseDrawShape } from './strokeEraser'
import { serializeShape } from '../export/svgSerializer'

describe('drawStroke helpers', () => {
  it('tracks non-reactive active drawing state', () => {
    setDrawingStroke(false)
    expect(isDrawingStroke()).toBe(false)
    setDrawingStroke(true)
    expect(isDrawingStroke()).toBe(true)
    setDrawingStroke(false)
    expect(isDrawingStroke()).toBe(false)
  })

  it('scales min sample distance inversely with zoom and clamps extremes', () => {
    expect(minDrawSampleDist(1)).toBeCloseTo(0.75, 4)
    expect(minDrawSampleDist(3)).toBeCloseTo(0.25, 4)
    expect(minDrawSampleDist(8)).toBe(0.12) // clamped floor for ultra-zoom
    expect(minDrawSampleDist(0.1)).toBe(2.5) // clamped ceiling for zoomed-out jitter
  })

  it('accepts or rejects samples using squared distance threshold', () => {
    expect(shouldAcceptDrawPoint(null, 0, 0, 0.75)).toBe(true)
    expect(shouldAcceptDrawPoint({ x: 0, y: 0 }, 0.3, 0.3, 0.75)).toBe(false)
    expect(shouldAcceptDrawPoint({ x: 0, y: 0 }, 0.8, 0, 0.75)).toBe(true)
  })

  it('unwraps coalesced pointer events when present', () => {
    const c1 = { clientX: 10, clientY: 10 }
    const c2 = { clientX: 14, clientY: 12 }
    const e = { nativeEvent: { getCoalescedEvents: () => [c1, c2] } }
    expect(extractCoalescedEvents(e)).toEqual([c1, c2])

    const plain = { clientX: 5, clientY: 6 }
    expect(extractCoalescedEvents(plain)).toEqual([plain])
  })

  it('keeps simulated pen pressure <= 0.50 on slow details and tapers gently on fast sweeps', () => {
    let slowP = 0.5
    for (let i = 0; i < 40; i += 1) {
      slowP = computeVelocityPressure(slowP, 0.5, 8) // very slow fine detail
    }
    expect(slowP).toBeLessThanOrEqual(0.501)
    expect(slowP).toBeGreaterThanOrEqual(0.45)

    let fastP = 0.5
    for (let i = 0; i < 20; i += 1) {
      fastP = computeVelocityPressure(fastP, 48, 16) // fast sweep (3 px/ms)
    }
    expect(fastP).toBeLessThan(0.32)
    expect(fastP).toBeGreaterThanOrEqual(0.28)
  })

  it('eliminates small-detail blobbiness across 60Hz vs 240Hz sample densities', () => {
    const sampleSmallLetterA = (n, totalMs) => {
      const d = {
        tool: 'draw',
        usesRealPressure: false,
        viewportRect: { left: 0, top: 0 },
        lastClientX: 9,
        lastClientY: 6,
        lastTimeStamp: 1000,
        lastPressure: 0.5,
        points: [{ x: 9, y: 6, pressure: 0.5 }],
        strokeTuples: [[9, 6, 0.5]],
      }
      const camera = { x: 0, y: 0, z: 2 } // zoomed in 2x for small detail
      for (let i = 1; i < n; i += 1) {
        const t = i / (n - 1)
        let px
        let py
        if (t < 0.75) {
          const a = -0.3 + (t / 0.75) * Math.PI * 2
          px = 5 + 4 * Math.cos(a)
          py = 6 + 5 * Math.sin(a)
        } else {
          const u = (t - 0.75) / 0.25
          px = 9
          py = 3 + u * 8
        }
        appendDrawSamples(d, {
          clientX: px * camera.z,
          clientY: py * camera.z,
          pressure: 0.5,
          timeStamp: 1000 + t * totalMs,
        }, camera)
      }
      return d.points
    }

    const polygonArea = (outline) => {
      let a = 0
      for (let i = 0; i < outline.length; i += 1) {
        const [x0, y0] = outline[i]
        const [x1, y1] = outline[(i + 1) % outline.length]
        a += x0 * y1 - x1 * y0
      }
      return Math.abs(a) / 2
    }

    const pts60 = finalizeDrawPoints(sampleSmallLetterA(30, 500), 4).points
    const pts240 = finalizeDrawPoints(sampleSmallLetterA(120, 500), 4).points
    const opts = getStrokeOptions('draw', true, 4, { simulatePressure: false })
    const area60 = polygonArea(getStroke(pts60.map(p => [p.x, p.y, p.pressure]), opts))
    const area240 = polygonArea(getStroke(pts240.map(p => [p.x, p.y, p.pressure]), opts))

    // Width/area stays consistent regardless of hardware sample rate (previously ballooned 2.2x)
    expect(Math.abs(area240 - area60) / area60).toBeLessThan(0.15)
    // Never bloats into a solid blob (previously reached ~274 px^2)
    expect(area240).toBeLessThan(175)
  })

  it('smooths stylus pressure and rejects 0 spikes', () => {
    expect(resolveStylusPressure(0, 0.4)).toBe(0.4)
    expect(resolveStylusPressure(1, 0.5)).toBeCloseTo(0.825, 3)
    expect(resolveStylusPressure(0.01, 0.5)).toBeCloseTo(0.2075, 3)
  })

  it('ingests coalesced events and preserves final pointerup tail', () => {
    const d = {
      tool: 'draw',
      usesRealPressure: false,
      viewportRect: { left: 100, top: 50 },
      lastClientX: 100,
      lastClientY: 50,
      lastTimeStamp: 10,
      lastPressure: 0.5,
      points: [{ x: 0, y: 0, pressure: 0.5 }],
      strokeTuples: [[0, 0, 0.5]],
    }
    const camera = { x: 0, y: 0, z: 1 }
    const added = appendDrawSamples(d, {
      nativeEvent: {
        getCoalescedEvents: () => [
          { clientX: 105, clientY: 50, timeStamp: 18, pressure: 0.5 },
          { clientX: 112, clientY: 52, timeStamp: 26, pressure: 0.5 },
        ],
      },
      clientX: 112,
      clientY: 52,
      timeStamp: 26,
    }, camera)
    expect(added).toBe(2)
    expect(d.points).toHaveLength(3)
    expect(d.strokeTuples).toHaveLength(3)

    const tailAdded = appendFinalDrawPoint(d, { clientX: 112.4, clientY: 52.1, timeStamp: 30, pressure: 0.5 }, camera)
    expect(tailAdded).toBe(true)
    expect(d.points).toHaveLength(4)
  })

  it('compacts dense strokes without breaking smallest 8px pixel eraser splits on straight runs', () => {
    const raw = []
    for (let i = 0; i <= 200; i += 1) {
      raw.push({ x: 100 + i * 0.501234567, y: 50.00001234, pressure: 0.48 })
    }
    const finalized = finalizeDrawPoints(raw, 4)
    expect(finalized.points.length).toBeLessThan(raw.length / 4)
    expect(finalized.w).toBeCloseTo(100.25, 1)
    expect(finalized.h).toBe(1)

    // Smallest eraser size=8 has radius 4px, so maxSegLen=3.5 keeps every midpoint within reach
    for (let i = 1; i < finalized.points.length; i += 1) {
      const a = finalized.points[i - 1]
      const b = finalized.points[i]
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThanOrEqual(4.0)
    }

    const shape = {
      id: 'stroke-1',
      type: 'draw',
      pageId: 'page-1',
      zIndex: 1,
      x: finalized.x,
      y: finalized.y,
      w: finalized.w,
      h: finalized.h,
      props: { tool: 'draw', color: '#1a1a1a', size: 4, opacity: 0.88, simulatePressure: false, points: finalized.points },
    }
    const erased = pixelEraseDrawShape(shape, finalized.x + 50, finalized.y, 8)
    expect(erased.replace).toHaveLength(2)
    expect(erased.replace[0].props.simulatePressure).toBe(false)
  })

  it('creates crisp centered tap dots that render, serialize to SVG, and erase cleanly', () => {
    const dot = finalizeTapDot({ x: 120, y: 80, pressure: 0.5 }, 4)
    expect(dot).toEqual({
      x: 118,
      y: 78,
      w: 4,
      h: 4,
      points: [{ x: 2, y: 2, pressure: 0.5 }],
    })

    const outline = buildDotOutline(2, 2, 4)
    expect(outline).toHaveLength(16)
    const cx = outline.reduce((s, p) => s + p[0], 0) / outline.length
    const cy = outline.reduce((s, p) => s + p[1], 0) / outline.length
    expect(cx).toBeCloseTo(2, 4)
    expect(cy).toBeCloseTo(2, 4)

    const computed = computeStrokeOutline([[2, 2, 0.5]], getStrokeOptions('draw', true, 4, { simulatePressure: false }))
    expect(computed).toEqual(outline)

    const dotShape = {
      id: 'dot-1',
      type: 'draw',
      pageId: 'page-1',
      zIndex: 1,
      x: dot.x,
      y: dot.y,
      w: dot.w,
      h: dot.h,
      props: { tool: 'draw', color: '#1a1a1a', size: 4, opacity: 0.88, simulatePressure: false, points: dot.points },
    }
    const svg = serializeShape(dotShape)
    expect(svg).toContain('<path ')
    expect(svg).toContain('fill="#1a1a1a"')

    // Pixel eraser misses far away, deletes when hitting the dot center
    expect(pixelEraseDrawShape(dotShape, 200, 200, 8)).toEqual({ unchanged: true })
    expect(pixelEraseDrawShape(dotShape, 120, 80, 8)).toEqual({ delete: true, deleteId: 'dot-1' })
  })

  it('preserves pressure transitions during simplification', () => {
    const pts = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 2, y: 0, pressure: 0.5 },
      { x: 4, y: 0, pressure: 0.15 }, // sharp pressure dip on a straight line
      { x: 6, y: 0, pressure: 0.5 },
      { x: 8, y: 0, pressure: 0.5 },
    ]
    const simplified = simplifyDrawPoints(pts, { epsilon: 0.3, pressureEpsilon: 0.04, maxSegLen: 20 })
    expect(simplified.some(p => Math.abs(p.pressure - 0.15) < 0.01)).toBe(true)
  })

  it('handles very long strokes (20k points) without call-stack overflow', () => {
    const huge = Array.from({ length: 20000 }, (_, i) => ({ x: i * 0.1, y: Math.sin(i * 0.05) * 4, pressure: 0.45 }))
    const finalized = finalizeDrawPoints(huge, 4)
    expect(finalized.points.length).toBeGreaterThan(100)
    expect(finalized.points.length).toBeLessThan(huge.length)
  })

  it('draws outline directly onto Canvas 2D and computes clamped dirty rect', () => {
    const ctx = {
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
    }
    const outline = [[0, 0], [10, 0], [10, 4], [0, 4]]
    drawStrokeOutlineOnCanvas(ctx, outline)
    expect(ctx.beginPath).toHaveBeenCalledTimes(1)
    expect(ctx.moveTo).toHaveBeenCalledWith(0, 0)
    expect(ctx.quadraticCurveTo).toHaveBeenCalledTimes(4)
    expect(ctx.closePath).toHaveBeenCalledTimes(1)
    expect(ctx.fill).toHaveBeenCalledTimes(1)

    const rect = computeOutlineScreenBounds(outline, { x: 10, y: 20, z: 2 }, 2, 1000, 800, 4)
    // minX = (0 + 10) * 4 - 4 = 36, maxX = (10 + 10) * 4 + 4 = 84
    expect(rect).toEqual({ x: 36, y: 76, w: 48, h: 24 })
  })
})
