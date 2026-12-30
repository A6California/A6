import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useCanvasStore } from './store.js'

const s = () => useCanvasStore.getState()

/** Drain scheduled rAF callbacks until the smooth-zoom settle loop stops. */
function flushZoomFrames(queued, max = 80) {
  let guard = 0
  while (queued.length && guard++ < max) {
    const cb = queued.shift()
    cb(performance.now())
  }
}

describe('zoomCamera (trackpad pinch)', () => {
  /** @type {Array<(t: number) => void>} */
  let queued

  beforeEach(() => {
    queued = []
    vi.stubGlobal('requestAnimationFrame', (cb) => {
      queued.push(cb)
      return queued.length
    })
    vi.stubGlobal('cancelAnimationFrame', (id) => {
      // IDs are 1-based indices into `queued` at schedule time; clear by nulling.
      if (typeof id === 'number' && id >= 1) queued[id - 1] = () => {}
    })
    useCanvasStore.getState().reset()
    s().setCamera({ x: 0, y: 0, z: 1 })
  })

  afterEach(() => {
    useCanvasStore.getState().reset()
    vi.unstubAllGlobals()
  })

  it('accumulates rapid pinch events against the pending target (not lagging camera)', () => {
    const origin = { x: 400, y: 300 }
    // Many pinch ticks before any paint — mimics trackpad gesture bursts.
    for (let i = 0; i < 10; i++) {
      s().zoomCamera(-20, 0, origin, 800, 600)
    }
    flushZoomFrames(queued)

    // With old base=camera.z each tick, 10 events would collapse to ~one step (~1.13–1.25).
    // Accumulating on the pending target compounds: z must climb well past that.
    expect(s().camera.z).toBeGreaterThan(2.0)
  })

  it('keeps the page point under the pinch origin stable', () => {
    const origin = { x: 400, y: 300 }
    const pageUnderCursor = () => {
      const { camera } = s()
      return {
        x: origin.x / camera.z - camera.x,
        y: origin.y / camera.z - camera.y,
      }
    }
    const before = pageUnderCursor()

    for (let i = 0; i < 8; i++) {
      s().zoomCamera(-25, 0, origin, 800, 600)
    }
    flushZoomFrames(queued)

    const after = pageUnderCursor()
    expect(after.x).toBeCloseTo(before.x, 4)
    expect(after.y).toBeCloseTo(before.y, 4)
    expect(s().camera.z).toBeGreaterThan(1.5)
  })

  it('zooms out when pinch delta is positive', () => {
    s().setCamera({ x: 0, y: 0, z: 2 })
    for (let i = 0; i < 6; i++) {
      s().zoomCamera(20, 0, { x: 400, y: 300 }, 800, 600)
    }
    flushZoomFrames(queued)
    expect(s().camera.z).toBeLessThan(1.6)
  })

  it('does not jump from a stale pending target after settle → setCamera → next pinch', () => {
    const origin = { x: 400, y: 300 }
    for (let i = 0; i < 10; i++) {
      s().zoomCamera(-20, 0, origin, 800, 600)
    }
    flushZoomFrames(queued)
    const zoomedIn = s().camera.z
    expect(zoomedIn).toBeGreaterThan(2)

    // Explicit camera override (fit / reset / tool) after pinch has settled.
    s().setCamera({ x: 0, y: 0, z: 1 })
    expect(s().camera.z).toBe(1)

    // One modest pinch-in from the new camera — must not resume from zoomedIn.
    s().zoomCamera(-20, 0, origin, 800, 600)
    flushZoomFrames(queued)

    expect(s().camera.z).toBeGreaterThan(1)
    expect(s().camera.z).toBeLessThan(1.35)
    expect(s().camera.z).toBeLessThan(zoomedIn * 0.5)
  })

  it('applies animateCameraTo immediately when duration <= 0 without scheduling rAF', () => {
    s().animateCameraTo({ x: 100, y: 100, z: 2 }, 300)
    expect(queued).toHaveLength(1)

    s().animateCameraTo({ x: -40, y: 25, z: 1.4 }, 0)
    expect(s().camera).toEqual({ x: -40, y: 25, z: 1.4 })
    expect(queued).toHaveLength(1)

    // The earlier animation frame was cancelled and must not overwrite the instant camera jump.
    queued.shift()(performance.now() + 300)
    expect(s().camera).toEqual({ x: -40, y: 25, z: 1.4 })
  })

  it('clamps negative first-frame elapsed time in animateCameraTo', () => {
    const startNow = performance.now()
    s().animateCameraTo({ x: 100, y: 200, z: 2 }, 300)
    expect(queued).toHaveLength(1)

    // First rAF timestamp may precede performance.now() captured inside animateCameraTo.
    queued.shift()(startNow - 16)
    expect(s().camera).toEqual({ x: 0, y: 0, z: 1 })
  })
})
