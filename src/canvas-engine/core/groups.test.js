import { describe, it, expect } from 'vitest'
import {
  computeGroupBounds,
  dissolveGroupsWithReport,
  dissolveUnderpopulatedGroups,
  expandGroupMembers,
  getContainerDescendants,
  getGroupAncestors,
  getOutermostGroup,
  isContainer,
  isGroup,
  planGroupMembers,
  refitGroupAncestors,
} from './groups.js'

const box = (id, x, y, w, h, extra = {}) => ({ id, type: 'note', x, y, w, h, zIndex: 1, parentId: null, props: {}, meta: {}, ...extra })
const group = (id, parentId = null, extra = {}) => ({ id, type: 'group', x: 0, y: 0, w: 0, h: 0, zIndex: 0, parentId, props: {}, meta: {}, ...extra })
const map = (...shapes) => Object.fromEntries(shapes.map(s => [s.id, s]))

describe('isGroup / isContainer', () => {
  it('tells groups and containers apart', () => {
    expect(isGroup({ type: 'group' })).toBe(true)
    expect(isGroup({ type: 'frame' })).toBe(false)
    expect(isGroup(null)).toBe(false)
    expect(isContainer({ type: 'frame' })).toBe(true)
    expect(isContainer({ type: 'group' })).toBe(true)
    expect(isContainer({ type: 'note' })).toBe(false)
    expect(isContainer(undefined)).toBe(false)
  })
})

describe('tree reading', () => {
  // frame F > group G > (a, group H > (b, c))
  const shapes = map(
    { ...box('F', 0, 0, 1000, 1000), type: 'frame' },
    group('G', 'F'),
    box('a', 10, 10, 50, 50, { parentId: 'G' }),
    group('H', 'G'),
    box('b', 100, 100, 50, 50, { parentId: 'H' }),
    box('c', 200, 200, 50, 50, { parentId: 'H' }),
    box('loose', 900, 900, 10, 10),
  )

  it('getContainerDescendants walks frames and groups', () => {
    expect(getContainerDescendants(shapes, 'F').map(s => s.id).sort()).toEqual(['G', 'H', 'a', 'b', 'c'])
    expect(getContainerDescendants(shapes, 'H').map(s => s.id).sort()).toEqual(['b', 'c'])
    expect(getContainerDescendants(shapes, 'loose')).toEqual([])
  })

  it('getGroupAncestors goes innermost first and stops at a frame', () => {
    expect(getGroupAncestors(shapes, 'b')).toEqual(['H', 'G'])
    expect(getGroupAncestors(shapes, 'a')).toEqual(['G'])
    expect(getGroupAncestors(shapes, 'G')).toEqual([])
    expect(getGroupAncestors(shapes, 'loose')).toEqual([])
  })

  it('getOutermostGroup selects the top group, or the direct child of the active group', () => {
    expect(getOutermostGroup(shapes, 'b')).toBe('G')
    expect(getOutermostGroup(shapes, 'a')).toBe('G')
    expect(getOutermostGroup(shapes, 'loose')).toBe('loose')
    expect(getOutermostGroup(shapes, 'b', 'G')).toBe('H')
    expect(getOutermostGroup(shapes, 'b', 'H')).toBe('b')
    expect(getOutermostGroup(shapes, 'a', 'G')).toBe('a')
    // An active group that does not hold the shape is ignored.
    expect(getOutermostGroup(shapes, 'loose', 'G')).toBe('loose')
    expect(getOutermostGroup(shapes, 'missing')).toBe('missing')
  })

  it('survives a parent cycle', () => {
    const loop = map(group('X', 'Y'), group('Y', 'X'))
    expect(getGroupAncestors(loop, 'X')).toEqual(['Y'])
    expect(getContainerDescendants(loop, 'X').map(s => s.id)).toEqual(['Y'])
  })
})

describe('expandGroupMembers', () => {
  it('pulls in every node of a mind map from one node', () => {
    const mm = (id) => ({ ...box(id, 0, 0, 10, 10), type: 'mindnode', meta: { mindmap: { mapId: 'm1' } } })
    const shapes = map(mm('n1'), mm('n2'), mm('n3'), box('note', 0, 0, 5, 5))
    expect(expandGroupMembers(shapes, ['n2', 'note']).sort()).toEqual(['n1', 'n2', 'n3', 'note'])
  })

  it('keeps only the top-level item when a group and its child are both given', () => {
    const shapes = map(group('G'), box('a', 0, 0, 1, 1, { parentId: 'G' }), box('b', 0, 0, 1, 1))
    expect(expandGroupMembers(shapes, ['a', 'G', 'b'])).toEqual(['G', 'b'])
  })

  it('adds arrows bound at both ends inside the members (or their contents)', () => {
    const arrow = (id, from, to) => ({ ...box(id, 0, 0, 1, 1), type: 'arrow', props: { startBinding: { shapeId: from }, endBinding: { shapeId: to } } })
    const shapes = map(
      group('G'),
      box('a', 0, 0, 1, 1, { parentId: 'G' }),
      box('b', 0, 0, 1, 1),
      box('c', 0, 0, 1, 1),
      arrow('in', 'a', 'b'),
      arrow('out', 'b', 'c'),
      { ...box('half', 0, 0, 1, 1), type: 'arrow', props: { startBinding: { shapeId: 'a' } } },
    )
    const plan = planGroupMembers(shapes, ['G', 'b'])
    expect(plan.members).toEqual(['G', 'b'])
    expect(plan.arrows).toEqual(['in'])
    expect(expandGroupMembers(shapes, ['G', 'b'])).toEqual(['G', 'b', 'in'])
  })

  it('ignores ids that do not exist and duplicates', () => {
    const shapes = map(box('a', 0, 0, 1, 1))
    expect(expandGroupMembers(shapes, ['a', 'a', 'ghost'])).toEqual(['a'])
  })
})

