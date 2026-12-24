import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shapesSentToBack } from '../src/canvas-engine/core/boardRules.js'
import { withFrameDescendants } from '../src/canvas-engine/core/zOrder.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { alignShapes, distributeShapes } from '../src/canvas-engine/layout/arrangeShapes.js'
import { layoutPatches, solveLayout } from '../src/canvas-engine/layout/flowLayout.js'
import { startLayoutController } from '../src/canvas-engine/layout/layoutController.js'
import { pasteShapeCopies } from '../src/canvas-engine/utils/pasteShapeCopies.js'
import { deleteShapesCommand, history, updateShapesCommand } from '../src/canvas-engine/core/history.js'
import { arrowPageBounds } from '../src/canvas-engine/utils/connectorGeometry.js'
import { inferArrowParentId } from '../src/canvas-engine/utils/arrowFrameParent.js'
import * as arrowFrameParent from '../src/canvas-engine/utils/arrowFrameParent.js'
import * as ArrowLayerModule from '../src/canvas-engine/rendering/ArrowLayer.jsx'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'

const s = () => useCanvasStore.getState()

beforeEach(() => {
  s().reset()
  history.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('UX-89: withFrameDescendants always emits containers before descendants', () => {
  const shapes = {
    frame: { id: 'frame', parentId: null, type: 'frame', zIndex: 2 },
    sticky: { id: 'sticky', parentId: 'frame', type: 'note', zIndex: 3 },
    circle: { id: 'circle', parentId: 'frame', type: 'primitive', zIndex: 5 },
    note: { id: 'note', parentId: null, type: 'note', zIndex: 8 },
  }

  it('orders frame before its children even when child is passed first', () => {
    expect(withFrameDescendants(shapes, ['circle', 'frame'])).toEqual(['frame', 'sticky', 'circle'])
  })

  it('keeps unrelated sibling outside the frame block while placing frame before child', () => {
    expect(withFrameDescendants(shapes, ['circle', 'note', 'frame'])).toEqual(['note', 'frame', 'sticky', 'circle'])
  })

  it('emits nested containers before their descendants even when zIndex is inverted', () => {
    const nested = {
      outer: { id: 'outer', parentId: null, type: 'frame', zIndex: 1 },
      inner: { id: 'inner', parentId: 'outer', type: 'frame', zIndex: 10 },
      innerChild: { id: 'innerChild', parentId: 'inner', type: 'note', zIndex: 5 },
    }
    for (const input of [
      ['innerChild', 'outer'],
      ['innerChild', 'inner', 'outer'],
    ]) {
      const out = withFrameDescendants(nested, input)
      expect(out.indexOf('outer')).toBeLessThan(out.indexOf('inner'))
      expect(out.indexOf('inner')).toBeLessThan(out.indexOf('innerChild'))
      expect(out).toHaveLength(3)
    }
  })

  it('emits group before its members even when a member is passed first', () => {
    const grouped = {
      G: { id: 'G', parentId: null, type: 'group', zIndex: 1 },
      a: { id: 'a', parentId: 'G', type: 'note', zIndex: 3 },
      b: { id: 'b', parentId: 'G', type: 'note', zIndex: 4 },
    }
    expect(withFrameDescendants(grouped, ['a', 'G'])).toEqual(['G', 'a', 'b'])
  })

  it('keeps child above frame on bring to front and send to back regardless of id order', () => {
    s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 500, h: 500, props: { label: 'F' } })
    s().addShape({ id: 'circle-1', type: 'primitive', parentId: 'frame-1', x: 50, y: 50, w: 60, h: 60, props: {} })
    s().addShape({ id: 'other-1', type: 'note', x: 600, y: 50, w: 120, h: 80, props: { content: 'O' } })

    s().bringToFront(['circle-1', 'frame-1'])
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['frame-1'].zIndex)

    s().applyBoardRule('Send to back', board => ({ shapes: shapesSentToBack(board, ['circle-1', 'frame-1']) }))
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['frame-1'].zIndex)
  })

  it('handles parent cycles safely without looping or dropping shapes', () => {
    const cyclic = {
      G1: { id: 'G1', parentId: 'G2', type: 'group', zIndex: 1 },
      G2: { id: 'G2', parentId: 'G1', type: 'group', zIndex: 2 },
    }
    const out = withFrameDescendants(cyclic, ['G1', 'G2'])
    expect(out.sort()).toEqual(['G1', 'G2'])
  })
})

