/**
 * A6 Canvas Engine — Mind-Map Keyboard Grammar
 *
 * Borrowed ergonomics (tenet 6): matches XMind/Whimsical muscle memory exactly.
 *   Tab        → accept a ghost suggestion, OR commit an in-progress label,
 *                OR (settled human node) create child and edit inline
 *   Enter      → create sibling, edit inline   (root → creates a child)
 *   Shift+Tab  → promote (become a sibling of the parent)
 *   ↑ / ↓      → siblings (Map); parent/child on Tree/Roots
 *   → / ←      → child/parent (Map); siblings on Tree/Roots
 *   Cmd/Ctrl+. → toggle collapse
 *   Delete/Backspace → delete subtree, select parent   (only when not editing)
 *
 * Focus-scoped: `handleMindmapKey` only acts when a single mind-node is the
 * active target (selected, or being edited). Otherwise it returns false and the
 * canvas's global handlers (frame-cycling Tab, arrow-nudge, etc.) run unchanged.
 * This is why it must be called FIRST inside CanvasRoot's window-capture keydown
 * handler — it runs before ProseMirror so Tab can commit a label and Enter
 * can still add a sibling while editing.
 *
 * All mutations go through graph.js — the single mutation surface (tenet 3).
 *
 * Structural and label-replacing actions go through `withHistory(...)` so a
 * single Cmd/Ctrl+Z reverts them via the shared undo/redo stack.
 */
import { useCanvasStore } from '../core/store'
import {
  isMindNode,
  mm,
  createNode,
  getChildren,
  getSiblings,
  getAncestors,
  toggleCollapsed,
  setCollapsed,
  moveNode,
  deleteSubtree,
  acceptNode,
  updateNode,
  isMindmapSuggestion,
  getDirection,
} from './graph'
import { applyLayout, layoutAfterHumanAdd } from './layout'
import { navKeysForDirection } from './direction'
import { withHistory } from './history'
import { takeTypeAhead, printableKey } from '../utils/typeAhead'

const NON_TYPING_INPUT_TYPES = ['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'hidden', 'range', 'color', 'image']

function isTypingControl(el) {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (el.getAttribute?.('type') || 'text').toLowerCase()
    return !NON_TYPING_INPUT_TYPES.includes(type)
  }
  return !!el.isContentEditable
}

/**
 * True when focus is in a typing control OUTSIDE the canvas — the Em reply
 * box, sidebar inputs, dialogs. The grammar must never capture those keys:
 * canvas selection persists while chatting, so without this bail a selected
 * node steals every printable character (label rewrite via type-to-edit),
 * Enter (sibling spawn), Tab (child spawn), and Backspace (subtree delete)
 * typed into the chat. Typing INSIDE the canvas (the node label editor is
 * contentEditable) keeps the grammar active so Enter still adds a sibling
 * while editing, and Tab can commit the label.
 */
export function isTypingOutsideCanvas(activeElement, canvasEl) {
  if (!isTypingControl(activeElement)) return false
  return !(canvasEl && canvasEl.contains?.(activeElement))
}

/**
 * The single mind-node the grammar applies to, or null. Selection wins over
 * editingId: while editing, the node is always also the sole selection, so this
 * is equivalent — but it prevents a stale editingId (not yet cleared by a fresh
 * selection) from shadowing the node the user just selected.
 */
function activeMindNodeId(state) {
  const sel = [...state.selectedIds]
  if (sel.length === 1 && isMindNode(state.shapes[sel[0]])) return sel[0]
  if (state.editingId && isMindNode(state.shapes[state.editingId])) return state.editingId
  return null
}

function selectAndEdit(id) {
  const s = useCanvasStore.getState()
  s.setSelection([id])
  s.setEditingId(id)
}

function selectOnly(id) {
  const s = useCanvasStore.getState()
  s.setEditingId(null)
  s.setSelection([id])
}

/**
 * Letters typed while the node's label editor was still opening are held for
 * it. A key of the grammar (Tab, Enter, arrows…) that arrives first moves the
 * person on, so the held letters go into the label now rather than being lost.
 */
function settleTypeAhead(nodeId, e) {
  // More letters are for the label editor, which takes them itself.
  if (printableKey(e)) return
  const held = takeTypeAhead(nodeId)
  if (!held) return
  const node = useCanvasStore.getState().shapes[nodeId]
  updateNode(nodeId, { label: `${node?.props?.content ?? ''}${held}` })
}

