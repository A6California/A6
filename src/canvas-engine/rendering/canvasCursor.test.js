import { describe, expect, it } from 'vitest'
import { COMMENT_CURSOR, ERASER_CURSOR, resolveCanvasCursor } from './canvasCursor.js'

describe('resolveCanvasCursor', () => {
  it('comment tool: the comment cursor, hotspot at the bubble tip', () => {
    expect(resolveCanvasCursor({ currentTool: 'comment' })).toBe(COMMENT_CURSOR)
    expect(COMMENT_CURSOR).toMatch(/^url\("data:image\/svg\+xml,<svg .*"\) 3 21, crosshair$/)
  })

  it('pointer: the drag sets the cursor (Option no longer means comment)', () => {
    expect(resolveCanvasCursor({ currentTool: 'select' })).toBe('default')
    expect(resolveCanvasCursor({ currentTool: 'select', cursor: 'nwse-resize' })).toBe('nwse-resize')
    expect(resolveCanvasCursor({ currentTool: 'select', cursor: 'copy' })).toBe('copy')
    expect(resolveCanvasCursor({ currentTool: 'comment', cursor: 'grabbing' })).toBe('grabbing')
  })

  it('other tools keep their cursor, and space-pan wins', () => {
    expect(resolveCanvasCursor({ currentTool: 'hand' })).toBe('grab')
    expect(resolveCanvasCursor({ currentTool: 'draw' })).toBe('crosshair')
    expect(resolveCanvasCursor({ currentTool: 'eraser' })).toBe(ERASER_CURSOR)
    expect(resolveCanvasCursor({ currentTool: 'primitive-rect' })).toBe('crosshair')
    expect(resolveCanvasCursor({ currentTool: 'comment', spacePanHeld: true })).toBe('grab')
  })

  it('eraser cursor scales diameter with eraserSize and zoom and clamps cleanly', () => {
    const size32 = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 32, zoom: 1 })
    expect(size32).toContain("r='16'")
    expect(size32).toContain("width='36' height='36'")
    expect(size32).toMatch(/\) 18 18, cell$/)

    const size8 = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 8, zoom: 1 })
    expect(size8).toContain("r='4'")
    expect(size8).toContain("width='12' height='12'")
    expect(size8).toMatch(/\) 6 6, cell$/)

    expect(resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 16, zoom: 2 })).toBe(size32)
    expect(resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 16, zoom: 0.5 })).toBe(size8)

    const tiny = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 1, zoom: 0.1 })
    expect(tiny).toContain("r='4'")
    expect(tiny).toContain("width='12' height='12'")
    expect(tiny).toMatch(/\) 6 6, cell$/)

    const huge = resolveCanvasCursor({ currentTool: 'eraser', eraserSize: 100, zoom: 4 })
    expect(huge).toContain("r='62'")
    expect(huge).toContain("width='128' height='128'")
    expect(huge).toMatch(/\) 64 64, cell$/)
  })
})
