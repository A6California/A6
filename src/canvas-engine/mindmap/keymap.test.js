import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { handleMindmapKey, handleMindmapEscape, isTypingOutsideCanvas, tryAcceptSuggestionFromOutside } from './keymap.js'
import {
  createMap,
  createNode,
  getChildren,
  getSiblings,
  mm,
  labelOf,
  isMindNode,
  AUTHOR_HUMAN,
  AUTHOR_EM,
  pin,
  setDirection,
} from './graph.js'
import { applyLayout } from './layout.js'
import { holdTypeAhead } from '../utils/typeAhead.js'

const store = () => useCanvasStore.getState()
const shapes = () => store().shapes

/** Simulate a keydown; returns whether the grammar handled it. */
function press(key, mods = {}) {
  const e = {
    key,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  }
  return handleMindmapKey(e)
}

/** The single selected node id (grammar selects as it goes). */
const selected = () => [...store().selectedIds][0]
const editing = () => store().editingId

beforeEach(() => {
  useCanvasStore.getState().reset()
})

describe('focus scoping', () => {
  it('does nothing when no mind-node is active', () => {
    expect(press('Tab')).toBe(false)
  })

  it('does nothing when a non-mind shape is selected', () => {
    const id = store().addShape({ type: 'note', x: 0, y: 0, w: 100, h: 100, props: {} })
    store().setSelection([id])
    expect(press('Tab')).toBe(false)
  })
})

describe('Tab / Enter / Shift+Tab grammar', () => {
  it('Tab creates a child and enters editing', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    expect(press('Tab')).toBe(true)
    const kids = getChildren(shapes(), rootId)
    expect(kids).toHaveLength(1)
    expect(selected()).toBe(kids[0].id)
    expect(editing()).toBe(kids[0].id) // type-immediately
  })

  it('Tab while editing commits the label instead of creating a child', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab')
    const child = selected()
    expect(editing()).toBe(child)
    expect(press('Tab')).toBe(true)
    expect(editing()).toBe(null)
    expect(selected()).toBe(child)
    expect(getChildren(shapes(), child)).toHaveLength(0)
    expect(getChildren(shapes(), rootId)).toHaveLength(1)
  })

  it('letters held while the label editor was still opening are kept when Tab closes it', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab') // child, editing; its editor has not taken focus yet
    const child = selected()
    for (const letter of 'Drinks') holdTypeAhead(child, letter)
    expect(press('Tab')).toBe(true)
    expect(labelOf(shapes()[child])).toBe('Drinks')
    expect(editing()).toBe(null)
  })

  it('Enter creates a sibling after the active node', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab') // child A (now selected + editing)
    const a = selected()
    press('Enter') // sibling B after A
    const kids = getChildren(shapes(), rootId)
    expect(kids).toHaveLength(2)
    expect(kids[0].id).toBe(a)
    expect(selected()).toBe(kids[1].id)
  })

  it('Enter on the root creates a child (root has no siblings)', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    expect(press('Enter')).toBe(true)
    expect(getChildren(shapes(), rootId)).toHaveLength(1)
  })

  it('Shift+Tab promotes a node to a sibling of its parent', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab')            // A under root (editing)
    const a = selected()
    store().setEditingId(null)
    press('Tab')            // A1 under A (selected + editing)
    const a1 = selected()
    store().setEditingId(null)
    store().setSelection([a1])
    expect(press('Tab', { shift: true })).toBe(true)
    // A1's parent is now root (was A), sitting just after A.
    expect(mm(shapes()[a1]).parentId).toBe(rootId)
    const rootKids = getChildren(shapes(), rootId).map(n => n.id)
    expect(rootKids.indexOf(a1)).toBe(rootKids.indexOf(a) + 1)
  })
})

describe('build a 15-node map with only keystrokes', () => {
  it('constructs the intended structure', () => {
    const { rootId } = createMap({ label: 'Central' })
    store().setSelection([rootId])
    // 3 branches, each with 4 children = 3 + 12 = 15 nodes incl. root(1) => 16 shapes.
    for (let b = 0; b < 3; b++) {
      // from root, Tab makes a branch child
      store().setSelection([rootId])
      press('Tab')
      const branch = selected()
      store().setEditingId(null)
      press('Tab') // first leaf under branch
      for (let i = 0; i < 3; i++) press('Enter') // 3 more leaves = 4 total
      expect(getChildren(shapes(), branch)).toHaveLength(4)
    }
    const branches = getChildren(shapes(), rootId)
    expect(branches).toHaveLength(3)
    const total = Object.values(shapes()).filter(isMindNode).length
    expect(total).toBe(1 + 3 + 12)
  })
})

