import { describe, expect, it } from 'vitest'
import { cameraForFrameShift } from '../src/lib/canvas-frame.js'

/** Screen x of a board point: frame left + (world + camera) * zoom. */
const screenX = (frameLeft, camera, worldX) => frameLeft + (worldX + camera.x) * camera.z

describe('cameraForFrameShift', () => {
  it('keeps every board point on screen when the frame moves right', () => {
    const camera = { x: 40, y: 30, z: 1.5 }
    const next = cameraForFrameShift(camera, 220, 0)
    for (const worldX of [-500, 0, 120, 3000]) {
      expect(screenX(220, next, worldX)).toBeCloseTo(screenX(0, camera, worldX), 9)
    }
    expect(next.y).toBe(30)
  })

  it('undoes itself when the frame moves back, and never changes zoom', () => {
    const camera = { x: -60, y: 20, z: 0.8 }
    const there = cameraForFrameShift(camera, 220, 0)
    const back = cameraForFrameShift(there, -220, 0)
    expect(there.z).toBe(0.8)
    expect(back.x).toBeCloseTo(camera.x, 9)
    expect(back.y).toBeCloseTo(camera.y, 9)
  })

  it('compensates vertical moves too', () => {
    const next = cameraForFrameShift({ x: 0, y: 0, z: 2 }, 0, 10)
    expect(next).toEqual({ x: 0, y: -5, z: 2 })
  })
})
