import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { withHistory } from '../src/canvas-engine/mindmap/history.js'
import { handleMindmapKey } from '../src/canvas-engine/mindmap/keymap.js'
import {
  findMindDropTarget,
  performReparentDrop,
  performPromoteDrop,
} from '../src/canvas-engine/mindmap/reparent.js'
import {
  H_GAP,
  V_GAP,
  applyLayout,
  applyFlow,
  placeAddedNode,
} from '../src/canvas-engine/mindmap/layout.js'
import {
  createMap,
  createNode,
  deleteSubtree,
  moveNode,
  adoptSubtree,
  setCollapsed,
  setDirection,
  setMapGap,
  getMapGap,
  getDirection,
  getLayoutMode,
  lockMapLayout,
  isMapLayoutLocked,
  pin,
  updateNode,
  getChildren,
  getRoots,
  mm,
  labelOf,
  AUTHOR_EM,
  AUTHOR_HUMAN,
  NODE_W,
  NODE_H,
} from '../src/canvas-engine/mindmap/graph.js'
import { exportD2, parseD2, importD2 } from '../src/canvas-engine/mindmap/d2.js'
import { treeArrowsByChild } from '../src/canvas-engine/mindmap/treeEdges.js'

const store = () => useCanvasStore.getState()
const shapes = () => store().shapes

function makeKeyEvent(key, mods = {}) {
  const calls = { preventDefault: 0, stopPropagation: 0, stopImmediatePropagation: 0 }
  const e = {
    key,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    preventDefault() { calls.preventDefault += 1 },
    stopPropagation() { calls.stopPropagation += 1 },
    stopImmediatePropagation() { calls.stopImmediatePropagation += 1 },
  }
  return { e, calls }
}

function press(key, mods = {}) {
  const { e, calls } = makeKeyEvent(key, mods)
  return { handled: handleMindmapKey(e), calls }
}

beforeEach(() => {
  store().reset()
  history.clear()
})

// ── UX-113: atomic mind-map undo/redo restore ────────────────────────────────