describe('arrow navigation', () => {
  it('Up/Down move between siblings, Right/Left descend/ascend', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab'); const a = selected()
    press('Enter'); const b = selected()
    press('Enter'); const c = selected()
    // stop editing to allow arrow nav
    store().setEditingId(null)
    store().setSelection([b])
    expect(press('ArrowUp')).toBe(true)
    expect(selected()).toBe(a)
    expect(press('ArrowDown')).toBe(true)
    expect(selected()).toBe(b)
    // Left → parent (root)
    expect(press('ArrowLeft')).toBe(true)
    expect(selected()).toBe(rootId)
    // Right → first child (a)
    expect(press('ArrowRight')).toBe(true)
    expect(selected()).toBe(a)
    // c exists (silences unused)
    expect(getSiblings(shapes(), c)).toHaveLength(3)
  })

  it('Down/Up descend and ascend on a Tree map', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    setDirection(mapId, 'down')
    store().setSelection([rootId])
    press('Tab'); const a = selected()
    press('Enter'); const b = selected()
    store().setEditingId(null)
    store().setSelection([rootId])
    expect(press('ArrowDown')).toBe(true)
    expect(selected()).toBe(a)
    expect(press('ArrowRight')).toBe(true)
    expect(selected()).toBe(b)
    expect(press('ArrowUp')).toBe(true)
    expect(selected()).toBe(rootId)
  })

  it('does not navigate while editing (caret movement preserved)', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab') // child, now editing
    expect(editing()).toBeTruthy()
    expect(press('ArrowUp')).toBe(false) // not handled → TipTap moves caret
  })
})

describe('manual placement survives add', () => {
  it('Tab-add does not snap a pinned node back', () => {
    const { mapId, rootId } = createMap({ label: 'Root', x: 0, y: 0 })
    store().setSelection([rootId])
    press('Tab')
    store().setEditingId(null)
    const a = selected()
    press('Enter')
    store().setEditingId(null)
    const b = selected()
    applyLayout(mapId)
    useCanvasStore.getState().updateShape(a, { x: 320, y: 880 })
    pin(a)
    store().setSelection([rootId])
    press('Tab')
    expect(shapes()[a].x).toBe(320)
    expect(shapes()[a].y).toBe(880)
    expect(shapes()[b].x).not.toBe(320)
  })
})

describe('ghost suggestions: accept (Tab) / dismiss (Esc)', () => {
  it('Tab while editing a ghost commits and accepts, without adding a child', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'suggestion', author: AUTHOR_EM, ghost: true })
    store().setSelection([g])
    store().setEditingId(g)
    expect(press('Tab')).toBe(true)
    expect(editing()).toBe(null)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(getChildren(shapes(), g)).toHaveLength(0)
  })

  it('Tab accepts a ghost node (flips to human) instead of adding a child', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'suggestion', author: AUTHOR_EM, ghost: true })
    store().setEditingId(null)
    store().setSelection([g])
    expect(press('Tab')).toBe(true)
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(getChildren(shapes(), g)).toHaveLength(0) // accepted, not expanded
  })

  it('Tab on an Em node the human asked for adds a child, like their own nodes', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const em = createNode({ mapId, parentId: rootId, label: 'Doorway', author: AUTHOR_EM })
    store().setEditingId(null)
    store().setSelection([em])
    expect(press('Tab')).toBe(true)
    expect(getChildren(shapes(), em)).toHaveLength(1)
    // Provenance stays: Em made it.
    expect(mm(shapes()[em]).author).toBe(AUTHOR_EM)
  })

  it('Tab accepts a ghost suggestion instead of adding a child', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'maybe?', author: AUTHOR_EM, ghost: true })
    store().setEditingId(null)
    store().setSelection([g])
    expect(press('Tab')).toBe(true)
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(getChildren(shapes(), g)).toHaveLength(0)
  })

  it('tryAcceptSuggestionFromOutside accepts a ghost, never adds a child', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'Room', author: AUTHOR_EM, ghost: true })
    store().setEditingId(null)
    store().setSelection([g])
    expect(tryAcceptSuggestionFromOutside()).toBe(true)
    expect(mm(shapes()[g]).ghost).toBe(false)
    expect(getChildren(shapes(), g)).toHaveLength(0)
  })

  it('tryAcceptSuggestionFromOutside leaves an asked-for Em node alone', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const em = createNode({ mapId, parentId: rootId, label: 'Room', author: AUTHOR_EM })
    store().setEditingId(null)
    store().setSelection([em])
    expect(tryAcceptSuggestionFromOutside()).toBe(false)
  })

  it('tryAcceptSuggestionFromOutside ignores a settled human node', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setEditingId(null)
    store().setSelection([rootId])
    expect(tryAcceptSuggestionFromOutside()).toBe(false)
    expect(getChildren(shapes(), rootId)).toHaveLength(0)
  })

  it('handleMindmapEscape dismisses a focused ghost', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const g = createNode({ mapId, parentId: rootId, label: 'maybe?', author: AUTHOR_EM, ghost: true })
    store().setEditingId(null)
    store().setSelection([g])
    expect(handleMindmapEscape()).toBe(true)
    expect(shapes()[g]).toBeUndefined()
    expect([...store().selectedIds][0]).toBe(rootId)
  })

  it('handleMindmapEscape ignores a non-ghost node', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    expect(handleMindmapEscape()).toBe(false)
    expect(shapes()[rootId]).toBeDefined()
  })
})