describe('UX-72: arrangeShapes skips locked shapes, preserves frame children, refreshes bound arrows', () => {
  it('alignShapes skips locked shapes and fails cleanly when fewer than two unlocked remain', () => {
    const adapter = createCanvasAdapter()
    s().addShape({ id: 'locked', type: 'note', x: 10, y: 10, w: 100, h: 50, locked: true, props: {} })
    s().addShape({ id: 'a', type: 'note', x: 100, y: 10, w: 100, h: 50, props: {} })
    s().addShape({ id: 'b', type: 'note', x: 250, y: 80, w: 100, h: 50, props: {} })

    const res = alignShapes(adapter, ['locked', 'a', 'b'], 'left')
    expect(res.success).toBe(true)
    expect(s().shapes.locked.x).toBe(10)
    expect(s().shapes.a.x).toBe(100)
    expect(s().shapes.b.x).toBe(100)

    const tooFew = alignShapes(adapter, ['locked', 'a'], 'left')
    expect(tooFew.success).toBe(false)
    expect(s().shapes.locked.x).toBe(10)
  })

  it('distributeShapes skips locked shapes and fails cleanly when fewer than three unlocked remain', () => {
    const adapter = createCanvasAdapter()
    s().addShape({ id: 'locked', type: 'note', x: 0, y: 0, w: 50, h: 50, locked: true, props: {} })
    s().addShape({ id: 'a', type: 'note', x: 100, y: 0, w: 50, h: 50, props: {} })
    s().addShape({ id: 'b', type: 'note', x: 170, y: 0, w: 50, h: 50, props: {} })
    s().addShape({ id: 'c', type: 'note', x: 400, y: 0, w: 50, h: 50, props: {} })

    const res = distributeShapes(adapter, ['locked', 'a', 'b', 'c'], 'horizontal')
    expect(res.success).toBe(true)
    expect(s().shapes.locked.x).toBe(0)
    expect(s().shapes.b.x).toBe(250)

    const tooFew = distributeShapes(adapter, ['locked', 'a', 'b'], 'horizontal')
    expect(tooFew.success).toBe(false)
  })

  it('moves frame descendants together when aligning or distributing a frame (even if child is also selected)', () => {
    const adapter = createCanvasAdapter()
    s().addShape({ id: 'F', type: 'frame', x: 200, y: 100, w: 300, h: 200, props: {} })
    s().addShape({ id: 'child', type: 'note', parentId: 'F', x: 230, y: 140, w: 80, h: 60, props: {} })
    s().addShape({ id: 'other', type: 'note', x: 50, y: 100, w: 80, h: 60, props: {} })

    alignShapes(adapter, ['F', 'child', 'other'], 'left')
    expect(s().shapes.F.x).toBe(50)
    expect(s().shapes.child.x).toBe(80)
    expect(s().shapes.child.parentId).toBe('F')
  })

  it('moves unselected frame children exactly once during Em batch align (no double-carry)', async () => {
    s().addShape({ id: 'F1', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: {} })
    s().addShape({ id: 'F1-child', type: 'note', parentId: 'F1', x: 24, y: 40, w: 80, h: 60, props: {} })
    s().addShape({ id: 'F2', type: 'frame', x: 400, y: 200, w: 300, h: 200, props: {} })
    s().addShape({ id: 'F2-child', type: 'note', parentId: 'F2', x: 424, y: 240, w: 80, h: 60, props: {} })

    await executeEmCanvasAction(createCanvasAdapter(null), 'batch', {
      batch: {
        id: 'ux72-no-double-carry',
        operations: [{ actionType: 'manipulate', params: { operation: 'align', targets: ['F1', 'F2'], params: { alignment: 'top' } } }],
      },
    })

    expect(s().shapes.F2.y).toBe(0)
    expect(s().shapes['F2-child'].y).toBe(40)
    expect(s().shapes['F2-child'].parentId).toBe('F2')
  })

  it('detaches a frame child moved outside its static parent frame, keeping siblings inside parented', () => {
    const adapter = createCanvasAdapter()
    s().addShape({ id: 'F', type: 'frame', x: 0, y: 0, w: 200, h: 200, props: {} })
    s().addShape({ id: 'inside1', type: 'note', parentId: 'F', x: 20, y: 20, w: 60, h: 60, props: {} })
    s().addShape({ id: 'inside2', type: 'note', parentId: 'F', x: 100, y: 40, w: 60, h: 60, props: {} })
    s().addShape({ id: 'outside', type: 'note', x: 600, y: 20, w: 60, h: 60, props: {} })

    alignShapes(adapter, ['inside1', 'inside2'], 'top')
    expect(s().shapes.inside1.parentId).toBe('F')
    expect(s().shapes.inside2.parentId).toBe('F')

    alignShapes(adapter, ['inside1', 'outside'], 'right')
    expect(s().shapes.inside1.x).toBe(600)
    expect(s().shapes.inside1.parentId).toBeNull()
  })

  it('recomputes bound arrow stored bounds cleanly and ignores stale arrow box when aligning', () => {
    const adapter = createCanvasAdapter()
    s().addShape({ id: 'a', type: 'note', x: 100, y: 100, w: 80, h: 60, props: {} })
    s().addShape({ id: 'b', type: 'note', x: 400, y: 260, w: 80, h: 60, props: {} })
    s().addShape({
      id: 'arr',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 1,
        startBinding: { shapeId: 'a' },
        endBinding: { shapeId: 'b' },
      },
    })

    alignShapes(adapter, ['a', 'b', 'arr'], 'left')
    expect(s().shapes.a.x).toBe(100)
    expect(s().shapes.b.x).toBe(100)

    const resolved = arrowPageBounds(s().shapes.arr, s().shapes)
    expect(s().shapes.arr.x).toBeCloseTo(resolved.x, 1)
    expect(s().shapes.arr.y).toBeCloseTo(resolved.y, 1)
    expect(s().shapes.arr.w).toBeCloseTo(Math.max(resolved.w, 1), 1)
    expect(s().shapes.arr.h).toBeCloseTo(Math.max(resolved.h, 1), 1)
  })
})