describe('UX-113: mindmap withHistory atomic restore', () => {
  it('preserves selectedIds and never removes live upserts during undo/redo', () => {
    const { mapId, rootId } = createMap({ label: 'Root', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    store().setSelection([a])

    withHistory('Collapse A', () => {
      setCollapsed(a, true)
      store().updateShape(a, { props: { customFlag: true } })
    })

    const sawMissing = []
    const unsub = useCanvasStore.subscribe(
      (s) => s.shapes,
      (next) => { if (!next[a]) sawMissing.push('missing') },
    )
    history.undo()
    expect(store().selectedIds.has(a)).toBe(true)
    expect(mm(shapes()[a]).collapsed).toBe(false)
    // Full-replace semantics: prop added inside the action is removed on undo.
    expect(shapes()[a].props.customFlag).toBeUndefined()

    history.redo()
    expect(store().selectedIds.has(a)).toBe(true)
    expect(mm(shapes()[a]).collapsed).toBe(true)
    expect(shapes()[a].props.customFlag).toBe(true)
    unsub()
    expect(sawMissing).toEqual([])
  })

  it('keeps containing group and activeGroupId intact on undo/redo of live node edit', () => {
    const { rootId } = createMap({ label: 'Root', x: 100, y: 100 })
    const noteId = store().addShape({ type: 'note', x: 400, y: 100, w: 120, h: 120, props: { content: 'note' } })
    const gid = store().groupShapes([rootId, noteId])
    expect(gid).toBeTruthy()
    store().setActiveGroupId(gid)

    const sawMissingGroup = []
    const unsub = useCanvasStore.subscribe(
      (s) => s.shapes,
      (next) => { if (!next[gid] || !next[rootId]) sawMissingGroup.push('missing') },
    )
    withHistory('Rename root', () => {
      updateNode(rootId, { label: 'Updated root' })
    })
    history.undo()
    expect(shapes()[gid]).toBeDefined()
    expect(store().activeGroupId).toBe(gid)
    expect(labelOf(shapes()[rootId])).toBe('Root')

    history.redo()
    expect(shapes()[gid]).toBeDefined()
    expect(store().activeGroupId).toBe(gid)
    expect(labelOf(shapes()[rootId])).toBe('Updated root')
    unsub()
    expect(sawMissingGroup).toEqual([])
  })

  it('handles mixed tombstones and live upserts atomically while keeping selected sibling', () => {
    const { mapId, rootId } = createMap({ label: 'Root', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    applyLayout(mapId)
    const aBefore = { x: shapes()[a].x, y: shapes()[a].y }
    store().setSelection([a])

    const b = withHistory('Add B', () => {
      const id = createNode({ mapId, parentId: rootId, label: 'B' })
      applyLayout(mapId)
      return id
    })
    expect(shapes()[a].y).not.toBe(aBefore.y)

    const sawAMissing = []
    const unsub = useCanvasStore.subscribe(
      (s) => s.shapes,
      (next) => { if (!next[a]) sawAMissing.push('missing') },
    )
    history.undo()
    expect(shapes()[b]).toBeUndefined()
    expect(shapes()[a].x).toBe(aBefore.x)
    expect(shapes()[a].y).toBe(aBefore.y)
    expect(store().selectedIds.has(a)).toBe(true)

    history.redo()
    expect(shapes()[b]).toBeDefined()
    expect(store().selectedIds.has(a)).toBe(true)
    unsub()
    expect(sawAMissing).toEqual([])
  })
})

// ── UX-114: mind-map keyboard grammar guards & history ───────────────────────

describe('UX-114: mindmap keymap guards and history', () => {
  it('Shift+Tab while editing does not promote or restructure', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    store().setSelection([a1])
    store().setEditingId(a1)

    const { handled } = press('Tab', { shift: true })
    expect(handled).toBe(false)
    expect(mm(shapes()[a1]).parentId).toBe(a)
    expect(history.canUndo()).toBe(false)
  })

  it('Shift+Tab with orphaned or non-mindnode parent returns true without throwing or pushing history', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const ghostParent = createNode({ mapId, parentId: rootId, label: 'Orphan' })
    const noteId = store().addShape({ type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'n' } })
    const nonMindParent = createNode({ mapId, parentId: rootId, label: 'BadParent' })
    store().updateShape(ghostParent, { meta: { mindmap: { ...mm(shapes()[ghostParent]), parentId: 'missing-id' } } })
    store().updateShape(nonMindParent, { meta: { mindmap: { ...mm(shapes()[nonMindParent]), parentId: noteId } } })
    store().setEditingId(null)
    history.clear()

    store().setSelection([ghostParent])
    expect(() => press('Tab', { shift: true })).not.toThrow()
    expect(press('Tab', { shift: true }).handled).toBe(true)
    expect(mm(shapes()[ghostParent]).parentId).toBe('missing-id')
    expect(history.canUndo()).toBe(false)

    store().setSelection([nonMindParent])
    expect(() => press('Tab', { shift: true })).not.toThrow()
    expect(press('Tab', { shift: true }).handled).toBe(true)
    expect(mm(shapes()[nonMindParent]).parentId).toBe(noteId)
    expect(history.canUndo()).toBe(false)
  })

  it('Shift+Tab when not editing promotes grandchild after parent and is undoable', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    store().setSelection([a1])
    store().setEditingId(null)
    history.clear()

    expect(press('Tab', { shift: true }).handled).toBe(true)
    expect(mm(shapes()[a1]).parentId).toBe(rootId)
    const rootKids = getChildren(shapes(), rootId).map(n => n.id)
    expect(rootKids).toEqual([a, a1])

    history.undo()
    expect(mm(shapes()[a1]).parentId).toBe(a)
  })

  it('Tab while editing a ghost wraps acceptNode in withHistory', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'Idea', author: AUTHOR_EM, ghost: true })
    store().setSelection([g])
    store().setEditingId(g)
    history.clear()

    expect(press('Tab').handled).toBe(true)
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
    expect(store().editingId).toBe(null)
    expect(history.canUndo()).toBe(true)

    history.undo()
    expect(mm(shapes()[g]).ghost).toBe(true)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_EM)

    history.redo()
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
  })

  it('type-to-edit wraps label replacement and ghost acceptance in withHistory', () => {
    const { mapId, rootId } = createMap({ label: 'Original long label text' })
    const g = createNode({ mapId, parentId: rootId, label: 'Suggested idea', author: AUTHOR_EM, ghost: true })
    const origW = shapes()[g].w
    const origH = shapes()[g].h
    store().setEditingId(null)
    store().setSelection([g])
    history.clear()

    expect(press('a').handled).toBe(true)
    expect(labelOf(shapes()[g])).toBe('a')
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
    expect(store().editingId).toBe(g)

    history.undo()
    expect(labelOf(shapes()[g])).toBe('Suggested idea')
    expect(shapes()[g].w).toBe(origW)
    expect(shapes()[g].h).toBe(origH)
    expect(mm(shapes()[g]).ghost).toBe(true)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_EM)
    expect(store().selectedIds.has(g)).toBe(true)

    history.redo()
    expect(labelOf(shapes()[g])).toBe('a')
    expect(mm(shapes()[g]).ghost).toBe(false)
  })

  it('pressing ? does not trigger type-to-edit or consume the event', () => {
    const { rootId } = createMap({ label: 'Keep me' })
    store().setEditingId(null)
    store().setSelection([rootId])

    const { handled, calls } = press('?')
    expect(handled).toBe(false)
    expect(calls.preventDefault).toBe(0)
    expect(calls.stopPropagation).toBe(0)
    expect(labelOf(shapes()[rootId])).toBe('Keep me')
    expect(store().editingId).toBe(null)
  })

  it('Shift+Arrow keys pass through to canvas nudge instead of navigating mind-map', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: rootId, label: 'B' })
    store().setEditingId(null)
    store().setSelection([a])

    for (const arrow of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      const { handled, calls } = press(arrow, { shift: true })
      expect(handled, arrow).toBe(false)
      expect(calls.preventDefault, arrow).toBe(0)
    }
    expect([...store().selectedIds]).toEqual([a])
  })

  it('consumes ArrowUp/ArrowDown at first and last sibling boundaries', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    store().setEditingId(null)

    store().setSelection([a])
    const up = press('ArrowUp')
    expect(up.handled).toBe(true)
    expect(up.calls.preventDefault).toBe(1)
    expect(up.calls.stopPropagation).toBe(1)
    expect(up.calls.stopImmediatePropagation).toBe(1)
    expect([...store().selectedIds]).toEqual([a])

    store().setSelection([b])
    const down = press('ArrowDown')
    expect(down.handled).toBe(true)
    expect(down.calls.preventDefault).toBe(1)
    expect(down.calls.stopPropagation).toBe(1)
    expect(down.calls.stopImmediatePropagation).toBe(1)
    expect([...store().selectedIds]).toEqual([b])
  })
})