describe('type-to-edit', () => {
  it('a printable char on a selected node opens the editor and seeds the label', () => {
    const { rootId } = createMap({ label: 'Old' })
    store().setEditingId(null)
    store().setSelection([rootId])
    expect(press('x')).toBe(true)
    expect(labelOf(shapes()[rootId])).toBe('x')
    expect(store().editingId).toBe(rootId)
  })

  it('ignores space (reserved for pan) and does not intercept while editing', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    store().setEditingId(rootId)
    expect(press('a')).toBe(false) // editing → let ProseMirror handle it
    store().setEditingId(null)
    expect(press(' ')).toBe(false) // space is not type-to-edit
  })

  it('typing on an Em/ghost node accepts it', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const g = createNode({ mapId, parentId: rootId, label: 'idea', author: AUTHOR_EM, ghost: true })
    store().setEditingId(null)
    store().setSelection([g])
    press('z')
    expect(mm(shapes()[g]).author).toBe(AUTHOR_HUMAN)
    expect(mm(shapes()[g]).ghost).toBe(false)
  })
})

describe('collapse & delete', () => {
  it('Cmd+. toggles collapse', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab'); store().setEditingId(null)
    store().setSelection([rootId])
    expect(press('.', { meta: true })).toBe(true)
    expect(mm(shapes()[rootId]).collapsed).toBe(true)
    press('.', { meta: true })
    expect(mm(shapes()[rootId]).collapsed).toBe(false)
  })

  it('Delete removes the subtree and selects the parent', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab'); const a = selected()
    store().setEditingId(null)
    press('Tab'); const a1 = selected()
    store().setEditingId(null)
    store().setSelection([a])
    expect(press('Delete')).toBe(true)
    expect(shapes()[a]).toBeUndefined()
    expect(shapes()[a1]).toBeUndefined()
    expect(selected()).toBe(rootId)
  })

  it('Backspace/Delete are ignored while editing (text editing preserved)', () => {
    const { rootId } = createMap({ label: 'Root' })
    store().setSelection([rootId])
    press('Tab') // editing a new child
    expect(press('Backspace')).toBe(false)
  })
})

describe('isTypingOutsideCanvas (chat-input capture guard)', () => {
  // Duck-typed elements — the vitest env is node, no jsdom needed.
  const canvasEl = { contains: (el) => !!el?.__inCanvas }
  const emReplyBox = { tagName: 'TEXTAREA' }
  const nodeLabelEditor = { tagName: 'DIV', isContentEditable: true, __inCanvas: true }
  const externalRichEditor = { tagName: 'DIV', isContentEditable: true }
  const sidebarTextInput = { tagName: 'INPUT', getAttribute: () => 'text' }
  const hiddenFileInput = { tagName: 'INPUT', getAttribute: () => 'file' }

  it('bails for the Em reply textarea (regression: selected node stole chat keystrokes)', () => {
    expect(isTypingOutsideCanvas(emReplyBox, canvasEl)).toBe(true)
  })

  it('bails for text inputs and contentEditable outside the canvas', () => {
    expect(isTypingOutsideCanvas(sidebarTextInput, canvasEl)).toBe(true)
    expect(isTypingOutsideCanvas(externalRichEditor, canvasEl)).toBe(true)
  })

  it('keeps the grammar active while editing a node label inside the canvas', () => {
    expect(isTypingOutsideCanvas(nodeLabelEditor, canvasEl)).toBe(false)
  })

  it('keeps the grammar active for non-typing focus targets', () => {
    expect(isTypingOutsideCanvas(null, canvasEl)).toBe(false)
    expect(isTypingOutsideCanvas({ tagName: 'BUTTON' }, canvasEl)).toBe(false)
    expect(isTypingOutsideCanvas(hiddenFileInput, canvasEl)).toBe(false)
    expect(isTypingOutsideCanvas({ tagName: 'BODY' }, canvasEl)).toBe(false)
  })

  it('fails safe (bails) when the canvas element is not available', () => {
    expect(isTypingOutsideCanvas(emReplyBox, null)).toBe(true)
  })
})
