import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import {
  createMap,
  createNode,
  adoptSubtree,
  convertShapeToNode,
  setCollapsed,
  pin,
  mm,
  isMindNode,
  getChildren,
  getSubtreeIds,
  labelOf,
  NODE_W,
  NODE_H,
} from './graph.js'
import {
  DROP_TARGET_PAD,
  canPromoteToNode,
  findMindDropTarget,
  dropExcludeIds,
  performReparentDrop,
  performPromoteDrop,
} from './reparent.js'

const shapes = () => useCanvasStore.getState().shapes
const store = () => useCanvasStore.getState()
const pageId = () => useCanvasStore.getState().currentPageId

beforeEach(() => {
  useCanvasStore.getState().reset()
  history.clear()
})

// ── graph.js: adoptSubtree ───────────────────────────────────────────────────

describe('adoptSubtree', () => {
  it('reparents within the same map (appends as last child)', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })

    expect(adoptSubtree(b, a)).toBe(true)
    expect(mm(shapes()[b]).parentId).toBe(a)
    expect(getChildren(shapes(), a).map(n => n.id)).toEqual([b])
  })

  it('adopts a node from ANOTHER map, migrating mapId for the whole subtree', () => {
    const { mapId, rootId } = createMap({ label: 'Tree' })
    const orphan = createMap({ label: 'Orphan', x: 900, y: 900 })
    const orphanChild = createNode({ mapId: orphan.mapId, parentId: orphan.rootId, label: 'kid' })

    expect(adoptSubtree(orphan.rootId, rootId)).toBe(true)
    expect(mm(shapes()[orphan.rootId]).parentId).toBe(rootId)
    expect(mm(shapes()[orphan.rootId]).mapId).toBe(mapId)
    expect(mm(shapes()[orphanChild]).mapId).toBe(mapId)
    // structure of the adopted subtree is intact
    expect(mm(shapes()[orphanChild]).parentId).toBe(orphan.rootId)
    expect(getSubtreeIds(shapes(), rootId)).toContain(orphanChild)
  })

  it('refuses to create a cycle (own descendant as parent) and self-adoption', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })

    expect(adoptSubtree(a, a1)).toBe(false)
    expect(adoptSubtree(a, a)).toBe(false)
    expect(mm(shapes()[a]).parentId).toBe(rootId)
  })

  it('refuses non-mindnode participants', () => {
    const { rootId } = createMap({ label: 'R' })
    const noteId = store().addShape({ type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'n' } })
    expect(adoptSubtree(noteId, rootId)).toBe(false)
    expect(adoptSubtree(rootId, noteId)).toBe(false)
  })
})

// ── graph.js: convertShapeToNode ─────────────────────────────────────────────

describe('convertShapeToNode', () => {
  it('converts a note into a mind-node child in place, preserving id and content', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const noteId = store().addShape({ type: 'note', x: 10, y: 10, w: 280, h: 200, props: { content: '  Big idea  ' } })

    expect(convertShapeToNode(noteId, rootId)).toBe(true)
    const node = shapes()[noteId]
    expect(isMindNode(node)).toBe(true)
    expect(labelOf(node)).toBe('Big idea')
    expect(node.w).toBe(NODE_W)
    expect(node.h).toBe(NODE_H)
    expect(mm(node).parentId).toBe(rootId)
    expect(mm(node).mapId).toBe(mapId)
    expect(getChildren(shapes(), rootId).map(n => n.id)).toContain(noteId)
  })

  it('appends after existing children', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const noteId = store().addShape({ type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'n' } })
    convertShapeToNode(noteId, rootId)
    expect(getChildren(shapes(), rootId).map(n => n.id)).toEqual([a, noteId])
  })

  it('refuses mindnode sources and non-mindnode parents', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const noteId = store().addShape({ type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'n' } })
    expect(convertShapeToNode(a, rootId)).toBe(false)
    expect(convertShapeToNode(noteId, noteId)).toBe(false)
  })
})

// ── reparent.js: hit test + eligibility ──────────────────────────────────────

describe('findMindDropTarget', () => {
  it('finds a node under the point (with pad) and respects excludes', () => {
    const { rootId } = createMap({ label: 'R', x: 100, y: 100 })
    const root = shapes()[rootId]
    const inside = { pageId: pageId(), x: root.x + 5, y: root.y + 5 }
    expect(findMindDropTarget(shapes(), inside)?.id).toBe(rootId)

    // pad: just outside the bbox still hits
    const padded = { pageId: pageId(), x: root.x - DROP_TARGET_PAD + 1, y: root.y + 5 }
    expect(findMindDropTarget(shapes(), padded)?.id).toBe(rootId)

    // beyond the pad misses
    const out = { pageId: pageId(), x: root.x - DROP_TARGET_PAD - 5, y: root.y + 5 }
    expect(findMindDropTarget(shapes(), out)).toBe(null)

    expect(findMindDropTarget(shapes(), { ...inside, excludeIds: new Set([rootId]) })).toBe(null)
  })

  it('skips nodes hidden under a collapsed ancestor', () => {
    const { mapId, rootId } = createMap({ label: 'R', x: 0, y: 0 })
    const a = createNode({ mapId, parentId: rootId, label: 'A', x: 300, y: 0 })
    setCollapsed(rootId, true)
    const target = findMindDropTarget(shapes(), { pageId: pageId(), x: 305, y: 5 })
    expect(target).toBe(null)
    expect(a).toBeTruthy()
  })
})