// ── UX-115: locked drop target, subtree shift on manual map, custom map gap ──

describe('UX-115: reparent locked guard, subtree shift, and custom gap placement', () => {
  it('findMindDropTarget skips locked mind-nodes and falls back to unlocked node underneath', () => {
    const { mapId, rootId } = createMap({ label: 'Unlocked', x: 100, y: 100 })
    const lockedId = createNode({ mapId, parentId: rootId, label: 'Locked', x: 100, y: 100 })
    store().updateShape(lockedId, { locked: true, zIndex: 100 })
    const pageId = store().currentPageId

    expect(findMindDropTarget(shapes(), { pageId, x: 120, y: 120 })?.id).toBe(rootId)
    store().updateShape(rootId, { locked: true })
    expect(findMindDropTarget(shapes(), { pageId, x: 120, y: 120 })).toBe(null)
  })

  it('performReparentDrop and performPromoteDrop refuse locked targets', () => {
    const { rootId } = createMap({ label: 'Target', x: 100, y: 100 })
    const other = createMap({ label: 'Source', x: 500, y: 100 })
    const noteId = store().addShape({ type: 'note', x: 500, y: 300, w: 120, h: 80, props: { content: 'note' } })
    store().updateShape(rootId, { locked: true })

    expect(performReparentDrop({ nodeId: other.rootId, targetId: rootId, origPositions: {} })).toBe(false)
    expect(performPromoteDrop({ shapeId: noteId, targetId: rootId, origPositions: {} })).toBe(false)
    expect(mm(shapes()[other.rootId]).parentId).toBe(null)
    expect(shapes()[noteId].type).toBe('note')
  })

  it('shifts entire adopted subtree when reparenting onto a manually arranged map', () => {
    const target = createMap({ label: 'Hub', x: 100, y: 200 })
    const pinnedSibling = createNode({ mapId: target.mapId, parentId: target.rootId, label: 'Pinned', x: 420, y: 80 })
    pin(pinnedSibling)
    lockMapLayout(target.mapId)

    const src = createMap({ label: 'Branch', x: 700, y: 500 })
    const child = createNode({ mapId: src.mapId, parentId: src.rootId, label: 'Child', x: 960, y: 500 })
    const grand = createNode({ mapId: src.mapId, parentId: child, label: 'Grand', x: 1220, y: 560 })
    setCollapsed(child, true)

    const origPositions = {
      [src.rootId]: { x: 700, y: 500 },
      [child]: { x: 960, y: 500 },
      [grand]: { x: 1220, y: 560 },
    }
    // Simulate drag moving only the dragged root over the target before drop.
    store().updateShape(src.rootId, { x: 140, y: 210 })
    history.clear()

    expect(performReparentDrop({ nodeId: src.rootId, targetId: target.rootId, origPositions })).toBe(true)

    // Existing pinned node on the manually arranged map stays put.
    expect(shapes()[pinnedSibling].x).toBe(420)
    expect(shapes()[pinnedSibling].y).toBe(80)

    const adopted = shapes()[src.rootId]
    const dx = adopted.x - 700
    const dy = adopted.y - 500
    expect(dx !== 0 || dy !== 0).toBe(true)
    expect(shapes()[child].x - adopted.x).toBe(260)
    expect(shapes()[child].y - adopted.y).toBe(0)
    expect(shapes()[grand].x - adopted.x).toBe(520)
    expect(shapes()[grand].y - adopted.y).toBe(60)
    expect(shapes()[child].x).toBe(960 + dx)
    expect(shapes()[grand].y).toBe(560 + dy)

    // One undo restores root, descendants, positions, and mapId.
    history.undo()
    expect(mm(shapes()[src.rootId]).mapId).toBe(src.mapId)
    expect(mm(shapes()[src.rootId]).parentId).toBe(null)
    expect(shapes()[src.rootId].x).toBe(700)
    expect(shapes()[src.rootId].y).toBe(500)
    expect(shapes()[child].x).toBe(960)
    expect(shapes()[grand].x).toBe(1220)
    expect(shapes()[grand].y).toBe(560)
  })

  it('auto-laid-out target map reparents without double-shifting descendants', () => {
    const target = createMap({ label: 'Hub', x: 100, y: 200 })
    const src = createMap({ label: 'Branch', x: 700, y: 500 })
    const child = createNode({ mapId: src.mapId, parentId: src.rootId, label: 'Child', x: 960, y: 500 })

    expect(performReparentDrop({ nodeId: src.rootId, targetId: target.rootId, origPositions: {} })).toBe(true)
    const hub = shapes()[target.rootId]
    const adopted = shapes()[src.rootId]
    const kid = shapes()[child]
    expect(adopted.x).toBe(hub.x + hub.w + H_GAP)
    expect(kid.x).toBe(adopted.x + adopted.w + H_GAP)
    expect(kid.y).toBe(adopted.y)
  })

  it('placeAddedNode honors custom map gap across right, down, and up directions (including coordinate 0)', () => {
    const customGap = 192
    const expectedSiblingGap = Math.round(V_GAP * (customGap / H_GAP))

    for (const direction of ['right', 'down', 'up']) {
      store().reset()
      const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0, direction })
      setMapGap(mapId, customGap)
      lockMapLayout(mapId)
      const root = shapes()[rootId]

      const first = createNode({ mapId, parentId: rootId, label: 'First', x: 500, y: 500 })
      placeAddedNode(first)
      const second = createNode({ mapId, parentId: rootId, label: 'Second', x: 500, y: 500 })
      placeAddedNode(second)

      const a = shapes()[first]
      const b = shapes()[second]
      if (direction === 'right') {
        expect(a.x).toBe(root.x + root.w + customGap)
        expect(a.y).toBe(0)
        expect(b.x).toBe(a.x)
        expect(b.y).toBe(a.y + a.h + expectedSiblingGap)
      } else if (direction === 'down') {
        expect(a.x).toBe(0)
        expect(a.y).toBe(root.y + root.h + customGap)
        expect(b.x).toBe(a.x + a.w + expectedSiblingGap)
        expect(b.y).toBe(a.y)
      } else {
        expect(a.x).toBe(0)
        expect(a.y).toBe(root.y - (a.h ?? NODE_H) - customGap)
        expect(b.x).toBe(a.x + a.w + expectedSiblingGap)
        expect(b.y).toBe(a.y)
      }
      expect(a.w).toBe(NODE_W)
    }
  })
})