describe('computeGroupBounds / refitGroupAncestors', () => {
  it('is the tight union of the members, through nested groups', () => {
    const shapes = map(
      group('G'),
      box('a', 10, 20, 30, 40, { parentId: 'G' }),
      group('H', 'G', { x: -999, y: -999, w: 1, h: 1 }),
      box('b', 100, 0, 10, 10, { parentId: 'H' }),
    )
    expect(computeGroupBounds(shapes, 'G')).toEqual({ x: 10, y: 0, w: 100, h: 60 })
    expect(computeGroupBounds(shapes, 'H')).toEqual({ x: 100, y: 0, w: 10, h: 10 })
  })

  it('counts a bound arrow by its resolved ends', () => {
    const shapes = map(
      group('G'),
      box('a', 0, 0, 10, 10, { parentId: 'G' }),
      box('b', 100, 100, 10, 10, { parentId: 'G' }),
      { ...box('arr', 0, 0, 1, 1, { parentId: 'G' }), type: 'arrow', props: { startX: 0, startY: 0, endX: 300, endY: 0 } },
    )
    const bounds = computeGroupBounds(shapes, 'G')
    expect(bounds.x).toBe(0)
    expect(bounds.w).toBeGreaterThanOrEqual(300)
  })

  it('is null for an empty group', () => {
    expect(computeGroupBounds(map(group('G')), 'G')).toBeNull()
  })

  it('refits a group and every group above it, leaving the rest', () => {
    const shapes = map(
      group('G'),
      group('H', 'G'),
      box('a', 0, 0, 10, 10, { parentId: 'H' }),
      box('b', 50, 50, 10, 10, { parentId: 'H' }),
      box('c', -20, 0, 5, 5, { parentId: 'G' }),
      group('Other', null, { x: 7, y: 7, w: 7, h: 7 }),
    )
    const next = refitGroupAncestors(shapes, ['a'])
    expect(next.H).toMatchObject({ x: 0, y: 0, w: 60, h: 60 })
    expect(next.G).toMatchObject({ x: -20, y: 0, w: 80, h: 60 })
    expect(next.Other).toBe(shapes.Other)
    // Nothing to change → the same map.
    expect(refitGroupAncestors(next, ['a'])).toBe(next)
    expect(refitGroupAncestors(next, ['nobody'])).toBe(next)
  })
})

describe('dissolveUnderpopulatedGroups', () => {
  it('dissolves a group left with one member, promoting it to the group parent', () => {
    const shapes = map(
      { ...box('F', 0, 0, 500, 500), type: 'frame' },
      group('G', 'F'),
      box('a', 0, 0, 1, 1, { parentId: 'G' }),
      { ...box('arr', 0, 0, 1, 1, { parentId: 'G' }), type: 'arrow', props: {} },
    )
    const next = dissolveUnderpopulatedGroups(shapes, ['G'])
    expect(next.G).toBeUndefined()
    expect(next.a.parentId).toBe('F')
    expect(next.arr.parentId).toBe('F')
  })

  it('keeps a group with two members, and returns the same map', () => {
    const shapes = map(group('G'), box('a', 0, 0, 1, 1, { parentId: 'G' }), box('b', 0, 0, 1, 1, { parentId: 'G' }))
    expect(dissolveUnderpopulatedGroups(shapes, ['G'])).toBe(shapes)
  })

  it('checks the parent group too, and reports what it did', () => {
    // P holds G and x; G holds nothing → G goes, then P (x alone) goes.
    const shapes = map(group('P'), group('G', 'P'), box('x', 0, 0, 1, 1, { parentId: 'P' }))
    const { shapes: next, dissolved } = dissolveGroupsWithReport(shapes, ['G'])
    expect(next.G).toBeUndefined()
    expect(next.P).toBeUndefined()
    expect(next.x.parentId).toBeNull()
    expect(dissolved.map(d => d.group.id)).toEqual(['G', 'P'])
    expect(dissolved[1].promotedIds).toEqual(['x'])
  })

  it('ignores ids that are not groups', () => {
    const shapes = map(box('a', 0, 0, 1, 1))
    expect(dissolveUnderpopulatedGroups(shapes, ['a', 'ghost'])).toBe(shapes)
  })
})
