import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { withHistory } from './history.js'
import {
  createMap,
  createNode,
  moveNode,
  deleteSubtree,
  setCollapsed,
  getChildren,
  getMapNodes,
  mm,
  labelOf,
  isMindNode,
} from './graph.js'
import { applyLayout } from './layout.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
  history.clear()
})

describe('withHistory — create', () => {
  it('undo removes a created child and restores sibling positions; redo re-adds', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    applyLayout(mapId)
    const aPosBefore = { x: shapes()[a].x, y: shapes()[a].y }

    const childId = withHistory('Add child', () => {
      const id = createNode({ mapId, parentId: rootId, label: 'B' })
      applyLayout(mapId) // shifts A to make room
      return id
    })
    expect(getChildren(shapes(), rootId)).toHaveLength(2)
    // A moved during layout
    expect(shapes()[a].y).not.toBe(aPosBefore.y)

    history.undo()
    expect(shapes()[childId]).toBeUndefined()           // child gone
    expect(getChildren(shapes(), rootId)).toHaveLength(1)
    expect(shapes()[a].x).toBe(aPosBefore.x)            // A restored exactly
    expect(shapes()[a].y).toBe(aPosBefore.y)

    history.redo()
    expect(shapes()[childId]).toBeDefined()
    expect(getChildren(shapes(), rootId)).toHaveLength(2)
  })
})

describe('withHistory — delete subtree', () => {
  it('undo restores the whole subtree', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const a1 = createNode({ mapId, parentId: a, label: 'A1' })
    const a2 = createNode({ mapId, parentId: a1, label: 'A2' })

    withHistory('Delete subtree', () => { deleteSubtree(a); applyLayout(mapId) })
    expect(shapes()[a]).toBeUndefined()
    expect(shapes()[a2]).toBeUndefined()

    history.undo()
    for (const id of [a, a1, a2]) expect(isMindNode(shapes()[id])).toBe(true)
    expect(labelOf(shapes()[a2])).toBe('A2')
    expect(mm(shapes()[a2]).parentId).toBe(a1)          // structure intact

    history.redo()
    expect(shapes()[a]).toBeUndefined()
    expect(shapes()[a1]).toBeUndefined()
  })
})

describe('withHistory — reparent', () => {
  it('undo restores the original parent and order', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    const b = createNode({ mapId, parentId: rootId, label: 'B' })
    expect(mm(shapes()[a]).parentId).toBe(rootId)

    withHistory('Reparent', () => { moveNode(a, b); applyLayout(mapId) })
    expect(mm(shapes()[a]).parentId).toBe(b)

    history.undo()
    expect(mm(shapes()[a]).parentId).toBe(rootId)
    expect(getChildren(shapes(), rootId).map(labelOf)).toEqual(['A', 'B'])
  })
})

describe('withHistory — collapse', () => {
  it('undo restores the expanded state', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    withHistory('Collapse', () => { setCollapsed(a, true); applyLayout(mapId) })
    expect(mm(shapes()[a]).collapsed).toBe(true)
    history.undo()
    expect(mm(shapes()[a]).collapsed).toBe(false)
  })
})

describe('withHistory — bookkeeping', () => {
  it('pushes no entry when nothing changes', () => {
    createMap({ label: 'R' })
    const before = history.canUndo()
    history.clear()
    withHistory('noop', () => { /* touch nothing */ })
    expect(history.canUndo()).toBe(false)
    expect(before || true).toBe(true)
  })

  it('a restored node keeps a stable id across undo/redo cycles', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const id = withHistory('Add child', () => createNode({ mapId, parentId: rootId, label: 'A' }))
    history.undo(); history.redo(); history.undo(); history.redo()
    expect(shapes()[id]).toBeDefined()
    expect(labelOf(shapes()[id])).toBe('A')
    expect(getMapNodes(shapes(), mapId)).toHaveLength(2)
  })
})
