import { describe, expect, it } from 'vitest'
import { nextDoubleTapZoom } from './zoomPresets'

describe('nextDoubleTapZoom', () => {
  it('jumps below 25% up to 25%', () => {
    expect(nextDoubleTapZoom(0.05)).toBe(0.25)
    expect(nextDoubleTapZoom(0.11)).toBe(0.25)
    expect(nextDoubleTapZoom(0.249)).toBe(0.25)
  })

  it('jumps from 25%–under 100% up to 100%', () => {
    expect(nextDoubleTapZoom(0.25)).toBe(1)
    expect(nextDoubleTapZoom(0.43)).toBe(1)
    expect(nextDoubleTapZoom(0.5)).toBe(1)
    expect(nextDoubleTapZoom(0.99)).toBe(1)
  })

  it('jumps from 100%–under 200% up to 200%', () => {
    expect(nextDoubleTapZoom(1)).toBe(2)
    expect(nextDoubleTapZoom(1.5)).toBe(2)
    expect(nextDoubleTapZoom(1.99)).toBe(2)
  })

  it('treats a zoom a hair under a stop as at that stop', () => {
    // A second double-tap on the last frame of the zoom to 100% reads z just
    // under 1. It must go on to 200%, not back to 100% (A6-610).
    expect(nextDoubleTapZoom(0.9999999893949643)).toBe(2)
    expect(nextDoubleTapZoom(0.24999999)).toBe(1)
    expect(nextDoubleTapZoom(1.99999999)).toBeNull()
  })

  it('returns null at or above 200%', () => {
    expect(nextDoubleTapZoom(2)).toBeNull()
    expect(nextDoubleTapZoom(2.5)).toBeNull()
    expect(nextDoubleTapZoom(8)).toBeNull()
  })
})
