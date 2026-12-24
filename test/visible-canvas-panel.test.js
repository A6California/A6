import { describe, it, expect } from 'vitest'
import { getVisibleCanvasPageBounds, resolveVisibleCanvasScreenBounds } from '../src/services/museVisibleViewport.js'

// A 1440-wide window with the Em pane docked on the right: the canvas element is 1080 wide.
const camera = { x: 0, y: 0, z: 0.5 }
const pageFor = (w, h) => ({ x: -camera.x, y: -camera.y, w: w / camera.z, h: h / camera.z })
const doc = (rects = []) => ({ querySelectorAll: () => rects.map((r) => ({ getBoundingClientRect: () => r })) })
const win = { innerWidth: 1440, innerHeight: 900 }

describe('the visible canvas in page space', () => {
  it('ends where the canvas ends when a docked pane narrows it', () => {
    const editor = {
      getViewportScreenBounds: () => ({ x: 0, y: 0, w: 1080, h: 900 }),
      getViewportPageBounds: () => pageFor(1080, 900),
    }
    const page = getVisibleCanvasPageBounds(editor, { documentRef: doc(), windowRef: win, paddingPx: 0 })
    // 1080 screen px at zoom 0.5 is 2160 page units, not the window's 2880.
    expect(page.x + page.w).toBeCloseTo(2160)
  })

  it('reads too wide if the page size comes from the window (the old behaviour)', () => {
    const editor = {
      getViewportScreenBounds: () => ({ x: 0, y: 0, w: 1080, h: 900 }),
      getViewportPageBounds: () => pageFor(1440, 900),
    }
    const page = getVisibleCanvasPageBounds(editor, { documentRef: doc(), windowRef: win, paddingPx: 0 })
    expect(page.x + page.w).toBeGreaterThan(2160)
  })

  it('counts the floating Em panel as covering the right edge', () => {
    const visible = resolveVisibleCanvasScreenBounds({ x: 0, y: 0, w: 1440, h: 900 }, [{ x: 1080, y: 60, w: 348, h: 820 }], { paddingPx: 0 })
    expect(visible.x + visible.w).toBe(1080)
  })
})
