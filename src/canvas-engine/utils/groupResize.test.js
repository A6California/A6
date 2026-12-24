import { describe, expect, it } from 'vitest'
import { mayAdoptOnDrop } from '../core/boardRules.js'
import {
  GROUP_CHILD_MIN_SIZE,
  GROUP_MIN_SIZE,
  buildGroupResizeSnapshot,
  canGroupSelection,
  canUngroupSelection,
  currentGroupState,
  deepSelectTarget,
  drillInTarget,
  isInsideContainer,
  nearestGroupId,
  proportionalGroupBox,
  resolveGroupHit,
  resolveMarqueeIds,
  restoreGroupSnapshot,
  scaleGroupSnapshot,
  stepOutOfGroup,
} from './groupResize.js'

const box = (id, x, y, w, h, extra = {}) => ({ id, type: 'note', x, y, w, h, props: { fontSize: 14 }, ...extra })

/**
 * outer (group)
 *   ├─ a (note)
 *   └─ inner (group)
 *        ├─ b (note)
 *        └─ c (text)
 * frame F
 *   └─ fg (group) → d, e
 * loose (note)
 */
function board() {
  return {
    outer: { id: 'outer', type: 'group', x: 0, y: 0, w: 300, h: 200, props: {} },
    a: box('a', 0, 0, 100, 100, { parentId: 'outer' }),
    inner: { id: 'inner', type: 'group', x: 150, y: 50, w: 150, h: 150, parentId: 'outer', props: {} },
    b: box('b', 150, 50, 50, 50, { parentId: 'inner' }),
    c: box('c', 250, 150, 50, 50, { type: 'text', parentId: 'inner' }),
    F: { id: 'F', type: 'frame', x: 500, y: 0, w: 400, h: 400, props: {} },
    fg: { id: 'fg', type: 'group', x: 520, y: 20, w: 200, h: 100, parentId: 'F', props: {} },
    d: box('d', 520, 20, 50, 50, { parentId: 'fg' }),
    e: box('e', 670, 70, 50, 50, { parentId: 'fg' }),
    loose: box('loose', 1000, 0, 80, 80),
  }
}

describe('group membership', () => {
  it('walks parents through groups and frames', () => {
    const s = board()
    expect(isInsideContainer(s, 'b', 'outer')).toBe(true)
    expect(isInsideContainer(s, 'd', 'F')).toBe(true)
    expect(isInsideContainer(s, 'loose', 'outer')).toBe(false)
    expect(isInsideContainer(s, 'b', null)).toBe(false)
  })

  it('finds the nearest group', () => {
    const s = board()
    expect(nearestGroupId(s, 'b')).toBe('inner')
    expect(nearestGroupId(s, 'a')).toBe('outer')
    expect(nearestGroupId(s, 'loose')).toBe(null)
  })
})

describe('click targets', () => {
  it('a plain click on any member selects the outermost group', () => {
    const s = board()
    expect(resolveGroupHit(s, 'b')).toEqual({ targetId: 'outer', activeGroupId: null })
    expect(resolveGroupHit(s, 'a')).toEqual({ targetId: 'outer', activeGroupId: null })
    expect(resolveGroupHit(s, 'loose')).toEqual({ targetId: 'loose', activeGroupId: null })
  })

  it('inside a drilled group a click selects the direct child on the path', () => {
    const s = board()
    expect(resolveGroupHit(s, 'b', 'outer')).toEqual({ targetId: 'inner', activeGroupId: 'outer' })
    expect(resolveGroupHit(s, 'a', 'outer')).toEqual({ targetId: 'a', activeGroupId: 'outer' })
    expect(resolveGroupHit(s, 'b', 'inner')).toEqual({ targetId: 'b', activeGroupId: 'inner' })
  })

  it('a click outside the drilled group leaves it', () => {
    const s = board()
    expect(resolveGroupHit(s, 'loose', 'outer')).toEqual({ targetId: 'loose', activeGroupId: null })
    expect(resolveGroupHit(s, 'd', 'inner')).toEqual({ targetId: 'fg', activeGroupId: null })
  })

  it('Cmd+click deep-selects the leaf and drills into its own group', () => {
    const s = board()
    expect(deepSelectTarget(s, 'b')).toEqual({ targetId: 'b', activeGroupId: 'inner' })
    expect(deepSelectTarget(s, 'loose')).toEqual({ targetId: 'loose', activeGroupId: null })
  })
})

