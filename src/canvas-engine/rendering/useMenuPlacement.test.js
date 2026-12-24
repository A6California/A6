import { describe, it, expect } from 'vitest'
import { placeMenu } from './useMenuPlacement.js'

const vp = { w: 1280, h: 800 }

describe('placeMenu', () => {
  it('keeps the asked-for spot when it fits', () => {
    expect(placeMenu({ x: 100, y: 100 }, { w: 200, h: 300 }, vp)).toMatchObject({ left: 100, top: 100 })
  })

  it('flips above the cursor when the bottom would be cut off', () => {
    const p = placeMenu({ x: 100, y: 600 }, { w: 200, h: 400 }, vp)
    expect(p.top + 400).toBeLessThanOrEqual(792)
    expect(p.top).toBe(200)
  })

  it('flips to the left of the cursor at the right edge', () => {
    const p = placeMenu({ x: 1200, y: 100 }, { w: 200, h: 300 }, vp)
    expect(p.left + 200).toBeLessThanOrEqual(1272)
  })

  it('caps a menu taller than the window so it can scroll', () => {
    const p = placeMenu({ x: 100, y: 400 }, { w: 200, h: 2000 }, vp)
    expect(p.top).toBe(8)
    expect(p.maxHeight).toBe(784)
  })
})