function handleTabKey(nodeId, meta, editing, consume) {
  // Editing: Tab commits the label (accept), same as Escape, no new node.
  if (editing) {
    consume()
    if (isMindmapSuggestion(meta)) withHistory('Accept suggestion', () => acceptNode(nodeId))
    useCanvasStore.getState().setEditingId(null)
    return true
  }
  // Suggestion (translucent ghost): Tab accepts it (flip to human) rather than
  // adding a child. Esc still only dismisses true ghosts — a whole Em-built
  // map must not vanish on Escape.
  if (isMindmapSuggestion(meta)) {
    consume()
    withHistory('Accept suggestion', () => acceptNode(nodeId))
    return true
  }
  // Settled human node: Tab → child
  consume()
  const childId = withHistory('Add child', () => {
    const id = createNode({ mapId: meta.mapId, parentId: nodeId, label: '' })
    if (meta.collapsed) setCollapsed(nodeId, false)
    layoutAfterHumanAdd(meta.mapId, id)
    return id
  })
  selectAndEdit(childId)
  return true
}

function handlePromoteKey(state, nodeId, meta, consume, relayout) {
  consume()
  if (meta.parentId == null) return true // already a root — nothing to promote to
  const parent = state.shapes[meta.parentId]
  if (!isMindNode(parent)) return true
  const parentSibs = getSiblings(state.shapes, meta.parentId)
  const parentIdx = parentSibs.findIndex(n => n.id === meta.parentId)
  if (parentIdx < 0) return true
  const grandparentId = mm(parent).parentId
  withHistory('Promote node', () => {
    moveNode(nodeId, grandparentId, parentIdx + 1)
    relayout()
  })
  return true
}

function handleEnterKey(state, nodeId, meta, consume) {
  consume()
  const newId = withHistory('Add sibling', () => {
    const parentId = meta.parentId
    if (parentId == null) {
      const id = createNode({ mapId: meta.mapId, parentId: nodeId, label: '' })
      if (meta.collapsed) setCollapsed(nodeId, false)
      layoutAfterHumanAdd(meta.mapId, id)
      return id
    }
    const sibs = getSiblings(state.shapes, nodeId)
    const idx = sibs.findIndex(n => n.id === nodeId)
    const id = createNode({ mapId: meta.mapId, parentId, label: '' })
    moveNode(id, parentId, idx + 1)
    layoutAfterHumanAdd(meta.mapId, id)
    return id
  })
  selectAndEdit(newId)
  return true
}

function handleArrowNavKey(state, nodeId, meta, key, consume, relayout) {
  const nav = navKeysForDirection(getDirection(state.shapes, meta.mapId))
  if (key === nav.siblingPrev || key === nav.siblingNext) {
    consume()
    const sibs = getSiblings(state.shapes, nodeId)
    const idx = sibs.findIndex(n => n.id === nodeId)
    const nextIdx = key === nav.siblingPrev ? idx - 1 : idx + 1
    if (nextIdx < 0 || nextIdx >= sibs.length) return true // consume; stay put at ends
    selectOnly(sibs[nextIdx].id)
    return true
  }
  if (key === nav.into) {
    consume()
    if (meta.collapsed) {
      withHistory('Expand', () => { setCollapsed(nodeId, false); relayout() })
      return true
    }
    const children = getChildren(state.shapes, nodeId)
    if (children.length) selectOnly(children[0].id)
    return true
  }
  if (key === nav.out) {
    consume()
    const [parent] = getAncestors(state.shapes, nodeId)
    if (parent) selectOnly(parent.id)
    return true
  }
  return false
}

function isTypeToEditKey(key) {
  return key.length === 1 && key !== ' ' && key !== '?'
}

