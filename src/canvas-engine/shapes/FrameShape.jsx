/**
 * A6 Canvas Engine — Frame Shape
 *
 * A container frame that:
 * - Clips content to its bounds (overflow: hidden) — shapes inside are "in the frame"
 * - Has a white background by default (configurable via props.background)
 * - Shows a renameable label above (click-when-selected / double-click to edit)
 * - Moves with all its children when dragged (including from the label)
 *
 * The frame renders its label OUTSIDE the clipped area (above the border) so it
 * is always visible regardless of content. Children are rendered by ShapeLayer
 * inside the frame div when shape.parentId === frame.id.
 */
import { useEffect, useRef, useState, useCallback } from 'react'
import { useCanvasStore } from '../core/store'
import { history, updateShapesCommand } from '../core/history'
import { resolveGroupHit } from '../utils/groupResize'

const LABEL_TAP_MAX_DIST_SQ = 16

function hasModifierKey(e) {
  return Boolean(e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)
}

function isGroupedOutsideActive(store, shapeId) {
  return resolveGroupHit(store.shapes, shapeId, store.activeGroupId ?? null).targetId !== shapeId
}

function canEditFrameLabel(store, shapeId) {
  const live = store.shapes[shapeId]
  if (!live || store.currentTool !== 'select' || store.readonly || live.locked) return false
  return !isGroupedOutsideActive(store, shapeId)
}

function canSoleEditFrameLabel(shapeId) {
  const store = useCanvasStore.getState()
  if (!canEditFrameLabel(store, shapeId)) return false
  return store.selectedIds.size === 1 && store.selectedIds.has(shapeId)
}

function resolveFrameVisuals(shape, label, isEditing) {
  const background = shape.props.background ?? '#ffffff'
  const { stroke, strokeWidth, borderRadius } = shape.props
  const hasStroke = typeof stroke === 'string' && stroke && stroke !== 'none' && stroke !== 'transparent'
  const frameStyle = {
    background,
    ...(hasStroke ? { border: `${Number(strokeWidth) || 1}px solid ${stroke}` } : {}),
    ...(Number.isFinite(borderRadius) ? { borderRadius } : {}),
  }
  const isLayoutBox = Boolean(shape.props?.layout?.mode) || shape.meta?.role === 'layout-box'
  const inner = Boolean(shape.parentId) && isLayoutBox && !label && !isEditing
  return { frameStyle, inner, showLabelRow: Boolean(label) || isEditing }
}

function useFrameLabelEdit({ shapeId, label, isEditing, onStopEdit }) {
  const inputRef = useRef(null)
  const [draft, setDraft] = useState(label)
  // Keep a ref in sync so onBlur always reads the latest value regardless of
  // React batching / closure staleness during unmount
  const draftRef = useRef(draft)

  const handleChange = useCallback((e) => {
    draftRef.current = e.target.value
    setDraft(e.target.value)
  }, [])

  // Sync draft when label changes externally, without clobbering active typing
  useEffect(() => {
    if (isEditing) return
    setDraft(label)
    draftRef.current = label
  }, [label, isEditing])

  // Focus + select-all when editing starts
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  const commitLabel = useCallback(() => {
    // Read live store + ref — safe mid-unmount and prevents stale shape.props clobbering.
    // Empty string is allowed and hides the frame label cleanly.
    const trimmed = (draftRef.current ?? '').trim()
    const store = useCanvasStore.getState()
    const live = store.shapes[shapeId]
    if (live) {
      const current = live.props?.label ?? ''
      if (trimmed !== current) {
        history.execute(updateShapesCommand(store, [{ id: shapeId, props: { label: trimmed } }]))
      }
    }
    onStopEdit?.()
  }, [shapeId, onStopEdit])

  const cancelLabel = useCallback(() => {
    const liveLabel = useCanvasStore.getState().shapes[shapeId]?.props?.label ?? ''
    draftRef.current = liveLabel
    setDraft(liveLabel)
    onStopEdit?.()
  }, [shapeId, onStopEdit])

  return { inputRef, draft, handleChange, commitLabel, cancelLabel }
}

