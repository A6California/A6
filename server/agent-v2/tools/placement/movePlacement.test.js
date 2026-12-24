import { describe, expect, it } from 'vitest'
import { expandMoveTargets, outermostGroupOf, planSpatialMove } from './movePlacement.js'
import { rectsIntersect } from './geometry.js'

describe('expandMoveTargets', () => {
  it('expands a single mindnode to its entire mind-map without duplicating ids', () => {
    const shapes = {
      doc: { id: 'doc', type: 'document', x: 0, y: 0, w: 500, h: 600 },
      r: { id: 'r', type: 'mindnode', x: 600, y: 200, w: 168, h: 44, meta: { mindmap: { mapId: 'm1', parentId: null } } },
      c1: { id: 'c1', type: 'mindnode', x: 860, y: 150, w: 168, h: 44, meta: { mindmap: { mapId: 'm1', parentId: 'r' } } },
      c2: { id: 'c2', type: 'mindnode', x: 860, y: 250, w: 168, h: 44, meta: { mindmap: { mapId: 'm1', parentId: 'r' } } },
    }
    const res = expandMoveTargets(['doc', 'r'], shapes)
    expect(res.error).toBeUndefined()
    expect(res.targets).toEqual(['doc', 'r', 'c1', 'c2'])
    expect(res.expandedMindmapCount).toBe(2)
    expect(res.mindmapNodeCount).toBe(3)
  })

  it('refuses moving bound arrows alone, and drops them when moving alongside their shapes', () => {
    const shapes = {
      a: { id: 'a', type: 'note', x: 0, y: 0, w: 200, h: 200 },
      b: { id: 'b', type: 'note', x: 300, y: 0, w: 200, h: 200 },
      arr: { id: 'arr', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
    }
    expect(expandMoveTargets(['arr'], shapes).error).toMatch(/bound arrows follow/i)
    expect(expandMoveTargets(['a', 'arr', 'b'], shapes).targets).toEqual(['a', 'b'])
  })

  const groupBoard = () => ({
    g: { id: 'g', type: 'group', parentId: null, x: 100, y: 100, w: 500, h: 200, props: { label: 'Ideas' } },
    a: { id: 'a', type: 'note', parentId: 'g', x: 100, y: 100, w: 200, h: 200 },
    b: { id: 'b', type: 'note', parentId: 'g', x: 400, y: 100, w: 200, h: 200 },
    arr: { id: 'arr', type: 'arrow', parentId: 'g', x: 300, y: 200, w: 100, h: 1, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
    lone: { id: 'lone', type: 'note', x: 900, y: 100, w: 200, h: 200 },
  })

  it('moves a group id together with everything in it, leaving bound arrows to follow', () => {
    const res = expandMoveTargets(['g'], groupBoard())
    expect(res.targets).toEqual(['g', 'a', 'b'])
    expect(res.expandedGroupCount).toBe(0)
  })

  it('expands a grouped item to its whole group so it is never ripped out', () => {
    const res = expandMoveTargets(['a', 'lone'], groupBoard())
    expect(res.targets).toEqual(['g', 'a', 'b', 'lone'])
    expect(res.expandedGroupCount).toBe(2)
  })

  it('does not count a group the model named itself as expanded', () => {
    const res = expandMoveTargets(['g', 'a'], groupBoard())
    expect(res.targets).toEqual(['g', 'a', 'b'])
    expect(res.expandedGroupCount).toBe(0)
  })

  it('climbs nested groups to the outermost one', () => {
    const shapes = {
      outer: { id: 'outer', type: 'group', x: 0, y: 0, w: 900, h: 300 },
      inner: { id: 'inner', type: 'group', parentId: 'outer', x: 0, y: 0, w: 500, h: 200 },
      a: { id: 'a', type: 'note', parentId: 'inner', x: 0, y: 0, w: 200, h: 200 },
      b: { id: 'b', type: 'note', parentId: 'inner', x: 300, y: 0, w: 200, h: 200 },
      c: { id: 'c', type: 'note', parentId: 'outer', x: 700, y: 100, w: 200, h: 200 },
    }
    expect(outermostGroupOf('a', shapes)).toBe('outer')
    const res = expandMoveTargets(['a'], shapes)
    expect(new Set(res.targets)).toEqual(new Set(['outer', 'inner', 'a', 'b', 'c']))
    expect(res.targets[0]).toBe('outer')
    expect(res.expandedGroupCount).toBe(4)
  })

  it('moves an item inside a frame on its own: a frame is not a group', () => {
    const shapes = {
      frame: { id: 'frame', type: 'frame', x: 0, y: 0, w: 800, h: 400 },
      a: { id: 'a', type: 'note', parentId: 'frame', x: 40, y: 80, w: 200, h: 200 },
      b: { id: 'b', type: 'note', parentId: 'frame', x: 300, y: 80, w: 200, h: 200 },
    }
    const res = expandMoveTargets(['a'], shapes)
    expect(res.targets).toEqual(['a'])
    expect(res.expandedGroupCount).toBe(0)
    expect(outermostGroupOf('a', shapes)).toBeNull()
  })

  it('stops climbing at a frame between groups', () => {
    const shapes = {
      top: { id: 'top', type: 'group', x: 0, y: 0, w: 2000, h: 900 },
      frame: { id: 'frame', type: 'frame', parentId: 'top', x: 0, y: 0, w: 900, h: 600 },
      g: { id: 'g', type: 'group', parentId: 'frame', x: 40, y: 80, w: 500, h: 200 },
      a: { id: 'a', type: 'note', parentId: 'g', x: 40, y: 80, w: 200, h: 200 },
    }
    expect(outermostGroupOf('a', shapes)).toBe('g')
  })

  it('keeps a grouped mind-map whole by moving its group', () => {
    const shapes = {
      g: { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 200 },
      r: { id: 'r', type: 'mindnode', parentId: 'g', x: 0, y: 0, w: 168, h: 44, meta: { mindmap: { mapId: 'm1', parentId: null } } },
      c: { id: 'c', type: 'mindnode', parentId: 'g', x: 300, y: 0, w: 168, h: 44, meta: { mindmap: { mapId: 'm1', parentId: 'r' } } },
    }
    expect(expandMoveTargets(['c'], shapes).targets).toEqual(['g', 'r', 'c'])
  })
})

describe('planSpatialMove', () => {
  it('moves an image cleanly below a document when notes block the right side', () => {
    const shapes = {
      doc: { id: 'doc', type: 'document', x: 100, y: 200, w: 600, h: 700 },
      img: { id: 'img', type: 'image', x: 760, y: 200, w: 400, h: 300 },
      note: { id: 'note', type: 'note', x: 1220, y: 200, w: 240, h: 240 },
    }
    const plan = planSpatialMove({ targets: ['img'], shapes, anchorId: 'doc', side: 'below' })
    expect(plan.error).toBeUndefined()
    const landed = { x: shapes.img.x + plan.dx, y: shapes.img.y + plan.dy, w: shapes.img.w, h: shapes.img.h }
    expect(plan.spot.side).toBe('below')
    expect(landed.x).toBe(100)
    expect(landed.y).toBeGreaterThanOrEqual(200 + 700 + 48)
    expect(rectsIntersect(landed, shapes.doc, 0)).toBe(false)
    expect(rectsIntersect(landed, shapes.note, 0)).toBe(false)
  })

  it('moves a frame and accounts for its children when checking collisions', () => {
    const shapes = {
      doc: { id: 'doc', type: 'document', x: 100, y: 100, w: 500, h: 600 },
      frame: { id: 'frame', type: 'frame', x: 700, y: 100, w: 400, h: 300 },
      child: { id: 'child', type: 'note', parentId: 'frame', x: 740, y: 160, w: 200, h: 200 },
    }
    const plan = planSpatialMove({ targets: ['frame'], shapes, anchorId: 'doc', side: 'left' })
    expect(plan.error).toBeUndefined()
    const landed = { x: shapes.frame.x + plan.dx, y: shapes.frame.y + plan.dy, w: shapes.frame.w, h: shapes.frame.h }
    expect(plan.spot.side).toBe('left')
    expect(landed.x + landed.w).toBeLessThanOrEqual(shapes.doc.x - 48)
  })

  it('measures a group by its items and lands the whole group clear of the anchor', () => {
    const shapes = {
      doc: { id: 'doc', type: 'document', x: 0, y: 0, w: 500, h: 600 },
      g: { id: 'g', type: 'group', x: 700, y: 0, w: 500, h: 200 },
      a: { id: 'a', type: 'note', parentId: 'g', x: 700, y: 0, w: 200, h: 200 },
      b: { id: 'b', type: 'note', parentId: 'g', x: 1000, y: 0, w: 200, h: 200 },
    }
    const plan = planSpatialMove({ targets: ['g'], shapes, anchorId: 'doc', side: 'below' })
    expect(plan.error).toBeUndefined()
    const landed = { x: shapes.g.x + plan.dx, y: shapes.g.y + plan.dy, w: shapes.g.w, h: shapes.g.h }
    expect(landed.y).toBeGreaterThanOrEqual(600 + 48)
    expect(rectsIntersect(landed, shapes.doc, 0)).toBe(false)
  })
})