// ── UX-116: preserve primary root meta when roots[0] leaves ──────────────────

describe('UX-116: primary root metadata transfer', () => {
  function makeTwoRootFlowMap() {
    const { mapId, rootId: r0 } = createMap({ label: 'Start', x: 100, y: 200 })
    const r1 = createNode({ mapId, parentId: null, label: 'Next', x: 100, y: 400 })
    const r1a = createNode({ mapId, parentId: r1, label: 'Finish', x: 360, y: 400 })
    applyFlow(mapId)
    setDirection(mapId, 'down')
    setMapGap(mapId, 180)
    lockMapLayout(mapId)
    updateNode(r0, { linkSidesMarked: true })
    return { mapId, r0, r1, r1a }
  }

  function expectMetaOnNextRoot(mapId, r1, r1a) {
    expect(getRoots(shapes(), mapId)[0].id).toBe(r1)
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
    expect(getDirection(shapes(), mapId)).toBe('down')
    expect(getMapGap(shapes(), mapId)).toBe(180)
    expect(isMapLayoutLocked(shapes(), mapId)).toBe(true)
    expect(mm(shapes()[r1]).linkSidesMarked).toBe(true)
    applyLayout(mapId)
    expect(getLayoutMode(shapes(), mapId)).toBe('flow')
    expect(treeArrowsByChild(shapes()).get(r1a)).toBeDefined()
  }

  it('deleteSubtree(roots[0]) preserves Flow meta and arrows on the surviving root', () => {
    const { mapId, r0, r1, r1a } = makeTwoRootFlowMap()
    deleteSubtree(r0)
    expectMetaOnNextRoot(mapId, r1, r1a)
  })

  it('same-map moveNode(roots[0], roots[1]) preserves Flow meta and arrows on new primary root', () => {
    const { mapId, r0, r1, r1a } = makeTwoRootFlowMap()
    moveNode(r0, r1)
    expectMetaOnNextRoot(mapId, r1, r1a)
  })

  it('cross-map adoptSubtree(roots[0], otherRoot) preserves Flow meta on source map', () => {
    const { mapId, r0, r1, r1a } = makeTwoRootFlowMap()
    const other = createMap({ label: 'Other', x: 900, y: 200 })
    adoptSubtree(r0, other.rootId)
    expectMetaOnNextRoot(mapId, r1, r1a)
  })

  it('reordering roots via moveNode(roots[0], null, 1) transfers Flow meta to the new roots[0]', () => {
    const { mapId, r0, r1, r1a } = makeTwoRootFlowMap()
    moveNode(r0, null, 1)
    expectMetaOnNextRoot(mapId, r1, r1a)
  })
})

// ── UX-117: single-pass D2 unquote ───────────────────────────────────────────

describe('UX-117: D2 unquote escape order', () => {
  it('round-trips escaped backslashes, quotes, and literal \\n sequences', () => {
    const tricky = [
      'C:\\new',
      'path\\to\\next',
      'say \\"hi\\"',
      'line1\nline2',
      'slash\\\nnewline',
      '\\\\n',
      'end\\',
    ]
    for (const label of tricky) {
      store().reset()
      const { mapId } = createMap({ label })
      const d2 = exportD2(shapes(), mapId)
      const parsed = parseD2(d2)
      expect(parsed[0].label, label).toBe(label)

      store().reset()
      const imported = importD2(d2)
      expect(labelOf(shapes()[imported.rootId]), label).toBe(label.trim())
      expect(exportD2(shapes(), imported.mapId), label).toBe(d2)
    }
  })
})
