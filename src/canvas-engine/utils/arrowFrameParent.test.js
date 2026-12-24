import { describe, expect, it } from 'vitest'
import { inferArrowParentId, pointInFrame } from './arrowFrameParent.js'

const frame = {
  id: 'frame-1',
  type: 'frame',
  pageId: 'page-1',
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  zIndex: 1,
}

const noteIn = {
  id: 'note-in',
  type: 'note',
  pageId: 'page-1',
  parentId: 'frame-1',
  x: 20,
  y: 40,
  w: 80,
  h: 60,
}

const noteIn2 = {
  id: 'note-in-2',
  type: 'note',
  pageId: 'page-1',
  parentId: 'frame-1',
  x: 220,
  y: 40,
  w: 80,
  h: 60,
}

const noteOut = {
  id: 'note-out',
  type: 'note',
  pageId: 'page-1',
  parentId: null,
  x: 500,
  y: 40,
  w: 80,
  h: 60,
}

const shapes = {
  'frame-1': frame,
  'note-in': noteIn,
  'note-in-2': noteIn2,
  'note-out': noteOut,
}

describe('pointInFrame', () => {
  it('includes the frame boundary', () => {
    expect(pointInFrame(0, 0, frame)).toBe(true)
    expect(pointInFrame(400, 300, frame)).toBe(true)
    expect(pointInFrame(401, 150, frame)).toBe(false)
  })
})

describe('inferArrowParentId', () => {
  it('returns the shared frame when both bindings are children of it', () => {
    const arrow = {
      id: 'a1',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 0,
      y: 0,
      props: {
        startBinding: { shapeId: 'note-in' },
        endBinding: { shapeId: 'note-in-2' },
      },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe('frame-1')
  })

  it('returns null when one end is outside the frame', () => {
    const arrow = {
      id: 'a2',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 0,
      y: 0,
      props: {
        startBinding: { shapeId: 'note-in' },
        endBinding: { shapeId: 'note-out' },
      },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe(null)
  })

  it('uses unbound endpoints that both sit inside the frame', () => {
    const arrow = {
      id: 'a3',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 40,
      y: 80,
      props: { startX: 0, startY: 0, endX: 120, endY: 10 },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe('frame-1')
  })

  it('keeps an explicit parentId when endpoints disagree', () => {
    const arrow = {
      id: 'a4',
      type: 'arrow',
      pageId: 'page-1',
      parentId: 'frame-1',
      x: 0,
      y: 0,
      props: {
        startBinding: { shapeId: 'note-in' },
        endBinding: { shapeId: 'note-out' },
      },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe('frame-1')
  })

  it('returns null when both ends are outside any frame', () => {
    const arrow = {
      id: 'a5',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 520,
      y: 80,
      props: { startX: 0, startY: 0, endX: 40, endY: 0 },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe(null)
  })

  it('treats a binding to the frame itself as in-frame', () => {
    const arrow = {
      id: 'a6',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 0,
      y: 0,
      props: {
        startBinding: { shapeId: 'frame-1' },
        endBinding: { shapeId: 'note-in' },
      },
    }
    expect(inferArrowParentId(arrow, shapes)).toBe('frame-1')
  })
})
