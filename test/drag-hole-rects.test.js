import { describe, expect, it } from 'vitest'
import { dragHoleRects } from '../src/lib/drag-hole-rects.js'

const header = { left: 0, top: 0, right: 1280, bottom: 44 }

describe('dragHoleRects', () => {
  it('punches only the part of a menu that overlaps the header', () => {
    const holes = dragHoleRects(header, [
      { id: 'writing-toolbar', left: 400, top: 8, right: 820, bottom: 52 },
    ])
    expect(holes).toEqual([
      { id: 'writing-toolbar-0', left: 400, top: 8, width: 420, height: 36 },
    ])
  })

  it('ignores a menu that sits below the header', () => {
    expect(dragHoleRects(header, [
      { id: 'writing-toolbar', left: 400, top: 80, right: 820, bottom: 124 },
    ])).toEqual([])
  })

  it('drops a hole when the menu closes', () => {
    expect(dragHoleRects(header, [])).toEqual([])
  })
})
