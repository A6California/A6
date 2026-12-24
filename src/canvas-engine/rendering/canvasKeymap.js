/**
 * A6 Canvas Engine — Canvas Keyboard & Shortcut Helpers
 *
 * Manages group shortcuts (Cmd+G / Shift+Cmd+G), Space pan / Alt (copy, resize
 * from centre) transient modifier state, Escape hierarchy, and global canvas key actions.
 */
import { useEffect, useRef } from 'react'
import { useCanvasStore } from '../core/store'
import { history, deleteShapesCommand } from '../core/history'
import { useBoardBackground } from '../core/boardView'
import { TOOL_KEYS } from '../shortcuts'
import { printableKey, holdTypeAhead, shouldHoldTypeAhead } from '../utils/typeAhead'
import { handleMindmapKey, handleMindmapEscape, isTypingOutsideCanvas, tryAcceptSuggestionFromOutside } from '../mindmap/keymap'
import { pinMovedMindNodes } from '../mindmap/graph'
import { deleteWithTreeArrows } from '../mindmap/treeEdges'
import { isUndoRedoCombo, isEmptyTypingTarget } from './undoKeyRouting'
import { copySelectionAsPng } from '../export/pngExporter'
import { copySelectionAsText } from '../export/textExporter'
import { canvasClipboard } from './NativeContextMenu'
import { handleCommentEscape } from '../comments/commentPinsStore.js'
import { transientKeys } from '../utils/transientKeys'
import { subscribeSharedClipboard } from '../utils/sharedClipboard'
import { getContainerDescendants, isContainer } from '../core/groups'
import { canGroupSelection, canUngroupSelection, stepOutOfGroup } from '../utils/groupResize'
import {
  copySelectedShapes,
  pasteShapes,
  runClipboardPaste,
  withGroupContents,
} from './canvasClipboard'

const NON_TYPING_INPUT_TYPES = new Set([
  'button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'hidden', 'range', 'color', 'image',
])

const SHIFT_DIGIT_KEYS = {
  1: { codes: ['Digit1', 'Numpad1'], keys: ['!', '¡'] },
  2: { codes: ['Digit2', 'Numpad2'], keys: ['@'] },
  3: { codes: ['Digit3', 'Numpad3'], keys: ['#'] },
}

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
export const NUDGE_COALESCE_MS = 450

/**
 * True when focus is in a real typing/search control.
 * Do not treat every <input> as typing — e.g. hidden file pickers and range sliders
 * can keep focus and would incorrectly block Shift+1/2 zoom shortcuts.
 */
export function isCanvasTypingTarget(el) {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    return !NON_TYPING_INPUT_TYPES.has(type)
  }
  return !!el.isContentEditable
}

/** Arrow-key nudge carries everything a frame or group holds. */
export function nudgeIdsWithContents(shapes, ids) {
  const out = new Set(ids)
  for (const id of ids) {
    if (!isContainer(shapes[id])) continue
    for (const child of getContainerDescendants(shapes, id)) out.add(child.id)
  }
  return out
}

/**
 * Esc after editing / cropping: drilled into a group → step out one level and
 * select the group just left (Figma); otherwise clear the selection.
 */
export function escapeSelection(store) {
  const step = stepOutOfGroup(store.shapes, store.activeGroupId)
  if (step) {
    store.setActiveGroupId?.(step.activeGroupId)
    store.setSelection([step.selectId])
    return
  }
  store.clearSelection()
  store.setCurrentTool('select')
}

/** Cmd+G groups the selection, Shift+Cmd+G ungroups it. Returns true when the key was a group shortcut. */
export function runGroupShortcut(e, store) {
  const ids = [...store.selectedIds]
  if (e.shiftKey) {
    if (!canUngroupSelection(store.shapes, ids)) return false
    store.ungroupShapes?.(ids)
    return true
  }
  if (!canGroupSelection(store.shapes, ids)) return false
  store.groupShapes?.(ids)
  return true
}

export function isGroupShortcut(e) {
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : ''
  return key === 'g' && (e.metaKey || e.ctrlKey) && !e.altKey
}

