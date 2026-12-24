/**
 * A6 Canvas Engine — Text Shape
 *
 * Plain text block with auto-height: width is fixed (user-resizable),
 * height grows/shrinks to fit content via ResizeObserver.
 * TipTap (ProseMirror) for editing so double-click word selection is reliable.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { isSoleUnlocked, useToolbarCamera } from '../hooks/useToolbarCamera'
import { InlinePlainTipTapEditor } from './InlinePlainTipTapEditor'
import { NativeRichTextToolbar } from './NativeRichTextToolbar'
import { WritingToolbarPortal } from './WritingToolbarPortal'
import { commitTextEditHistory } from '../utils/commitTextEditHistory'
import { normalizeAuthoredRichHtml } from '../utils/normalizeRichHtml'
import { attachDocumentLinkActivation } from '../utils/documentLinkActivation'
import { letterSpacingCss, textTransformCss } from '../utils/textTypography'
import { stripInterBlockWhitespace } from '../utils/staticProseHtml'

const MIN_TEXT_HEIGHT = 26

/**
 * Line-height already holds descenders at 1.45. A tight line (about 1.2)
 * sits flush with the box, and zoomed overflow:hidden shaves g, y, p.
 * Only those tight lines get a couple of pixels. Adding it to every
 * block makes the box taller than the text and changes where a click lands.
 */
function tightLineDescenderSlack(contentEl) {
  if (!contentEl || typeof getComputedStyle !== 'function') return 0
  const cs = getComputedStyle(contentEl)
  const fontSize = parseFloat(cs.fontSize)
  const lineHeight = parseFloat(cs.lineHeight)
  if (!fontSize || !lineHeight) return 0
  if (lineHeight / fontSize >= 1.35) return 0
  return Math.max(2, Math.ceil(fontSize * 0.08))
}

/**
 * Natural content height, ignoring the shape's current clip box.
 * @param {HTMLElement|null} contentEl
 * @param {{ mutateStyles?: boolean }} [opts]
 *   mutateStyles — temporarily clear height constraints (needed when the
 *   parent clips with overflow:hidden). Avoid while the user is typing:
 *   mutating live editor styles on every Enter causes a visible flash.
 */
function measureContentHeight(contentEl, { mutateStyles = true } = {}) {
  if (!contentEl) return 0
  if (!mutateStyles) {
    return contentEl.scrollHeight
  }
  // When the parent clips (overflow:hidden + contain:layout), temporarily
  // release height constraints so we don't sync a collapsed measurement and
  // permanently truncate visible text (A6-317).
  const prevHeight = contentEl.style.height
  const prevMinHeight = contentEl.style.minHeight
  const prevMaxHeight = contentEl.style.maxHeight
  contentEl.style.height = 'auto'
  contentEl.style.minHeight = '0'
  contentEl.style.maxHeight = 'none'
  const contentH = contentEl.scrollHeight
  contentEl.style.height = prevHeight
  contentEl.style.minHeight = prevMinHeight
  contentEl.style.maxHeight = prevMaxHeight
  return contentH
}

