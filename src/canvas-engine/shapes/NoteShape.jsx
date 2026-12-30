/**
 * A6 Canvas Engine — Note Shape
 *
 * Two variants:
 *  card   — dense info card: Inter 14px/500, subtle shadow, free-form size (default)
 *  sticky — classic sticky note: Inter 22px/500, elevated shadow, square-ish
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { isSoleUnlocked, useToolbarCamera } from '../hooks/useToolbarCamera'
import { InlinePlainTipTapEditor } from './InlinePlainTipTapEditor'
import { NativeRichTextToolbar } from './NativeRichTextToolbar'
import { WritingToolbarPortal } from './WritingToolbarPortal'
import { canvasNoteElevationShadow, flatOrLifted } from '../utils/canvasElevationShadow'
import { textColorForBackground } from '../utils/colorContrast'
import { markdownToSafeHtml, hasMarkdown } from '../utils/markdownToSafeHtml'
import { commitTextEditHistory } from '../utils/commitTextEditHistory'
import { normalizeAuthoredRichHtml, normalizeRichHtml } from '../utils/normalizeRichHtml'
import { safeColor } from '../utils/sanitizeRichHtml'
import { applyContentRichness, defaultNoteVariant, isStickyVariant, stripToStickyHtml } from '../utils/stickyRichness'
import { attachDocumentLinkActivation } from '../utils/documentLinkActivation'
import { fitNoteToContent } from '../utils/noteContentFit'
import { measureNoteLiveHeight } from '../utils/noteLiveHeight'
import {
  isSingleEmptyParagraphHtml,
  plainTextToParagraphHtml,
  stripInterBlockWhitespace,
} from '../utils/staticProseHtml'

const FONT_FAMILY_CSS = {
  serif: 'var(--font-serif, Georgia, "Times New Roman", serif)',
  sans:  "'Inter', var(--font-sans, system-ui, sans-serif)",
  mono:  '"SF Mono", "Courier New", Consolas, monospace',
}

// A6 native note color palette — single source of truth
export const NOTE_COLORS = {
  yellow:  '#F5CA49',
  orange:  '#F5956B',
  green:   '#8ECFA0',
  blue:    '#7BB3D6',
  purple:  '#B39ED6',
  pink:    '#F0A0B8',
  grey:    '#D4D0CB',
  white:   '#FFFFFF',
  red:     '#E86B5F',
  teal:    '#7DCDC3',
  lime:    '#B5D46E',
}

export function resolveNoteColor(color) {
  if (!color) return NOTE_COLORS.yellow
  // A stored colour reaches CSS and SVG attributes, so it must read as a colour and nothing more.
  if (typeof color !== 'string') return NOTE_COLORS.yellow
  if (color.startsWith('#') || color.startsWith('rgb')) return safeColor(color, NOTE_COLORS.yellow)
  return Object.hasOwn(NOTE_COLORS, color) ? NOTE_COLORS[color] : NOTE_COLORS.yellow
}

function resolveNoteDisplayHtml(props, variant) {
  if (props.htmlContent) {
    let html = normalizeAuthoredRichHtml(props.htmlContent)
    if (isStickyVariant(variant)) html = stripToStickyHtml(html, { authored: true })
    html = stripInterBlockWhitespace(html)
    if (!html || (isSingleEmptyParagraphHtml(html) && !(props.content ?? ''))) return null
    return html
  }
  const src = props.content ?? props.text ?? ''
  if (!src) return null
  if (hasMarkdown(src)) {
    let html = normalizeRichHtml(markdownToSafeHtml(src, { taskLists: !isStickyVariant(variant) }))
    if (isStickyVariant(variant)) html = stripToStickyHtml(html, { authored: false })
    return stripInterBlockWhitespace(html) || null
  }
  if (src.endsWith('\n')) return plainTextToParagraphHtml(src)
  return null
}

function resolveNoteEditHtml(props, variant, displayHtml) {
  if (!props.htmlContent) return displayHtml ?? null
  return isStickyVariant(variant)
    ? stripToStickyHtml(props.htmlContent, { authored: true })
    : normalizeAuthoredRichHtml(props.htmlContent)
}

function measureTargetNoteHeight(containerEl, live, text) {
  const domH = measureNoteLiveHeight(containerEl, { rotation: live.rotation })
  if (domH != null) return domH
  // In a real browser (offsetWidth > 0), synchronous live measurement already
  // sized the note while TipTap was mounted; do not fall back to the text
  // heuristic after TipTap unmounts or height will jump on finalize.
  if (containerEl && containerEl.offsetWidth > 0) return live.h
  return fitNoteToContent({
    text,
    variant: defaultNoteVariant(live.props),
    fontSize: live.props?.fontSize,
    fontFamily: live.props?.fontFamily,
    w: live.w,
    h: live.h,
    fitPolicy: 'grow-box',
  }).h
}

function clearResidualWrapScroll(containerEl) {
  const wrap = containerEl?.querySelector?.('.nce-note__tiptap-wrap')
  if (wrap && wrap.scrollTop > 0 && wrap.scrollHeight <= wrap.clientHeight + 1) {
    wrap.scrollTop = 0
  }
}

function typoChangedSince(prev, next) {
  return Boolean(prev) && (prev.fontSize !== next.fontSize || prev.fontFamilyId !== next.fontFamilyId)
}

export function NoteShape({ shape, selected, isEditing, _onStartEdit, onStopEdit }) {
  const updateShape = useCanvasStore(s => s.updateShape)
  // Camera, selection count and drag state only decide where and whether this
  // note's own floating format bar shows. Each is gated so a note that cannot
  // show the bar does not re-render when another shape is panned past,
  // selected or dragged.
  const camera = useToolbarCamera(isEditing, selected)
  /** Floating format bar only for single selection — multi-select uses the bottom toolbar only */
  const soleSelected = useCanvasStore(s => selected && isSoleUnlocked(s, shape))
  const isDragging = useCanvasStore(s => selected && s.isDragging)
  const variant = defaultNoteVariant(shape.props)
  const bg = resolveNoteColor(shape.props.color)
  const fg = textColorForBackground(bg)

  // Typography — sticky defaults to serif+center+36px, card defaults to sans+left+14px
  const fontFamilyId  = shape.props.fontFamily ?? (variant === 'sticky' ? 'serif' : 'sans')
  const textAlign     = shape.props.textAlign  ?? (variant === 'sticky' ? 'center' : 'left')
  // Cards default top; stickies keep historical vertical centering when unset.
  const verticalAlign = shape.props.verticalAlign ?? (variant === 'sticky' ? 'middle' : 'top')
  const fontSize      = shape.props.fontSize   ?? (variant === 'sticky' ? 36 : 14)
  const fixedHeight   = shape.props.fixedHeight === true
  const fontFamilyCss = FONT_FAMILY_CSS[fontFamilyId] ?? FONT_FAMILY_CSS.serif

  const containerRef   = useRef(null)
  const isEditingRef   = useRef(isEditing)
  const prevEditTypoRef = useRef(null)
  /** Props + geometry snapshot at edit-session start — canvas undo after blur (A6-332 / A6-375). */
  const editSnapshotRef = useRef(null)
  /** Coalesce follow-up height-only auto-grow to one rAF while typing (A6-375). */
  const pendingGrowRafRef = useRef(null)
  const pendingGrowTextRef = useRef(null)

  const [editorRef, setEditorRef] = useState(null)
  const [toolbarRoot, setToolbarRoot] = useState(null)

  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  useLayoutEffect(() => { isEditingRef.current = isEditing }, [isEditing])

  /** Grow height to fit content; never shrink, never change width or font. */
  const applyGrowOnlyHeight = useCallback((shapeId, text) => {
    const store = useCanvasStore.getState()
    const live = store.shapes[shapeId]
    if (!live || live.type !== 'note') return
    // Manual resize sets fixedHeight — the user chose this box. Do not grow on
    // edit; overflow scrolls inside the note. (Text shapes unlock on type; notes
    // must not, or resize → edit steals control again.)
    if (live.props?.fixedHeight === true) {
      return
    }
    const targetH = measureTargetNoteHeight(containerRef.current, live, text)
    // Grow-only: height may increase; width and font stay as the user left them.
    const nextH = Math.max(live.h, targetH)
    if (nextH > live.h + 0.5) {
      store.updateShape(shapeId, { h: nextH })
    }
  }, [])

  useLayoutEffect(() => {
    if (!isEditing) {
      prevEditTypoRef.current = null
      return
    }
    if (!fixedHeight) clearResidualWrapScroll(containerRef.current)
    const prev = prevEditTypoRef.current
    const cur = { fontSize, fontFamilyId }
    prevEditTypoRef.current = cur
    if (typoChangedSince(prev, cur)) {
      const live = useCanvasStore.getState().shapes[shape.id]
      applyGrowOnlyHeight(shape.id, live?.props?.content ?? '')
    }
  }, [isEditing, shape.id, shape.h, fixedHeight, fontSize, fontFamilyId, applyGrowOnlyHeight])

  const flushPendingGrow = useCallback((shapeId) => {
    if (pendingGrowRafRef.current != null) {
      cancelAnimationFrame(pendingGrowRafRef.current)
      pendingGrowRafRef.current = null
    }
    const text = pendingGrowTextRef.current
    pendingGrowTextRef.current = null
    if (text == null) return
    applyGrowOnlyHeight(shapeId, text)
  }, [applyGrowOnlyHeight])

  // Snapshot on edit enter; commit one canvas-history entry on any exit path
  // (blur, Escape, or click-outside setEditingId(null)) so Cmd+Z after blur
  // can restore heading/list state TipTap's mounted undo stack no longer holds.
  // Height auto-grow is flushed and included so undo restores text + size together.
  useEffect(() => {
    if (isEditing) {
      const live = useCanvasStore.getState().shapes[shape.id]
      editSnapshotRef.current = {
        content: live?.props?.content ?? shape.props.content ?? '',
        htmlContent: live?.props?.htmlContent ?? shape.props.htmlContent ?? null,
        w: live?.w ?? shape.w,
        h: live?.h ?? shape.h,
      }
      return undefined
    }
    const before = editSnapshotRef.current
    editSnapshotRef.current = null
    if (!before) return undefined
    flushPendingGrow(shape.id)
    const live = useCanvasStore.getState().shapes[shape.id]
    if (!live) return undefined
    commitTextEditHistory({
      store: useCanvasStore,
      shapeId: shape.id,
      before,
      after: {
        content: live.props.content ?? '',
        htmlContent: live.props.htmlContent ?? null,
        w: live.w,
        h: live.h,
      },
      label: 'Edit note',
    })
    return undefined
  }, [isEditing, shape.id, flushPendingGrow]) // eslint-disable-line react-hooks/exhaustive-deps -- session boundaries only

  // Native bubble-phase blocker — same pattern as DocumentShape.
  // Fires after ProseMirror's own listeners but before React's root delegation,
  // so the canvas never receives pointer events while the note is being edited.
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

  // View-mode links: open on click. Same helper as documents — click vs drag,
  // and a link click must not also enter edit.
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
      const normalizedHtml = html ? normalizeAuthoredRichHtml(html) : ''
      const richness = isStickyVariant(variant) ? 'sticky' : 'rich'
      const next = applyContentRichness(
        { content: text, htmlContent: normalizedHtml || undefined },
        richness,
        { authored: true },
      )
      const isCleared = next.content === '' && (!next.htmlContent || isSingleEmptyParagraphHtml(next.htmlContent))
      // Partial props patch — avoid spreading a stale shape.props closure over
      // concurrent toolbar updates (font size / color) during the edit session.
      updateShape(shape.id, {
        props: {
          content: isCleared ? '' : next.content,
          htmlContent: isCleared ? undefined : next.htmlContent,
        },
      })
      const growText = isCleared ? '' : (next.content ?? text ?? '')
      applyGrowOnlyHeight(shape.id, growText)
      // Follow-up rAF grow catches any async layout settle; flush on edit exit
      // covers fast type → immediate deselect.
      pendingGrowTextRef.current = growText
      if (pendingGrowRafRef.current != null) cancelAnimationFrame(pendingGrowRafRef.current)
      pendingGrowRafRef.current = requestAnimationFrame(() => {
        pendingGrowRafRef.current = null
        const pendingText = pendingGrowTextRef.current
        pendingGrowTextRef.current = null
        if (pendingText == null) return
        applyGrowOnlyHeight(shape.id, pendingText)
      })
    },
    [shape.id, updateShape, variant, applyGrowOnlyHeight]
  )

  // Cancel pending grow if the shape unmounts mid-edit.
  useEffect(() => () => {
    if (pendingGrowRafRef.current != null) {
      cancelAnimationFrame(pendingGrowRafRef.current)
      pendingGrowRafRef.current = null
    }
  }, [shape.id])

  // When editing, stop all pointer events from reaching the canvas.
  // For padding clicks (outside ProseMirror), also re-focus the editor.
  // This matches the DocumentShape / Tldraw pattern: stop at the container,
  // never inside TipTap, so ProseMirror's own pointer tracking is uninterrupted.
  const handleContainerPointerDown = useCallback((e) => {
    if (!isEditing) return
    e.stopPropagation()
    const pm = e.currentTarget.querySelector('.ProseMirror[contenteditable]')
    if (pm && !pm.contains(e.target)) {
      pm.focus()
    }
  }, [isEditing])

  const className = `nce-note nce-note--${variant}${bg === '#FFFFFF' ? ' nce-note--white' : ''}`
  const boxShadow = flatOrLifted(shape.props, canvasNoteElevationShadow(bg))

  // Display HTML for the non-editing view. Prefer a stored htmlContent (set at
  // creation by the executor), but fall back to converting Markdown found in
  // content/text. This keeps notes formatted on the live daily canvas even when
  // they arrive without htmlContent — older saved snapshots, or any create path
  // that bypassed textContentPropsFromConfig (which only ran at creation time).
  const displayHtml = useMemo(
    () => resolveNoteDisplayHtml(shape.props, variant),
    [shape.props.htmlContent, shape.props.content, shape.props.text, variant],
  )
  const editHtml = useMemo(
    () => resolveNoteEditHtml(shape.props, variant, displayHtml),
    [shape.props.htmlContent, variant, displayHtml],
  )

  const noteClassName = `${className} nce-note--valign-${verticalAlign}`

  return (
    <>
      <div
        ref={containerRef}
        className={noteClassName}
        data-font={fontFamilyId}
        style={{ background: bg, position: 'absolute', inset: 0, fontFamily: fontFamilyCss, textAlign, fontSize, boxShadow }}
        onPointerDown={isEditing ? handleContainerPointerDown : undefined}
      >
        {isEditing ? (
          <InlinePlainTipTapEditor
            shapeId={shape.id}
            plainContent={shape.props.content ?? ''}
            // Prefer stored htmlContent; fall back to markdown-derived display HTML
            // so edit mode keeps headings/bold instead of flattening to plain text
            // (A6-328 / A6-331 click-in flicker). Stickies already go through
            // stripToStickyHtml in displayHtml.
            htmlContent={editHtml}
            richness={isStickyVariant(variant) ? 'sticky' : 'rich'}
            dictationLabel={isStickyVariant(variant) ? 'Sticky note' : 'Note'}
            onUpdate={handleUpdate}
            onBlur={() => onStopEdit?.()}
            onEscape={() => onStopEdit?.()}
            onEditorReady={setEditorRef}
            className="nce-note__tiptap-wrap"
            style={{ color: fg }}
          />
        ) : displayHtml ? (
          <div
            className="nce-note__body nce-note__body--rich"
            style={{ color: fg }}
            data-placeholder={variant === 'sticky' ? 'Note' : 'Label'}
            dangerouslySetInnerHTML={{ __html: displayHtml }}
          />
        ) : (
          <div
            className="nce-note__body"
            style={{ color: fg }}
            data-placeholder={variant === 'sticky' ? 'Note' : 'Label'}
          >
            {shape.props.content || ''}
          </div>
        )}
      </div>

      {((isEditing) || (selected && soleSelected && !isDragging)) && toolbarRoot && (() => {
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