describe('dropExcludeIds / canPromoteToNode', () => {
  it('excludes the dragged subtree and current parent', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })

    const exclude = dropExcludeIds(shapes(), a)
    expect(exclude.has(a)).toBe(true)
    expect(exclude.has(a1)).toBe(true)
    expect(exclude.has(rootId)).toBe(true) // current parent — no-op drop
    expect(exclude.has(b)).toBe(false)
  })

  it('canPromoteToNode accepts note/text, rejects mindnodes and locked shapes', () => {
    const { rootId } = createMap({ label: 'R' })
    const noteId = store().addShape({ type: 'note', x: 0, y: 0, w: 10, h: 10, props: { content: 'n' } })
    const textId = store().addShape({ type: 'text', x: 0, y: 0, w: 10, h: 10, props: { content: 't' } })
    const frameId = store().addShape({ type: 'frame', x: 0, y: 0, w: 10, h: 10, props: {} })
    expect(canPromoteToNode(shapes()[noteId])).toBe(true)
    expect(canPromoteToNode(shapes()[textId])).toBe(true)
    expect(canPromoteToNode(shapes()[frameId])).toBe(false)
    expect(canPromoteToNode(shapes()[rootId])).toBe(false)
    expect(canPromoteToNode({ ...shapes()[noteId], locked: true })).toBe(false)
  })
})

// ── reparent.js: drop commits ────────────────────────────────────────────────

describe('performReparentDrop', () => {
  it('adopts an orphan cross-map as ONE undoable step (position included)', () => {
    const { mapId, rootId } = createMap({ label: 'Tree', x: 100, y: 100 })
    const orphan = createMap({ label: 'Orphan', x: 900, y: 900 })
    const origPositions = { [orphan.rootId]: { x: 900, y: 900 } }
    // simulate the live drag having moved the orphan near the target
    store().updateShape(orphan.rootId, { x: 120, y: 120 })

    expect(performReparentDrop({ nodeId: orphan.rootId, targetId: rootId, origPositions })).toBe(true)
    expect(mm(shapes()[orphan.rootId]).parentId).toBe(rootId)
    expect(mm(shapes()[orphan.rootId]).mapId).toBe(mapId)

    history.undo()
    const restored = shapes()[orphan.rootId]
    expect(mm(restored).parentId).toBe(null)
    expect(mm(restored).mapId).toBe(orphan.mapId)
    expect(restored.x).toBe(900)
    expect(restored.y).toBe(900)
  })

  it('unpins the dragged node and expands a collapsed target', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    setCollapsed(a, true)
    pin(b)

    expect(performReparentDrop({ nodeId: b, targetId: a, origPositions: {} })).toBe(true)
    expect(mm(shapes()[b]).parentId).toBe(a)
    expect(mm(shapes()[b]).pinned).toBe(false)
    expect(mm(shapes()[a]).collapsed).toBe(false)
  })

  it('rejects drops on own descendant or the current parent', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    expect(performReparentDrop({ nodeId: a, targetId: a1, origPositions: {} })).toBe(false)
    expect(performReparentDrop({ nodeId: a, targetId: rootId, origPositions: {} })).toBe(false)
  })
})

describe('performPromoteDrop', () => {
  it('promotes a note to a child node; undo restores the note', () => {
    const { rootId } = createMap({ label: 'R', x: 100, y: 100 })
    const noteId = store().addShape({ type: 'note', x: 500, y: 500, w: 280, h: 200, props: { content: 'promote me' } })
    const origPositions = { [noteId]: { x: 500, y: 500 } }
    store().updateShape(noteId, { x: 130, y: 130 }) // simulated drag

    expect(performPromoteDrop({ shapeId: noteId, targetId: rootId, origPositions })).toBe(true)
    const node = shapes()[noteId]
    expect(isMindNode(node)).toBe(true)
    expect(labelOf(node)).toBe('promote me')
    expect(mm(node).parentId).toBe(rootId)

    history.undo()
    const restored = shapes()[noteId]
    expect(restored.type).toBe('note')
    expect(restored.props.content).toBe('promote me')
    expect(restored.x).toBe(500)
    expect(restored.y).toBe(500)
    expect(restored.w).toBe(280)
  })
})
