import { describe, expect, it } from 'vitest'
import { finalizeBesideRect, rectsIntersect } from './geometry.js'

const opener = { x: 200, y: 200, w: 220, h: 180 }
const besideLeft = { x: opener.x - 200 - 20, y: opener.y, w: 200, h: 160 }

describe('finalizeBesideRect (A6-326 / A6-438)', () => {
  it('keeps an already-clear beside slot after a no-op clamp', () => {
    const viewport = { x: 0, y: 0, w: 1600, h: 1000 }
    const result = finalizeBesideRect(besideLeft, { occupied: [opener], viewport, gap: 20 })
    expect(result.overlapsAvoided).toBe(true)
    expect(rectsIntersect(result.rect, opener, 20)).toBe(false)
    expect(result.rect.x).toBe(besideLeft.x)
  })

  it('does not clamp a left-of-note slot back onto the note when the viewport is tight', () => {
    // Viewport framed on the opener — the "left" slot sits just outside.
    const viewport = { x: opener.x - 40, y: opener.y - 40, w: opener.w + 80, h: opener.h + 80 }
    const clampedWouldCover = {
      x: viewport.x + 12,
      y: opener.y,
      w: 200,
      h: 160,
    }
    expect(rectsIntersect(clampedWouldCover, opener, 0)).toBe(true)

    const result = finalizeBesideRect(besideLeft, { occupied: [opener], viewport, gap: 20 })
    expect(result.overlapsAvoided).toBe(true)
    expect(rectsIntersect(result.rect, opener, 20)).toBe(false)
    expect(result.source).toBe('unclamped-beside')
    expect(result.rect.x).toBe(besideLeft.x)
  })

  it('pushes a same-spot create off the opener instead of covering it', () => {
    const sameSpot = { x: opener.x, y: opener.y, w: 200, h: 160 }
    const result = finalizeBesideRect(sameSpot, {
      occupied: [opener],
      viewport: { x: 0, y: 0, w: 1600, h: 1000 },
      gap: 20,
    })
    expect(rectsIntersect(result.rect, opener, 20)).toBe(false)
    expect(result.rect.x === opener.x && result.rect.y === opener.y).toBe(false)
  })
})