describe('double-click drill-in', () => {
  it('drills one level and selects the child under the pointer', () => {
    const s = board()
    expect(drillInTarget(s, 'b')).toEqual({ activeGroupId: 'outer', targetId: 'inner' })
    expect(drillInTarget(s, 'b', 'outer')).toEqual({ activeGroupId: 'inner', targetId: 'b' })
    expect(drillInTarget(s, 'a')).toEqual({ activeGroupId: 'outer', targetId: 'a' })
  })

  it('returns null once the leaf is reachable (edit as usual)', () => {
    const s = board()
    expect(drillInTarget(s, 'b', 'inner')).toBe(null)
    expect(drillInTarget(s, 'a', 'outer')).toBe(null)
    expect(drillInTarget(s, 'loose')).toBe(null)
  })
})

describe('marquee + Esc', () => {
  it('resolves marquee hits to deduplicated outermost groups, never group boxes', () => {
    const s = board()
    expect(resolveMarqueeIds(s, ['outer', 'a', 'b', 'c', 'loose'])).toEqual(['outer', 'loose'])
    expect(resolveMarqueeIds(s, ['outer', 'a', 'b', 'c'], 'outer')).toEqual(['a', 'inner'])
  })

  it('Esc steps out one level and selects the group it left', () => {
    const s = board()
    expect(stepOutOfGroup(s, 'inner')).toEqual({ activeGroupId: 'outer', selectId: 'inner' })
    expect(stepOutOfGroup(s, 'outer')).toEqual({ activeGroupId: null, selectId: 'outer' })
    expect(stepOutOfGroup(s, 'fg')).toEqual({ activeGroupId: null, selectId: 'fg' })
    expect(stepOutOfGroup(s, null)).toBe(null)
  })
})

describe('group / ungroup availability + drop adoption', () => {
  it('offers ⌘G for two or more live shapes', () => {
    const s = board()
    expect(canGroupSelection(s, ['a', 'loose'])).toBe(true)
    expect(canGroupSelection(s, new Set(['loose']))).toBe(false)
    expect(canGroupSelection(s, ['loose', 'gone'])).toBe(false)
  })

  it('offers ⇧⌘G for a group or a member of one', () => {
    const s = board()
    expect(canUngroupSelection(s, ['outer'])).toBe(true)
    expect(canUngroupSelection(s, ['b'])).toBe(true)
    expect(canUngroupSelection(s, ['loose', 'F'])).toBe(false)
  })

  it('never adopts frames or group members on drop', () => {
    const s = board()
    expect(mayAdoptOnDrop(s, s.loose)).toBe(true)
    expect(mayAdoptOnDrop(s, s.outer)).toBe(true)
    expect(mayAdoptOnDrop(s, s.a)).toBe(false)
    expect(mayAdoptOnDrop(s, s.F)).toBe(false)
    expect(mayAdoptOnDrop(s, null)).toBe(false)
  })
})

describe('proportionalGroupBox', () => {
  const OB = { x: 100, y: 100, w: 200, h: 100 }

  it('scales from the se corner, anchoring nw', () => {
    expect(proportionalGroupBox('se', OB, 200, 0)).toEqual({ x: 100, y: 100, w: 400, h: 200, scale: 2 })
  })

  it('uses the larger axis scale', () => {
    const next = proportionalGroupBox('se', OB, 20, 100)
    expect(next.scale).toBe(2)
    expect(next.w / next.h).toBe(2)
  })

  it('anchors the opposite corner for nw / ne / sw', () => {
    expect(proportionalGroupBox('nw', OB, -200, 0)).toMatchObject({ x: -100, y: 0, w: 400, h: 200 })
    expect(proportionalGroupBox('ne', OB, 200, 0)).toMatchObject({ x: 100, y: 0, w: 400, h: 200 })
    expect(proportionalGroupBox('sw', OB, -200, 0)).toMatchObject({ x: -100, y: 100, w: 400, h: 200 })
  })

  it('keeps the box at least GROUP_MIN_SIZE', () => {
    const next = proportionalGroupBox('se', OB, -1000, -1000)
    expect(Math.min(next.w, next.h)).toBeCloseTo(GROUP_MIN_SIZE)
    expect(next.x).toBe(100)
  })

  it('handles edge anchors on one axis', () => {
    expect(proportionalGroupBox('e', OB, 200, 999)).toMatchObject({ w: 400, h: 200 })
    expect(proportionalGroupBox('n', OB, 0, -100)).toMatchObject({ y: 0, w: 400, h: 200 })
  })
})