/** Cmd+G / Shift+Cmd+G — ignored while typing, editing a shape, or behind a dialog. */
export function useGroupShortcuts(readonly) {
  useEffect(() => {
    const onKeyDown = (e) => {
      if (readonly || !isGroupShortcut(e) || document.querySelector('dialog[open]')) return
      const store = useCanvasStore.getState()
      if (store.editingId || isCanvasTypingTarget(document.activeElement)) return
      // Cmd+G is the browser's "find next": claim it even when there is nothing to group.
      e.preventDefault()
      runGroupShortcut(e, store)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [readonly])
}

/** True when the user has a non-empty DOM text selection outside the canvas viewport (A6-363). */
export function hasExternalDomTextSelection(canvasEl) {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  if (!sel || sel.isCollapsed) return false
  const text = sel.toString()
  if (!text || !text.trim()) return false
  const anchor = sel.anchorNode
  if (!anchor) return false
  const anchorEl = anchor.nodeType === Node.ELEMENT_NODE ? anchor : anchor.parentElement
  if (!anchorEl) return false
  if (canvasEl && canvasEl.contains?.(anchorEl)) return false
  return true
}

/** Shift+1 / 2 / 3 for zoom — physical key code + US shifted symbols + numpad. */
export function isShiftDigitZoomKey(e, digit) {
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false
  const spec = SHIFT_DIGIT_KEYS[digit]
  if (!spec) return false
  return spec.codes.includes(e.code) || spec.keys.includes(e.key)
}

/**
 * A letter typed while a shape is still opening for editing is held for its
 * editor instead of running as a tool shortcut (see utils/typeAhead.js).
 * @returns {boolean} true if the key was held
 */
export function holdKeyForOpeningShape(e) {
  const heldKey = printableKey(e)
  const { editingId } = useCanvasStore.getState()
  if (!heldKey || !shouldHoldTypeAhead(editingId, document.activeElement, isCanvasTypingTarget)) return false
  if (!holdTypeAhead(editingId, heldKey)) return false
  e.preventDefault()
  return true
}

function zoomToSelectionOrFit(gs, dimensions) {
  const ids = [...gs().selectedIds]
  if (ids.length) gs().zoomToShapes(ids, dimensions.w, dimensions.h)
  else gs().zoomToFit(dimensions.w, dimensions.h)
}

function isShiftZoomOutKey(e) {
  return e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract'
}

function isShiftZoomInKey(e) {
  return e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd'
}

/**
 * Figma-style zoom keys: Shift+1 fit all, Shift+2 selection, Shift+3 = 100%,
 * Shift + / Shift - step the zoom.
 * @returns {boolean} true if the key was one of them
 */
export function handleShiftZoomKey(e, dimensions) {
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false
  const gs = useCanvasStore.getState
  if (isShiftDigitZoomKey(e, 1)) {
    e.preventDefault()
    gs().zoomToFit(dimensions.w, dimensions.h)
    return true
  }
  if (isShiftDigitZoomKey(e, 2)) {
    e.preventDefault()
    zoomToSelectionOrFit(gs, dimensions)
    return true
  }
  if (isShiftDigitZoomKey(e, 3)) {
    e.preventDefault()
    gs().zoomToPreset(1, dimensions.w, dimensions.h)
    return true
  }
  const zoomOut = isShiftZoomOutKey(e)
  if (!zoomOut && !isShiftZoomInKey(e)) return false
  e.preventDefault()
  if (!e.repeat) gs().animatedZoomStep(zoomOut ? 1 : -1, null, null, dimensions.w, dimensions.h)
  return true
}

function makeCoalescingNudgeCommand(initialUpdates, nextUpdates) {
  let currentNext = nextUpdates
  const cmd = {
    label: 'Update shapes',
    _reverted: false,
    apply() {
      useCanvasStore.getState().updateShapes(currentNext)
    },
    revert() {
      cmd._reverted = true
      useCanvasStore.getState().updateShapes(initialUpdates)
    },
    extend(updatedNext) {
      currentNext = updatedNext
      useCanvasStore.getState().updateShapes(currentNext)
    },
  }
  return cmd
}

function canCoalesceNudge(prev, key, now) {
  return Boolean(
    prev
    && prev.key === key
    && !prev.cmd._reverted
    && history.stack[history.pointer] === prev.cmd
    && (now - prev.at) <= NUDGE_COALESCE_MS,
  )
}

function applyCoalescedNudge(beforeUpdates, afterUpdates, nudgeCoalesceRef, now = Date.now()) {
  const key = afterUpdates.map((u) => u.id).sort().join(',')
  const prev = nudgeCoalesceRef?.current
  if (canCoalesceNudge(prev, key, now)) {
    prev.cmd.extend(afterUpdates)
    prev.at = now
    return
  }
  const cmd = makeCoalescingNudgeCommand(beforeUpdates, afterUpdates)
  history.execute(cmd)
  if (nudgeCoalesceRef) nudgeCoalesceRef.current = { cmd, key, at: now }
}

function arrowDelta(e) {
  const step = e.shiftKey ? 10 : 1
  const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
  const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
  return { dx, dy }
}

function runArrowNudge(e, gs, nudgeCoalesceRef) {
  const { selectedIds, shapes, editingId, imageFramingShapeId } = gs()
  if (editingId || imageFramingShapeId) return
  const { dx, dy } = arrowDelta(e)
  const ids = [...selectedIds].filter(id => !shapes[id]?.locked)
  if (!ids.length) return

  const beforeUpdates = []
  const afterUpdates = []
  for (const id of nudgeIdsWithContents(shapes, ids)) {
    const s = gs().shapes[id]
    if (!s || s.locked) continue
    beforeUpdates.push({ id, x: s.x, y: s.y })
    afterUpdates.push({ id, x: s.x + dx, y: s.y + dy })
  }
  if (!afterUpdates.length) return

  e.preventDefault()
  applyCoalescedNudge(beforeUpdates, afterUpdates, nudgeCoalesceRef)
  pinMovedMindNodes(afterUpdates.map(u => u.id))
}

function runDeleteSelection(e, gs) {
  const { selectedIds, shapes } = gs()
  if (!selectedIds.size) return
  e.preventDefault()
  const ids = [...selectedIds].filter(id => !shapes[id]?.locked)
  if (!ids.length) return
  if (deleteWithTreeArrows(ids)) return
  history.execute(deleteShapesCommand(useCanvasStore.getState(), ids))
}

function runSelectAll(e, gs) {
  e.preventDefault()
  const { shapes, currentPageId } = gs()
  const ids = Object.values(shapes).filter(s => s.pageId === currentPageId).map(s => s.id)
  gs().setSelection(ids)
}

function runToolKey(shortcutKey, gs) {
  const target = TOOL_KEYS[shortcutKey]
  const inkCycle = ['draw', 'highlight', 'eraser']
  const markCycle = ['note', 'sticky', 'document', 'text']
  const current = gs().currentTool
  if (target === 'draw' && inkCycle.includes(current)) {
    gs().setCurrentTool(inkCycle[(inkCycle.indexOf(current) + 1) % inkCycle.length])
  } else if (target === 'note' && markCycle.includes(current)) {
    gs().setCurrentTool(markCycle[(markCycle.indexOf(current) + 1) % markCycle.length])
  } else if (target === 'select' && current === 'select') {
    // V toggles pointer <-> hand; from hand or comment it returns to the pointer.
    gs().setCurrentTool('hand')
  } else {
    gs().setCurrentTool(target)
  }
  if (document.activeElement?.closest('.nce-toolbar')) document.activeElement.blur()
}

function runCycleFramesTab(e, gs, dimensions, viewportRef) {
  const focus = document.activeElement
  if (focus && focus !== document.body && !viewportRef.current?.contains(focus)) return
  const { shapes, currentPageId } = gs()
  const frames = Object.values(shapes)
    .filter(s => s.pageId === currentPageId && s.type === 'frame')
    .sort((a, b) => a.zIndex - b.zIndex || a.x - b.x)
  if (!frames.length) return
  e.preventDefault()
  const sel = [...gs().selectedIds]
  const currentIdx = sel.length === 1 ? frames.findIndex(f => f.id === sel[0]) : -1
  const nextIdx = e.shiftKey
    ? (currentIdx - 1 + frames.length) % frames.length
    : (currentIdx + 1) % frames.length
  const target = frames[nextIdx]
  gs().setSelection([target.id])
  gs().zoomToShapes([target.id], dimensions.w, dimensions.h, 60)
}

function isDigit0Key(e) {
  return e.key === '0' || e.code === 'Digit0'
}

/** Ordered canvas key actions; the first entry whose `when` matches handles the event. */
export function buildCanvasKeyActions({ gs, dimensions, viewportRef, clipboardRef, pasteOffsetRef, nudgeCoalesceRef = { current: null } }) {
  const mod = (e) => e.metaKey || e.ctrlKey
  return [
    { when: (e) => ARROW_KEYS.has(e.key) && !mod(e) && !e.altKey, run: (e) => runArrowNudge(e, gs, nudgeCoalesceRef) },
    {
      when: (e) => e.shiftKey && !mod(e) && !e.altKey && (e.key === 'g' || e.key === 'G'),
      run: (e) => { e.preventDefault(); useBoardBackground.getState().cycle() },
    },
    { when: (e) => handleShiftZoomKey(e, dimensions), run: () => {} },
    { when: (e) => e.key === 'Delete' || e.key === 'Backspace', run: (e) => runDeleteSelection(e, gs) },
    { when: (e, k) => mod(e) && k === 'z' && !e.shiftKey, run: (e) => { e.preventDefault(); history.undo() } },
    { when: (e, k) => mod(e) && (k === 'y' || (k === 'z' && e.shiftKey)), run: (e) => { e.preventDefault(); history.redo() } },
    { when: (e, k) => mod(e) && k === 'a', run: (e) => runSelectAll(e, gs) },
    {
      when: (e, k) => mod(e) && e.shiftKey && k === 'c',
      run: (e) => { e.preventDefault(); const ids = [...gs().selectedIds]; if (ids.length) copySelectionAsPng(ids) },
    },
    {
      when: (e, k) => mod(e) && e.shiftKey && k === 't',
      run: (e) => { e.preventDefault(); const ids = [...gs().selectedIds]; if (ids.length) copySelectionAsText(ids) },
    },
    {
      when: (e, k) => mod(e) && k === 'c',
      run: () => {
        // Em chat prose (`.chat-markdown`) is not a typing target, so selection
        // can coexist with a canvas shape selection. Do not overwrite browser text copy (A6-363).
        if (hasExternalDomTextSelection(viewportRef.current)) return
        copySelectedShapes({ clipboardRef, pasteOffsetRef, gs })
      },
    },
    {
      when: (e, k) => mod(e) && k === 'v',
      run: (e) => { e.preventDefault(); runClipboardPaste({ clipboardRef, pasteOffsetRef, dimensions, gs }) },
    },
    {
      when: (e, k) => mod(e) && k === 'd',
      run: (e) => {
        const ids = [...gs().selectedIds]
        if (!ids.length) return
        e.preventDefault()
        pasteShapes(withGroupContents(gs().shapes, ids), 24, { dimensions, pasteOffsetRef })
      },
    },
    { when: (e, k) => !mod(e) && !e.shiftKey && !e.altKey && Boolean(TOOL_KEYS[k]), run: (_e, k) => runToolKey(k, gs) },
    {
      when: (e) => mod(e) && (e.key === '=' || e.key === '+'),
      run: (e) => { e.preventDefault(); if (!e.repeat) gs().animatedZoomStep(-1, null, null, dimensions.w, dimensions.h) },
    },
    {
      when: (e) => mod(e) && e.key === '-',
      run: (e) => { e.preventDefault(); if (!e.repeat) gs().animatedZoomStep(1, null, null, dimensions.w, dimensions.h) },
    },
    // Cmd+Shift+0 first — same key as Cmd+0; must not be swallowed by zoom-to-fit.
    {
      when: (e) => mod(e) && e.shiftKey && isDigit0Key(e),
      run: (e) => { e.preventDefault(); gs().setCamera({ x: 0, y: 0, z: 1 }) },
    },
    {
      when: (e) => mod(e) && isDigit0Key(e),
      run: (e) => { e.preventDefault(); gs().zoomToFit(dimensions.w, dimensions.h) },
    },
    {
      when: (e) => e.key === 'Tab' && !mod(e) && !e.altKey,
      run: (e) => runCycleFramesTab(e, gs, dimensions, viewportRef),
    },
  ]
}

export function handleCanvasEscape(e, typingOutsideCanvas, gs) {
  if (handleCommentEscape(e, { editingId: gs().editingId })) return
  const { editingId, imageFramingShapeId } = gs()
  if (!editingId && isCanvasTypingTarget(document.activeElement)) return
  if (!typingOutsideCanvas && handleMindmapEscape()) { e.preventDefault(); return }
  if (editingId) {
    e.preventDefault()
    gs().setEditingId(null)
    return
  }
  if (imageFramingShapeId) {
    e.preventDefault()
    gs().setImageFramingShapeId(null)
    return
  }
  escapeSelection(gs())
}

function acceptsOutsideSuggestionTab(e) {
  return e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && tryAcceptSuggestionFromOutside()
}

function shortcutsBlockedByTyping(e, typingOutsideCanvas) {
  return isCanvasTypingTarget(document.activeElement)
    && !(typingOutsideCanvas && isUndoRedoCombo(e) && isEmptyTypingTarget(document.activeElement))
}

function useTransientModifierKeys(readonly, setSpacePanHeld) {
  useEffect(() => {
    const onSpaceDown = (e) => {
      if (readonly || document.querySelector('dialog[open]') || e.target.closest?.('[role="separator"]')) return
      if (e.code !== 'Space' || e.repeat || isCanvasTypingTarget(document.activeElement)) return
      e.preventDefault()
      transientKeys.spacePan = true
      setSpacePanHeld(true)
    }
    const onSpaceUp = (e) => {
      if (e.code !== 'Space') return
      transientKeys.spacePan = false
      setSpacePanHeld(false)
    }
    const onAltDown = (e) => {
      if (document.querySelector('dialog[open]')) return
      if (e.key !== 'Alt' && e.code !== 'AltLeft' && e.code !== 'AltRight') return
      transientKeys.alt = true
    }
    const onAltUp = (e) => {
      if (e.key !== 'Alt' && e.code !== 'AltLeft' && e.code !== 'AltRight') return
      transientKeys.alt = false
    }
    const onWinBlur = () => {
      transientKeys.spacePan = false
      transientKeys.alt = false
      setSpacePanHeld(false)
    }
    window.addEventListener('keydown', onSpaceDown, true)
    window.addEventListener('keyup', onSpaceUp, true)
    window.addEventListener('keydown', onAltDown, true)
    window.addEventListener('keyup', onAltUp, true)
    window.addEventListener('blur', onWinBlur)
    return () => {
      window.removeEventListener('keydown', onSpaceDown, true)
      window.removeEventListener('keyup', onSpaceUp, true)
      window.removeEventListener('keydown', onAltDown, true)
      window.removeEventListener('keyup', onAltUp, true)
      window.removeEventListener('blur', onWinBlur)
    }
  }, [readonly, setSpacePanHeld])
}

/** Wires shared clipboard subscription, Space/Alt modifiers, and canvas key actions. */
export function useCanvasKeyboard({ readonly, dimensions, gridScope, viewportRef, gs, setSpacePanHeld }) {
  const clipboardRef = useRef([])
  const pasteOffsetRef = useRef(0)
  const nudgeCoalesceRef = useRef(null)

  useEffect(() => subscribeSharedClipboard((shapes) => {
    canvasClipboard.shapes = shapes
    clipboardRef.current = shapes
  }), [])

  useTransientModifierKeys(readonly, setSpacePanHeld)

  useEffect(() => {
    const actions = buildCanvasKeyActions({ gs, dimensions, viewportRef, clipboardRef, pasteOffsetRef, nudgeCoalesceRef })
    const onKeyDown = (e) => {
      if (readonly || document.querySelector('dialog[open]') || e.target.closest?.('[role="separator"]')) return
      const typingOutsideCanvas = isTypingOutsideCanvas(document.activeElement, viewportRef.current)

      if (e.key === 'Escape') {
        handleCanvasEscape(e, typingOutsideCanvas, gs)
        return
      }
      if (!typingOutsideCanvas && handleMindmapKey(e)) return
      if (typingOutsideCanvas && acceptsOutsideSuggestionTab(e)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (holdKeyForOpeningShape(e)) return
      if (shortcutsBlockedByTyping(e, typingOutsideCanvas)) return

      const shortcutKey = typeof e.key === 'string' ? e.key.toLowerCase() : e.key
      for (const action of actions) {
        if (action.when(e, shortcutKey)) {
          action.run(e, shortcutKey)
          return
        }
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [readonly, dimensions, gridScope]) // eslint-disable-line react-hooks/exhaustive-deps
}