function useFrameLabelGesture(shapeId, isEditing) {
  /**
   * Label pointer tracking — same file-rename model as document titles (A6-362):
   * bubble pointerdown so move-drag can start; rename on pointerup when the
   * frame was already sole-selected and the pointer stayed within ~4px.
   */
  const labelPtrRef = useRef(null)
  const labelGestureRef = useRef({ onEnd: null, raf: null })

  const clearLabelGesture = useCallback(() => {
    const g = labelGestureRef.current
    if (g.onEnd) {
      window.removeEventListener('pointerup', g.onEnd, true)
      window.removeEventListener('pointercancel', g.onEnd, true)
      g.onEnd = null
    }
    if (g.raf != null) {
      cancelAnimationFrame(g.raf)
      g.raf = null
    }
    labelPtrRef.current = null
  }, [])

  useEffect(() => () => clearLabelGesture(), [clearLabelGesture])

  const beginLabelEdit = useCallback(() => {
    if (!canSoleEditFrameLabel(shapeId)) return
    const store = useCanvasStore.getState()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, [shapeId])

  const onLabelPointerDown = useCallback((e) => {
    if (isEditing || e.button !== 0 || hasModifierKey(e)) return
    // Detach any prior gesture first — no stacked window listeners.
    clearLabelGesture()
    // Bubble so the canvas can select + start a move drag (hitTest includes
    // the label strip). Do not stopPropagation on a second tap — that blocked
    // select-then-immediate-drag from the label.
    if (!canSoleEditFrameLabel(shapeId)) return
    labelPtrRef.current = { x: e.clientX, y: e.clientY }
    const onEnd = (ev) => {
      const st = labelPtrRef.current
      clearLabelGesture()
      if (ev.type === 'pointercancel' || hasModifierKey(ev) || !st) return
      const dx = ev.clientX - st.x
      const dy = ev.clientY - st.y
      // ~4px screen deadzone — same idea as canvas move deadzone / document titles.
      if (dx * dx + dy * dy > LABEL_TAP_MAX_DIST_SQ) return
      // After the gesture ends so mounting the input cannot be blur-committed.
      labelGestureRef.current.raf = requestAnimationFrame(() => {
        labelGestureRef.current.raf = null
        if (!canSoleEditFrameLabel(shapeId)) return
        beginLabelEdit()
      })
    }
    labelGestureRef.current.onEnd = onEnd
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
  }, [isEditing, shapeId, clearLabelGesture, beginLabelEdit])

  const onLabelDoubleClick = useCallback((e) => {
    const store = useCanvasStore.getState()
    if (isGroupedOutsideActive(store, shapeId)) return
    if (isEditing || hasModifierKey(e) || !canSoleEditFrameLabel(shapeId)) {
      e.stopPropagation()
      return
    }
    e.stopPropagation()
    beginLabelEdit()
  }, [isEditing, shapeId, beginLabelEdit])

  return { onLabelPointerDown, onLabelDoubleClick }
}

function FrameLabelInput({ inputRef, draft, onChange, onCommit, onCancel }) {
  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      onCommit()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
  }
  return (
    <input
      ref={inputRef}
      className="nce-frame__label-input"
      value={draft}
      onChange={onChange}
      onBlur={onCommit}
      onKeyDown={handleKeyDown}
      onPointerDown={e => e.stopPropagation()}
    />
  )
}

export function FrameShape({ shape, isEditing, onStopEdit }) {
  const label = shape.props.label ?? ''
  const { frameStyle, inner, showLabelRow } = resolveFrameVisuals(shape, label, isEditing)
  const { inputRef, draft, handleChange, commitLabel, cancelLabel } = useFrameLabelEdit({
    shapeId: shape.id,
    label,
    isEditing,
    onStopEdit,
  })
  const { onLabelPointerDown, onLabelDoubleClick } = useFrameLabelGesture(shape.id, isEditing)

  return (
    <div className={inner ? 'nce-frame nce-frame--inner' : 'nce-frame'} style={frameStyle}>
      {/* Label — sits above the clipped content area; hidden when label is cleared */}
      {showLabelRow && (
        <div
          className="nce-frame__label-row"
          onPointerDown={onLabelPointerDown}
          onDoubleClick={onLabelDoubleClick}
        >
          {isEditing ? (
            <FrameLabelInput
              inputRef={inputRef}
              draft={draft}
              onChange={handleChange}
              onCommit={commitLabel}
              onCancel={cancelLabel}
            />
          ) : (
            <span className="nce-frame__label">{label}</span>
          )}
        </div>
      )}

      {/* Clipped content area — children render here via ShapeLayer */}
      <div className="nce-frame__clip" />
    </div>
  )
}
