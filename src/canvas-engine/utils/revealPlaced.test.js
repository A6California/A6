import { describe, expect, it, vi } from 'vitest'
import { overflowsView, revealPlacedShape } from './revealPlaced.js'

const VIEW = { w: 1440, h: 900 }

describe('revealPlacedShape', () => {
  it('zooms out to an A2 frame that does not fit at 100%', () => {
    const zoomToShapes = vi.fn()
    const state = { camera: { z: 1 }, shapes: { f: { w: 1920, h: 1360 } }, zoomToShapes }
    expect(revealPlacedShape(state, 'f', { view: VIEW })).toBe(true)
    expect(zoomToShapes).toHaveBeenCalledWith(['f'], 1440, 900, 80)
  })

  it('leaves the camera alone when the shape already fits', () => {
    const zoomToShapes = vi.fn()
    const state = { camera: { z: 0.5 }, shapes: { d: { w: 680, h: 960 } }, zoomToShapes }
    expect(revealPlacedShape(state, 'd', { view: VIEW })).toBe(false)
    expect(zoomToShapes).not.toHaveBeenCalled()
  })

  it('leaves a frame the person drew by dragging alone', () => {
    const zoomToShapes = vi.fn()
    const state = { camera: { z: 1 }, shapes: { f: { w: 1920, h: 1360 } }, zoomToShapes }
    expect(revealPlacedShape(state, 'f', { drawn: true, view: VIEW })).toBe(false)
    expect(zoomToShapes).not.toHaveBeenCalled()
  })

  it('does nothing without a shape, a zoom or a view', () => {
    expect(overflowsView(null, 1, VIEW)).toBe(false)
    expect(overflowsView({ w: 10, h: 10 }, 0, VIEW)).toBe(false)
    expect(overflowsView({ w: 10, h: 10 }, 1, null)).toBe(false)
  })
})