describe('UX-73: flowLayout and layoutController avoid group thrash, keep ignored children, and prevent 1px grow collapse', () => {
  it('never emits w/h patches for grouped children and settles in one pass without thrashing', () => {
    s().addShape({ id: 'F', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { layout: { mode: 'stack', align: 'stretch', gap: 10, padding: 10 } } })
    s().addShape({ id: 'a', type: 'note', parentId: 'F', x: 10, y: 10, w: 80, h: 40, props: {} })
    s().addShape({ id: 'b', type: 'note', parentId: 'F', x: 120, y: 10, w: 80, h: 40, props: {} })
    const gid = s().groupShapes(['a', 'b'])

    const patches = layoutPatches(Object.values(s().shapes))
    const gPatch = patches.find((p) => p.id === gid)
    if (gPatch) {
      expect(gPatch.w).toBeUndefined()
      expect(gPatch.h).toBeUndefined()
    }

    if (patches.length) s().updateShapes(patches)
    expect(layoutPatches(Object.values(s().shapes))).toEqual([])
  })

  it('halts oscillation in startLayoutController when a signature repeats', () => {
    vi.useFakeTimers()
    const rafQueue = []
    vi.stubGlobal('requestAnimationFrame', (fn) => {
      rafQueue.push(fn)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    let listeners = new Set()
    let calls = 0
    const fakeState = {
      isDragging: false,
      shapes: {
        F: { id: 'F', type: 'frame', x: 0, y: 0, w: 400, h: 200, props: { layout: { mode: 'stack', gap: 10, padding: 10 } } },
        k: { id: 'k', type: 'primitive', parentId: 'F', x: 50, y: 50, w: 100, h: 40, props: {} },
      },
      updateShapes: () => {
        calls += 1
        // Simulate a conflicting external refit that keeps the exact same box
        fakeState.shapes = { ...fakeState.shapes }
        for (const fn of listeners) fn(fakeState.shapes)
      },
    }
    const fakeStore = {
      getState: () => fakeState,
      subscribe: (selector, cb) => {
        let prev = selector(fakeState)
        const wrapped = () => {
          const next = selector(fakeState)
          if (Object.is(prev, next)) return
          prev = next
          cb(next)
        }
        listeners.add(wrapped)
        return () => listeners.delete(wrapped)
      },
    }

    const stop = startLayoutController(fakeStore)
    let ticks = 0
    while (rafQueue.length && ticks < 10) {
      const fn = rafQueue.shift()
      fn()
      ticks += 1
    }
    stop()
    expect(calls).toBe(1)
  })

  it('moves ignore and arrow children along with a nested layout frame', () => {
    const shapes = [
      { id: 'outer', type: 'frame', x: 0, y: 0, w: 500, h: 400, props: { layout: { mode: 'stack', gap: 20, padding: 10 } } },
      { id: 'top', type: 'primitive', parentId: 'outer', x: 10, y: 10, w: 480, h: 50, props: {} },
      { id: 'inner', type: 'frame', parentId: 'outer', x: 10, y: 10, w: 480, h: 100, props: { layout: { mode: 'stack', gap: 8, padding: 10 } } },
      { id: 'innerItem', type: 'primitive', parentId: 'inner', x: 20, y: 20, w: 460, h: 40, props: {} },
      { id: 'badge', type: 'primitive', parentId: 'inner', x: 420, y: 16, w: 40, h: 24, props: { layoutItem: { ignore: true } } },
      { id: 'arr', type: 'arrow', parentId: 'inner', x: 30, y: 30, w: 100, h: 20, props: {} },
    ]
    const out = solveLayout(shapes, 'outer')
    const dy = out.get('inner').y - 10
    expect(dy).toBe(70)
    expect(out.get('badge').y).toBe(16 + dy)
    expect(out.get('arr').y).toBe(30 + dy)

    const settled = shapes.map((sh) => ({ ...sh, ...(out.get(sh.id) || {}) }))
    expect(layoutPatches(settled)).toEqual([])
  })

  it('prevents overflowing row grow items from collapsing to 1px (free-standing and nested)', () => {
    const standalone = [
      { id: 'f', type: 'frame', x: 0, y: 0, w: 200, h: 100, props: { layout: { mode: 'stack', direction: 'row', gap: 10, padding: 0 } } },
      { id: 'a', type: 'primitive', parentId: 'f', x: 0, y: 0, w: 220, h: 40, props: {} },
      { id: 'b', type: 'primitive', parentId: 'f', x: 230, y: 0, w: 100, h: 40, props: { layoutItem: { grow: 1 } } },
    ]
    const outStandalone = solveLayout(standalone, 'f')
    expect(outStandalone.get('b').w).toBe(100)
    expect(outStandalone.get('f').w).toBe(330)
    const settledStandalone = standalone.map((sh) => ({ ...sh, ...(outStandalone.get(sh.id) || {}) }))
    expect(layoutPatches(settledStandalone)).toEqual([])

    const nested = [
      { id: 'outer', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { layout: { mode: 'stack', padding: 0, gap: 0 } } },
      { id: 'row', type: 'frame', parentId: 'outer', x: 0, y: 0, w: 300, h: 100, props: { layout: { mode: 'stack', direction: 'row', gap: 10, padding: 0 } } },
      { id: 'a', type: 'primitive', parentId: 'row', x: 0, y: 0, w: 280, h: 40, props: {} },
      { id: 'b', type: 'primitive', parentId: 'row', x: 290, y: 0, w: 100, h: 40, props: { layoutItem: { grow: 1 } } },
    ]
    const outNested = solveLayout(nested, 'outer')
    expect(outNested.get('b').w).toBeGreaterThan(40)
    const settledNested = nested.map((sh) => ({ ...sh, ...(outNested.get(sh.id) || {}) }))
    expect(layoutPatches(settledNested)).toEqual([])
  })
})

describe('UX-71: pasteShapeCopies remaps copied group arrows and preserves membership across Undo -> Redo', () => {
  function seedGroupWithArrow() {
    s().addShape({ id: 'a', type: 'note', x: 100, y: 100, w: 120, h: 80, props: { content: 'A' } })
    s().addShape({ id: 'b', type: 'note', x: 340, y: 100, w: 120, h: 80, props: { content: 'B' } })
    s().addShape({
      id: 'arr',
      type: 'arrow',
      x: 220,
      y: 140,
      w: 120,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 120,
        endY: 0,
        startBinding: { shapeId: 'a' },
        endBinding: { shapeId: 'b' },
      },
    })
    return s().groupShapes(['a', 'b'])
  }

  it('remaps internal arrow bindings, updates box, and survives child-first and unexpanded group paste + undo/redo', () => {
    const gid = seedGroupWithArrow()
    history.clear()

    const sh = s().shapes
    // Child-before-group order
    const { oldToNew } = pasteShapeCopies(useCanvasStore, [sh.arr, sh.b, sh.a, sh[gid]], { dx: 0, dy: 220, label: 'Duplicate' })
    const g2 = oldToNew.get(gid)
    const a2 = oldToNew.get('a')
    const b2 = oldToNew.get('b')
    const arr2 = oldToNew.get('arr')

    expect(s().shapes[a2].parentId).toBe(g2)
    expect(s().shapes[b2].parentId).toBe(g2)
    expect(s().shapes[arr2].parentId).toBe(g2)
    expect(s().shapes[arr2].props.startBinding.shapeId).toBe(a2)
    expect(s().shapes[arr2].props.endBinding.shapeId).toBe(b2)
    // Original arrow untouched
    expect(s().shapes.arr.props.startBinding.shapeId).toBe('a')
    expect(s().shapes.arr.props.endBinding.shapeId).toBe('b')
    // Box matches copied endpoints
    const expectedBounds = arrowPageBounds(s().shapes[arr2], s().shapes)
    expect(s().shapes[arr2].y).toBeCloseTo(expectedBounds.y, 1)

    // Undo -> Redo -> Undo -> Redo preserves membership and remapped arrow
    for (let i = 0; i < 2; i += 1) {
      history.undo()
      expect(s().shapes[g2]).toBeUndefined()
      expect(s().shapes[a2]).toBeUndefined()
      history.redo()
      expect(s().shapes[g2]).toBeDefined()
      expect(s().shapes[a2].parentId).toBe(g2)
      expect(s().shapes[b2].parentId).toBe(g2)
      expect(s().shapes[arr2].parentId).toBe(g2)
      expect(s().shapes[arr2].props.startBinding.shapeId).toBe(a2)
      expect(s().shapes[arr2].props.endBinding.shapeId).toBe(b2)
    }

    // Unexpanded single-group duplicate
    const { oldToNew: second } = pasteShapeCopies(useCanvasStore, [s().shapes[gid]], { dx: 0, dy: 440, label: 'Duplicate' })
    const g3 = second.get(gid)
    const a3 = second.get('a')
    const b3 = second.get('b')
    const arr3 = second.get('arr')
    expect(g3 && a3 && b3 && arr3).toBeTruthy()
    expect(s().shapes[arr3].props.startBinding.shapeId).toBe(a3)
    expect(s().shapes[arr3].props.endBinding.shapeId).toBe(b3)
    expect(s().shapes[arr3].parentId).toBe(g3)
  })

  it('deleteShapesCommand and updateShapesCommand read live state from Zustand store snapshots', () => {
    const gid = seedGroupWithArrow()
    history.clear()

    // Snapshot object passed (store.getState()) — must still restore intact group via live reads
    history.execute(updateShapesCommand(s(), [{ id: 'a', x: 140 }]))
    expect(s().shapes.a.x).toBe(140)
    history.undo()
    expect(s().shapes.a.x).toBe(100)
    history.redo()
    expect(s().shapes.a.x).toBe(140)

    history.execute(deleteShapesCommand(s(), ['b']))
    expect(s().shapes[gid]).toBeUndefined()
    history.undo()
    expect(s().shapes[gid]).toBeDefined()
    expect(s().shapes.a.parentId).toBe(gid)
    expect(s().shapes.b.parentId).toBe(gid)
  })
})

describe('UX-70: arrow clipping unclips cross-frame arrows and keeps grouped in-frame arrows clipped', () => {
  const shapes = {
    outer: { id: 'outer', type: 'frame', pageId: 'page-1', parentId: null, x: 0, y: 0, w: 600, h: 400, zIndex: 1 },
    inner: { id: 'inner', type: 'frame', pageId: 'page-1', parentId: 'outer', x: 20, y: 20, w: 220, h: 180, zIndex: 2 },
    G: { id: 'G', type: 'group', pageId: 'page-1', parentId: 'outer', x: 260, y: 40, w: 260, h: 100, zIndex: 3 },
    gA: { id: 'gA', type: 'note', pageId: 'page-1', parentId: 'G', x: 260, y: 40, w: 80, h: 60, zIndex: 4 },
    gB: { id: 'gB', type: 'note', pageId: 'page-1', parentId: 'G', x: 440, y: 40, w: 80, h: 60, zIndex: 5 },
    innerNote: { id: 'innerNote', type: 'note', pageId: 'page-1', parentId: 'inner', x: 40, y: 40, w: 80, h: 60, zIndex: 6 },
    outerNote: { id: 'outerNote', type: 'note', pageId: 'page-1', parentId: 'outer', x: 300, y: 240, w: 80, h: 60, zIndex: 7 },
    outside: { id: 'outside', type: 'note', pageId: 'page-1', parentId: null, x: 760, y: 60, w: 80, h: 60, zIndex: 8 },
  }

  it('keeps grouped in-frame arrow clipped to its enclosing frame', () => {
    const groupedArrow = {
      id: 'arr-grouped',
      type: 'arrow',
      pageId: 'page-1',
      parentId: 'G',
      x: 340,
      y: 70,
      w: 100,
      h: 1,
      props: { startBinding: { shapeId: 'gA' }, endBinding: { shapeId: 'gB' } },
    }
    expect(inferArrowParentId(groupedArrow, shapes)).toBe('outer')
    expect(arrowFrameParent.inferArrowClipFrameId?.(groupedArrow, shapes)).toBe('outer')
    const grouped = ArrowLayerModule.groupArrowsByFrame?.([groupedArrow], shapes)
    expect(grouped?.pageArrows).toEqual([])
    expect(grouped?.frameGroups?.[0]?.[0]).toBe('outer')
  })

  it('unclips an arrow leaving a frame even when arrow.parentId is the frame', () => {
    const leaving = {
      id: 'arr-leaving',
      type: 'arrow',
      pageId: 'page-1',
      parentId: 'outer',
      x: 300,
      y: 260,
      w: 460,
      h: 20,
      props: { startBinding: { shapeId: 'outerNote' }, endBinding: { shapeId: 'outside' } },
    }
    expect(inferArrowParentId(leaving, shapes)).toBe('outer')
    expect(arrowFrameParent.inferArrowClipFrameId?.(leaving, shapes)).toBe(null)
    const grouped = ArrowLayerModule.groupArrowsByFrame?.([leaving], shapes)
    expect(grouped?.pageArrows).toEqual([leaving])
    expect(grouped?.frameGroups).toEqual([])
  })

  it('unclips an arrow whose both endpoints sit outside its stale parentId frame', () => {
    const escaped = {
      id: 'arr-escaped',
      type: 'arrow',
      pageId: 'page-1',
      parentId: 'outer',
      x: 760,
      y: 80,
      w: 120,
      h: 20,
      props: { startX: 0, startY: 0, endX: 120, endY: 20 },
    }
    expect(arrowFrameParent.inferArrowClipFrameId?.(escaped, shapes)).toBe(null)
    const grouped = ArrowLayerModule.groupArrowsByFrame?.([escaped], shapes)
    expect(grouped?.pageArrows).toEqual([escaped])
  })

  it('unclips an arrow leaving a nested frame into its parent frame so inner clip does not slice it', () => {
    const nestedOut = {
      id: 'arr-nested-out',
      type: 'arrow',
      pageId: 'page-1',
      parentId: 'inner',
      x: 120,
      y: 80,
      w: 200,
      h: 160,
      props: { startBinding: { shapeId: 'innerNote' }, endBinding: { shapeId: 'outerNote' } },
    }
    expect(arrowFrameParent.inferArrowClipFrameId?.(nestedOut, shapes)).toBe(null)
    const grouped = ArrowLayerModule.groupArrowsByFrame?.([nestedOut], shapes)
    expect(grouped?.pageArrows).toEqual([nestedOut])
    expect(grouped?.frameGroups).toEqual([])
  })

  it('does not parent or clip arrows between sibling sub-frames inside a root frame', () => {
    const recipeBoard = {
      root: { id: 'root', type: 'frame', pageId: 'page-1', parentId: null, x: 0, y: 0, w: 900, h: 500, zIndex: 1 },
      screen1: { id: 'screen1', type: 'frame', pageId: 'page-1', parentId: 'root', x: 40, y: 40, w: 300, h: 400, zIndex: 2 },
      screen2: { id: 'screen2', type: 'frame', pageId: 'page-1', parentId: 'root', x: 460, y: 40, w: 300, h: 400, zIndex: 3 },
      link: { id: 'link', type: 'text', pageId: 'page-1', parentId: 'screen1', x: 80, y: 120, w: 120, h: 30, zIndex: 4 },
    }
    const betweenScreens = {
      id: 'arr-screens',
      type: 'arrow',
      pageId: 'page-1',
      parentId: null,
      x: 200,
      y: 135,
      w: 260,
      h: 1,
      props: { startBinding: { shapeId: 'link' }, endBinding: { shapeId: 'screen2' } },
    }
    expect(inferArrowParentId(betweenScreens, recipeBoard)).toBe(null)
    expect(arrowFrameParent.inferArrowClipFrameId?.(betweenScreens, recipeBoard)).toBe(null)
  })
})