export function TextShape({ shape, selected, isEditing, _onStartEdit, onStopEdit }) {
  const updateShape = useCanvasStore(s => s.updateShape)
  // Camera and selection count only place and show this text's own floating
  // format bar, so they are gated: an unselected text does not re-render on pan
  // or when another shape is selected.
  const camera = useToolbarCamera(isEditing, selected)
  const soleSelected = useCanvasStore(s => selected && isSoleUnlocked(s, shape))
  // Scoped to selected text only: dragging another shape must not tear down
  // ResizeObservers or re-measure every unrelated text block on the board.
  const isSelectedDragging = useCanvasStore(s => selected && s.isDragging)

  const [editorRef, setEditorRef] = useState(null)
  const [toolbarRoot, setToolbarRoot] = useState(null)
  // TipTap's useEditor is null on the first paint — bump this when the editor
  // mounts so auto-height can attach to the real content element.
  const [editorMountGen, setEditorMountGen] = useState(0)
  /** Props snapshot at edit-session start — canvas undo after blur (A6-332). */
  const editSnapshotRef = useRef(null)

  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  // Snapshot on edit enter; commit canvas history on any exit (blur / Escape /
  // click-outside). TipTap's undo stack dies with the editor mount (A6-332).
  useEffect(() => {
    if (isEditing) {
      const live = useCanvasStore.getState().shapes[shape.id]
      editSnapshotRef.current = {
        content: live?.props?.content ?? shape.props.content ?? '',
        htmlContent: live?.props?.htmlContent ?? shape.props.htmlContent ?? null,
      }
      return undefined
    }
    const before = editSnapshotRef.current
    editSnapshotRef.current = null
    if (!before) return undefined
    const live = useCanvasStore.getState().shapes[shape.id]
    if (!live) return undefined
    commitTextEditHistory({
      store: useCanvasStore,
      shapeId: shape.id,
      before,
      after: {
        content: live.props.content ?? '',
        htmlContent: live.props.htmlContent ?? null,
      },
      label: 'Edit text',
    })
    return undefined
  }, [isEditing, shape.id]) // eslint-disable-line react-hooks/exhaustive-deps -- session boundaries only

  const fontSize = shape.props.fontSize ?? 18
  const color = shape.props.color ?? 'rgba(0,0,0,0.85)'
  const fontFamilyKey = shape.props.fontFamily ?? 'sans'
  const fontFamilyMap = {
    serif: 'Georgia, var(--font-serif, serif)',
    sans:  "'Inter', var(--font-sans, system-ui, sans-serif)",
    mono:  "'SF Mono', 'Courier New', monospace",
  }
  const fontFamily = fontFamilyMap[fontFamilyKey] ?? fontFamilyKey
  const fontWeight = shape.props.fontWeight ?? 400
  const fontStyle = shape.props.fontStyle ?? 'normal'
  const lineHeight = shape.props.lineHeight ?? 1.45
  const textAlign = shape.props.textAlign ?? shape.props.align ?? 'left'
  const fixedHeight = shape.props.fixedHeight === true
  const letterSpacing = letterSpacingCss(shape.props.letterSpacing)
  const textTransform = textTransformCss(shape.props.textTransform)

  const textStyle = {
    fontSize,
    color,
    fontFamily,
    fontWeight,
    fontStyle,
    textAlign,
    lineHeight,
    ...(letterSpacing ? { letterSpacing } : {}),
    ...(textTransform ? { textTransform } : {}),
  }

  const containerRef  = useRef(null)
  const isEditingRef  = useRef(isEditing)
  const rafRef        = useRef(null)
  const syncHeightRef = useRef(null)
  const wasDraggingRef = useRef(false)

  useLayoutEffect(() => { isEditingRef.current = isEditing }, [isEditing])

  useEffect(() => {
    const was = wasDraggingRef.current
    wasDraggingRef.current = isSelectedDragging
    if (was && !isSelectedDragging) syncHeightRef.current?.()
  }, [isSelectedDragging])

  // ── Auto-height: observe the inner content element and sync shape.h ────────
  // The outer .nce-text has inset:0 (constrained to parent), so we observe the
  // first child whose natural height grows with content even inside overflow:hidden.
  // Re-run when editing toggles because the inner element swaps (TipTap vs static div).
  // Skip live remeasure inside syncHeight while dragging/resizing so handles aren't fought.
  // Do NOT depend on content/htmlContent — that tore down ResizeObserver and
  // remeasured (with live style thrash) on every Enter, flashing the text above.
  // TipTap's DOM growth already fires the observer while editing.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const contentEl = container.firstElementChild
    if (!contentEl) return
    const shapeId = shape.id

    const syncHeight = () => {
      const store = useCanvasStore.getState()
      if (store.isDragging) return
      const s = store.shapes[shapeId]
      if (!s) return
      const editing = isEditingRef.current
      // While typing, never mutate live editor styles — scrollHeight is enough
      // with overflow:visible on .nce-shape--editing .nce-text.
      const contentH = measureContentHeight(contentEl, { mutateStyles: !editing })
      if (contentH <= 0) return

      // Layout templates set fixedHeight with pre-clamped copy (content ≈ box).
      // If content clearly overflows the box, treat it as a stale lock (A6-317)
      // and unlock so the pasted/edited text becomes readable again.
      if (s.props?.fixedHeight === true) {
        if (contentH > s.h + 8) {
          store.updateShape(shapeId, {
            h: contentH,
            props: { ...s.props, fixedHeight: undefined, _userMinH: undefined },
          })
        }
        return
      }

      const minH = s.props?._userMinH ?? MIN_TEXT_HEIGHT
      let newH = Math.max(minH, contentH + tightLineDescenderSlack(contentEl))
      // While editing, only grow — never shrink. Shrink+grow on Enter at end
      // of content clipped the block for a frame (visible flash of text above).
      if (editing) newH = Math.max(s.h, newH)
      if (Math.abs(newH - s.h) > 1) {
        store.updateShape(shapeId, { h: newH })
      }
    }

    syncHeightRef.current = syncHeight
    const observer = new ResizeObserver(() => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(syncHeight)
    })
    observer.observe(contentEl)
    syncHeight()

    return () => {
      syncHeightRef.current = null
      observer.disconnect()
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [shape.id, isEditing, fixedHeight, fontSize, editorMountGen])

  // Native bubble-phase blocker — fires after ProseMirror's own listeners but
  // before React's root delegation, preventing the canvas from starting a drag.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const shapeId = shape.id
    const handler = (e) => {
      if (isEditingRef.current || useCanvasStore.getState().editingId === shapeId) {
        e.stopPropagation()
      }
    }
    container.addEventListener('pointerdown', handler)
    return () => container.removeEventListener('pointerdown', handler)
  }, [shape.id, isEditing])

  useEffect(() => {
    const root = containerRef.current
    if (!root) return undefined
    return attachDocumentLinkActivation(root, {
      isEditing: () =>
        isEditingRef.current || useCanvasStore.getState().editingId === shape.id,
    })
  }, [shape.id])

  const handleUpdate = useCallback(
    (text, html) => {
      // User typing/pasting into a text shape must unlock layout-fit clamps
      // (fixedHeight) so auto-height can reveal the full content after blur.
      // mergeShapeProps deletes keys set to undefined.
      const normalizedHtml = html ? normalizeAuthoredRichHtml(html) : ''
      updateShape(shape.id, {
        props: {
          content: text,
          htmlContent: normalizedHtml || undefined,
          fixedHeight: undefined,
          _userMinH: undefined,
        },
      })
    },
    [shape.id, updateShape]
  )

  const handleEditorReady = useCallback((editor) => {
    setEditorRef(editor)
    setEditorMountGen((n) => n + 1)
  }, [])

  return (
    <>
      <div ref={containerRef} className="nce-text" data-font={fontFamilyKey}>
        {isEditing ? (
          <InlinePlainTipTapEditor
            shapeId={shape.id}
            plainContent={shape.props.content ?? ''}
            htmlContent={shape.props.htmlContent ?? null}
            dictationLabel="Text box"
            onUpdate={handleUpdate}
            onBlur={() => onStopEdit?.()}
            onEscape={() => onStopEdit?.()}
            onEditorReady={handleEditorReady}
            className="nce-text__tiptap-wrap"
            style={textStyle}
          />
        ) : shape.props.htmlContent ? (
          <div
            className="nce-text__content nce-text__content--rich"
            style={textStyle}
            dangerouslySetInnerHTML={{
              __html: stripInterBlockWhitespace(normalizeAuthoredRichHtml(shape.props.htmlContent)),
            }}
          />
        ) : (
          <div className="nce-text__content" style={textStyle}>
            {shape.props.content || ''}
          </div>
        )}
      </div>

      {((isEditing) || (selected && soleSelected && !isSelectedDragging)) && toolbarRoot && (() => {
        const TOOLBAR_H = 44
        const shapeScreenTop = (shape.y + camera.y) * camera.z
        const shapeScreenBottom = (shape.y + shape.h + camera.y) * camera.z
        const idealLeft = (shape.x + shape.w / 2 + camera.x) * camera.z
        const idealTop = shapeScreenTop - 12 * camera.z - TOOLBAR_H

        return (
          <WritingToolbarPortal
            toolbarRoot={toolbarRoot}
            idealLeft={idealLeft}
            idealTop={idealTop}
            shapeScreenTop={shapeScreenTop}
            shapeScreenBottom={shapeScreenBottom}
          >
            <NativeRichTextToolbar editor={isEditing ? editorRef : null} variant="inline" shapeId={shape.id} />
          </WritingToolbarPortal>
        )
      })()}
    </>
  )
}
