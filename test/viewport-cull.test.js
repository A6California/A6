import { describe, expect, it } from 'vitest'
import { arrowIntersectsViewport, filterVisibleShapes, shapeIntersectsViewport } from '../src/canvas-engine/utils/viewportCull.js'
import { parseA6ShapesPayload } from '../src/canvas-engine/utils/a6ClipboardPayload.js'
import { publishSharedClipboard, readSharedClipboardShapes } from '../src/canvas-engine/utils/sharedClipboard.js'
import { buildStressShapes } from '../src/canvas-engine/bench/stress.js'

describe('viewport cull', () => {
  const viewport = { x: 0, y: 0, w: 800, h: 600 }

  it('keeps shapes in or near the viewport and drops far ones', () => {
    const near = { id: 'near', x: 100, y: 100, w: 80, h: 80 }
    const far = { id: 'far', x: 20000, y: 20000, w: 80, h: 80 }
    expect(shapeIntersectsViewport(near, viewport)).toBe(true)
    expect(shapeIntersectsViewport(far, viewport)).toBe(false)
    expect(filterVisibleShapes([near, far], viewport).map((s) => s.id)).toEqual(['near'])
  })

  it('always keeps selected ids even when offscreen', () => {
    const far = { id: 'far', x: 20000, y: 20000, w: 80, h: 80 }
    expect(filterVisibleShapes([far], viewport, { keepIds: ['far'] })).toEqual([far])
  })

  it('culls arrows by shaft bounds', () => {
    const on = { id: 'a', x: 10, y: 10, props: { endX: 100, endY: 20 } }
    const off = { id: 'b', x: 20000, y: 20000, props: { endX: 100, endY: 0 } }
    expect(arrowIntersectsViewport(on, viewport)).toBe(true)
    expect(arrowIntersectsViewport(off, viewport)).toBe(false)
  })
})

describe('1k stress fixture', () => {
  it('builds 1000 notes spanning far beyond one viewport', () => {
    const shapes = buildStressShapes(1000)
    expect(shapes).toHaveLength(1000)
    const last = shapes[999]
    expect(last.x).toBeGreaterThan(4000)
    expect(last.y).toBeGreaterThan(4000)
  })
})

describe('shared clipboard', () => {
  it('round-trips shapes through the A6 envelope', () => {
    const store = new Map()
    globalThis.localStorage = {
      setItem: (k, v) => store.set(k, v),
      getItem: (k) => (store.has(k) ? store.get(k) : null),
    }
    globalThis.BroadcastChannel = class {
      postMessage() {}
      close() {}
    }
    publishSharedClipboard([{ id: 'n1', type: 'note' }])
    expect(readSharedClipboardShapes()).toEqual([{ id: 'n1', type: 'note' }])
    expect(parseA6ShapesPayload(store.get('a6:clipboard-shapes')).__a6_shapes__).toHaveLength(1)
  })
})