function handleNonEditingKey(state, nodeId, meta, e, plain, consume, relayout) {
  const key = e.key
  // Arrow navigation — keys follow the map's grow direction so a Tree or Roots
  // map feels the same as a Map: across the row for siblings, along the branch
  // for parent/child. Shift+Arrow stays free for canvas 10px nudge.
  if (plain && !e.shiftKey && key.startsWith('Arrow')) {
    return handleArrowNavKey(state, nodeId, meta, key, consume, relayout)
  }

  // (Escape for ghost dismissal is handled by handleMindmapEscape, called from
  // CanvasRoot's Escape block before its generic exit-editing behavior.)

  // Type-to-edit: a printable character on a selected (non-editing) node opens
  // the editor and replaces the label (matches XMind/Whimsical). Must run before
  // the canvas's single-letter tool shortcuts (n/t/m/…) so typing edits the node
  // rather than switching tools. Excludes '?' so Shortcut Help still opens.
  // Ghost/Em nodes are accepted on first edit.
  if (plain && isTypeToEditKey(key)) {
    consume()
    withHistory('Edit label', () => {
      updateNode(nodeId, { label: key })
      if (isMindmapSuggestion(meta)) acceptNode(nodeId)
    })
    selectAndEdit(nodeId)
    return true
  }

  // Delete / Backspace → delete subtree, select parent (not while editing)
  if (key === 'Delete' || key === 'Backspace') {
    consume()
    const [parent] = getAncestors(state.shapes, nodeId)
    withHistory('Delete subtree', () => {
      deleteSubtree(nodeId)
      if (parent) relayout()
    })
    if (parent) selectOnly(parent.id)
    return true
  }

  return false
}

/**
 * Handle a keydown for mind-map grammar.
 * @param {KeyboardEvent|{key,shiftKey,metaKey,ctrlKey,altKey,preventDefault,stopPropagation}} e
 * @returns {boolean} true if handled (caller should stop further processing)
 */
export function handleMindmapKey(e) {
  const nodeId = activeMindNodeId(useCanvasStore.getState())
  if (!nodeId) return false
  settleTypeAhead(nodeId, e)
  const state = useCanvasStore.getState()

  const node = state.shapes[nodeId]
  const meta = mm(node)
  const editing = state.editingId === nodeId
  const key = e.key
  const mod = e.metaKey || e.ctrlKey
  const plain = !mod && !e.altKey

  const consume = () => { e.preventDefault(); e.stopPropagation?.(); e.stopImmediatePropagation?.() }
  const relayout = () => applyLayout(meta.mapId)

  // Cmd/Ctrl+.  → toggle collapse
  if (mod && key === '.') {
    consume()
    withHistory('Toggle collapse', () => { toggleCollapsed(nodeId); relayout() })
    return true
  }

  // Tab is advertised as "accept" (ghost suggestions, and finishing a label).
  // Shift+Tab promotes (only when not editing) to a sibling of the parent.
  if (plain && key === 'Tab') {
    if (!e.shiftKey) return handleTabKey(nodeId, meta, editing, consume)
    if (!editing) return handlePromoteKey(state, nodeId, meta, consume, relayout)
    return false
  }

  // Enter → sibling (root → child, since a root has no siblings)
  if (plain && !e.shiftKey && key === 'Enter') {
    return handleEnterKey(state, nodeId, meta, consume)
  }

  if (!editing) return handleNonEditingKey(state, nodeId, meta, e, plain, consume, relayout)
  return false
}

/**
 * Tab from a control outside the canvas (the Em reply box) may still accept
 * a selected suggestion. Selection persists while chatting; without this, Tab
 * leaves the composer and never flips the dashed/ghost node. Must not add a
 * child — that is the original conflict when focus is in chat.
 *
 * @returns {boolean} true if a suggestion was accepted
 */
export function tryAcceptSuggestionFromOutside() {
  const state = useCanvasStore.getState()
  const nodeId = activeMindNodeId(state)
  if (!nodeId || state.editingId === nodeId) return false
  const meta = mm(state.shapes[nodeId])
  if (!isMindmapSuggestion(meta)) return false
  withHistory('Accept suggestion', () => acceptNode(nodeId))
  return true
}

/**
 * Escape on a focused ghost suggestion dismisses it (deletes the ghost). Called
 * from CanvasRoot's Escape block BEFORE its generic exit-editing/clear-selection
 * so a ghost is dismissed rather than merely deselected.
 * @returns {boolean} true if a ghost was dismissed.
 */
export function handleMindmapEscape() {
  const state = useCanvasStore.getState()
  const nodeId = activeMindNodeId(state)
  if (!nodeId) return false
  const node = state.shapes[nodeId]
  if (!mm(node).ghost) return false
  if (state.editingId === nodeId) return false // let Escape exit editing first
  const mapId = mm(node).mapId
  const [parent] = getAncestors(state.shapes, nodeId)
  withHistory('Dismiss suggestion', () => {
    deleteSubtree(nodeId)
    applyLayout(mapId)
  })
  if (parent) selectOnly(parent.id)
  return true
}
