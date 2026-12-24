import { describe, it, expect } from 'vitest'
import { maxPageZIndex, withFrameDescendants } from './zOrder.js'

describe('zOrder helpers', () => {
  const shapes = {
    frame: { id: 'frame', parentId: null, type: 'frame', zIndex: 2 },
    circle: { id: 'circle', parentId: 'frame', type: 'primitive', zIndex: 5 },
    sticky: { id: 'sticky', parentId: 'frame', type: 'note', zIndex: 3 },
    note: { id: 'note', parentId: null, type: 'note', zIndex: 8 },
  }

  it('withFrameDescendants keeps a child selection unchanged', () => {
    expect(withFrameDescendants(shapes, ['circle'])).toEqual(['circle'])
  })

  it('withFrameDescendants appends frame children after the frame, by zIndex', () => {
    expect(withFrameDescendants(shapes, ['frame'])).toEqual(['frame', 'sticky', 'circle'])
  })

  it('withFrameDescendants dedupes when a child is also selected', () => {
    expect(withFrameDescendants(shapes, ['frame', 'circle'])).toEqual(['frame', 'sticky', 'circle'])
  })

  it('maxPageZIndex returns the highest zIndex', () => {
    expect(maxPageZIndex(Object.values(shapes))).toBe(8)
  })
})