describe('scaleGroupSnapshot', () => {
  it('scales child boxes and positions but never font sizes', () => {
    const s = board()
    const targets = ['outer', 'a', 'inner', 'b', 'c'].map((id) => s[id])
    const snap = buildGroupResizeSnapshot(targets, { x: 0, y: 0, w: 300, h: 200 })
    const out = scaleGroupSnapshot(snap, { x: 0, y: 0, w: 600, h: 400 })
    const byId = Object.fromEntries(out.map((u) => [u.id, u]))
    expect(byId.outer).toEqual({ id: 'outer', x: 0, y: 0, w: 600, h: 400 })
    expect(byId.b).toEqual({ id: 'b', x: 300, y: 100, w: 100, h: 100 })
    expect(byId.c).toEqual({ id: 'c', x: 500, y: 300, w: 100, h: 100 })
    for (const u of out) expect(u.props).toBeUndefined()
  })

  it('clamps tiny children to the minimum size', () => {
    const s = { a: box('a', 0, 0, 10, 10) }
    const snap = buildGroupResizeSnapshot([s.a], { x: 0, y: 0, w: 100, h: 100 })
    const [u] = scaleGroupSnapshot(snap, { x: 0, y: 0, w: 20, h: 20 })
    expect(u.w).toBe(GROUP_CHILD_MIN_SIZE)
    expect(u.h).toBe(GROUP_CHILD_MIN_SIZE)
  })

  it('translates mind-map nodes rigidly with the map corner', () => {
    const node = (id, x, y) => ({
      id, type: 'mindnode', x, y, w: 120, h: 40, props: {},
      meta: { mindmap: { mapId: 'm1' } },
    })
    const shapes = [node('r', 100, 100), node('k', 300, 160), box('n', 0, 0, 50, 50)]
    const snap = buildGroupResizeSnapshot(shapes, { x: 0, y: 0, w: 420, h: 200 })
    const out = scaleGroupSnapshot(snap, { x: 0, y: 0, w: 840, h: 400 })
    const byId = Object.fromEntries(out.map((u) => [u.id, u]))
    expect(byId.r).toEqual({ id: 'r', x: 200, y: 200 })
    expect(byId.k).toEqual({ id: 'k', x: 400, y: 260 })
    expect(byId.n).toMatchObject({ w: 100, h: 100 })
  })

  it('scales loose arrow ends and leaves bound ends to their shapes', () => {
    const arrow = {
      id: 'ar', type: 'arrow', x: 10, y: 10, w: 100, h: 50,
      props: { startX: 0, startY: 0, endX: 100, endY: 50, endBinding: { shapeId: 'a' } },
    }
    const snap = buildGroupResizeSnapshot([arrow], { x: 0, y: 0, w: 200, h: 100 })
    const [u] = scaleGroupSnapshot(snap, { x: 0, y: 0, w: 400, h: 200 })
    expect(u).toMatchObject({ x: 20, y: 20, w: 200, h: 100 })
    expect(u.props).toEqual({ startX: 0, startY: 0 })
  })

  it('scales line points', () => {
    const line = { id: 'ln', type: 'line', x: 0, y: 0, w: 100, h: 0, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] } }
    const snap = buildGroupResizeSnapshot([line], { x: 0, y: 0, w: 100, h: 100 })
    const [u] = scaleGroupSnapshot(snap, { x: 0, y: 0, w: 300, h: 300 })
    expect(u.props.points).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }])
    expect(u.h).toBe(1)
  })
})

describe('undo / redo patches', () => {
  it('restores the exact pre-resize state and replays the current one', () => {
    const line = { id: 'ln', type: 'line', x: 5, y: 5, w: 100, h: 20, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] } }
    const note = box('n', 0, 0, 50, 50)
    const snap = buildGroupResizeSnapshot([line, note, note], { x: 0, y: 0, w: 105, h: 50 })
    expect(snap.shapes).toHaveLength(2)
    const restored = restoreGroupSnapshot(snap)
    expect(restored[0]).toEqual({ id: 'ln', x: 5, y: 5, w: 100, h: 20, props: { points: line.props.points } })
    expect(restored[1]).toEqual({ id: 'n', x: 0, y: 0, w: 50, h: 50 })

    const moved = { ln: { ...line, x: 9 }, n: { ...note, w: 70 } }
    const redo = currentGroupState(moved, snap)
    expect(redo[0].x).toBe(9)
    expect(redo[1]).toEqual({ id: 'n', x: 0, y: 0, w: 70, h: 50 })
  })
})
