/**
 * A6 Canvas Engine — Document Shape
 *
 * Full-featured rich-text document card, ported from TextDocumentComponent.
 * TipTap is mounted lazily only while editing; view-mode cards render
 * sanitized static ProseMirror-compatible markup for zero idle editor overhead.
 *
 * Title sits ABOVE the document boundary (like Frame labels), auto-derived from
 * the first 3 words of content, and is editable via click-when-selected (file-rename)
 * or double-click. Pointerdown on the title bubbles so move-drag can start (A6-362).
 */
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { researchDocExtensions } from '../../components/writing/researchDocExtensions.js'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { TextStyle } from '@tiptap/extension-text-style'
import Color from '@tiptap/extension-color'
import Highlight from '@tiptap/extension-highlight'
import { highlightInkColor, isLegacyWhiteHighlight } from '../utils/textHighlightPalette'
import { useCanvasStore } from '../core/store'
import { useToolbarCamera } from '../hooks/useToolbarCamera'
import { Dictation } from '../../dictation/extension.js'
import { useEditorDictationTarget } from '../../dictation/targets.js'
import { selectWordAtProseMirrorPos } from '../utils/selectWordAtProseMirrorPos'
import { NativeRichTextToolbar } from './NativeRichTextToolbar'
import { WritingToolbarPortal } from './WritingToolbarPortal'
import { attachDocumentLinkActivation } from '../utils/documentLinkActivation'
import { isA6ShapesPayload } from '../utils/a6ClipboardPayload'
import { DocumentScrollChrome } from '../../components/ui/DocumentScrollChrome.jsx'
import { textColorForBackground, placeholderColorForBackground } from '../utils/colorContrast'
import { writtenFont } from '../utils/writtenShapes'
import { extractDocumentTags, sanitizeDocumentTags } from '../utils/documentTags'
import { documentTitleFromBlocks } from '../utils/documentTitle'
import '../../components/writing/writing.css'
import { inertHtmlBody } from '../utils/inertHtml'
import { sanitizeRichHtml } from '../utils/sanitizeRichHtml'
import { flatOrLifted } from '../utils/canvasElevationShadow'
import {
  addDocumentTrailingBreaks,
  isSingleEmptyParagraphHtml,
  plainTextToParagraphHtml,
  stripInterBlockWhitespace,
} from '../utils/staticProseHtml'

const EMPTY_DOC_HTML = '<p data-placeholder="Start writing..." class="is-empty is-editor-empty"><br></p>'

const A6DocHighlight = Highlight.extend({
  addAttributes() {
    const parent = this.parent?.() || {}
    const baseColor = parent.color || {}
    return {
      ...parent,
      color: {
        ...baseColor,
        parseHTML: (element) => {
          const raw = element.getAttribute('data-color') || element.style?.backgroundColor || null
          return raw && !isLegacyWhiteHighlight(raw) ? raw : null
        },
        renderHTML: (attributes) => {
          if (!attributes.color) return {}
          return {
            'data-color': attributes.color,
            style: `background-color: ${attributes.color}; color: ${highlightInkColor(attributes.color)}`,
          }
        },
      },
    }
  },
})

// Sans docs keep the stack in canvas-engine.css; a doc that chose another family gets its token.
const DOC_FONT = { serif: 'var(--font-content)', mono: 'var(--font-mono)' }

// ── Helpers ──────────────────────────────────────────────────────────────────

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function normalizeMarkAttributes(attrsText) {
  const colorMatch = /\bdata-color\s*=\s*"([^"]*)"/i.exec(attrsText)
    || /\bbackground-color\s*:\s*([^;"]+)/i.exec(attrsText)
  const rawColor = colorMatch?.[1]?.trim() || ''
  if (!rawColor || isLegacyWhiteHighlight(rawColor)) return ''
  const safeColor = escapeHtml(rawColor)
  return ` data-color="${safeColor}" style="background-color: ${safeColor}; color: ${highlightInkColor(rawColor)}"`
}

function addClassToAttrString(attrsText, className) {
  if (/\bclass\s*=\s*"/i.test(attrsText)) {
    return attrsText.replace(/\bclass\s*=\s*"([^"]*)"/i, (_, cur) => {
      const tokens = cur.split(/\s+/).filter(Boolean)
      if (!tokens.includes(className)) tokens.push(className)
      return `class="${tokens.join(' ')}"`
    })
  }
  return `${attrsText} class="${className}"`
}

const HTML_TAG_HINT_RE = /<\/?(?:p|h[1-6]|ul|ol|li|blockquote|pre|hr|br|div|span|strong|b|em|i|u|s|del|ins|code|kbd|mark|a|table|thead|tbody|tr|th|td|caption|colgroup|col|dl|dt|dd|label|input|script|style|iframe|object|embed|svg)\b/i
const LI_BLOCK_START_RE = /^<(?:p|div|ul|ol|blockquote|h[1-6]|pre|table|hr|label)\b/i

function findMatchingCloseLi(html, startIdx) {
  const re = /<(\/?)li\b[^>]*>/gi
  re.lastIndex = startIdx
  let depth = 1
  let match
  while ((match = re.exec(html)) != null) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return { contentEnd: match.index, afterClose: re.lastIndex }
  }
  return { contentEnd: html.length, afterClose: html.length }
}

function wrapInlineLiContent(inner) {
  const trimmed = inner.trim()
  if (!trimmed) return '<p><br class="ProseMirror-trailingBreak"></p>'
  if (LI_BLOCK_START_RE.test(trimmed)) return inner
  const nestedIdx = inner.search(/<(?:ul|ol)\b/i)
  if (nestedIdx === -1) return `<p>${inner}</p>`
  const head = inner.slice(0, nestedIdx)
  const tail = inner.slice(nestedIdx)
  return `${head.trim() ? `<p>${head}</p>` : ''}${tail}`
}

function setDataCheckedAttr(attrsText, checked) {
  const val = checked ? 'true' : 'false'
  if (/\bdata-checked\s*=/i.test(attrsText)) {
    return attrsText.replace(/\bdata-checked\s*=\s*"[^"]*"/i, `data-checked="${val}"`)
  }
  return `${attrsText} data-checked="${val}"`
}

function normalizeTaskListItem(attrsText, inner) {
  const checked = /\bdata-checked\s*=\s*"true"/i.test(attrsText) || /<input\b[^>]*\bchecked\b/i.test(inner)
  const nextAttrs = addClassToAttrString(setDataCheckedAttr(attrsText, checked), 'task-item')
  if (/<label\b/i.test(inner) && /<input\b[^>]*type="checkbox"/i.test(inner)) {
    return `<li${nextAttrs}>${inner}</li>`
  }
  const body = wrapInlineLiContent(inner.replace(/<input\b[^>]*type="checkbox"[^>]*>\s*/gi, ''))
  const checkbox = `<label contenteditable="false"><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label>`
  return `<li${nextAttrs}>${checkbox}<div>${body}</div></li>`
}

function normalizeStaticListItems(html) {
  const openRe = /<li\b([^>]*)>/gi
  let out = ''
  let pos = 0
  let match
  while ((match = openRe.exec(html)) != null) {
    out += html.slice(pos, match.index)
    const attrs = match[1]
    const close = findMatchingCloseLi(html, openRe.lastIndex)
    const inner = normalizeStaticListItems(html.slice(openRe.lastIndex, close.contentEnd))
    out += /\bdata-type="taskItem"/i.test(attrs)
      ? normalizeTaskListItem(attrs, inner)
      : `<li${attrs}>${wrapInlineLiContent(inner)}</li>`
    pos = close.afterClose
    openRe.lastIndex = pos
  }
  return pos === 0 ? html : out + html.slice(pos)
}

function normalizeResearchCitations(html) {
  return html.replace(
    /<sup([^>]*\bclass="[^"]*\ba6-cite\b[^"]*"[^>]*)>(<a\b[^>]*>)([\s\S]*?)<\/a><\/sup>/gi,
    '$2<sup$1>$3</sup></a>',
  )
}

/** Convert plain-text bodies to `<p>` blocks for TipTap so newlines survive entry into edit mode. */
export function documentEditorContent(raw) {
  if (raw == null || String(raw).trim() === '') return ''
  const input = String(raw)
  if (!HTML_TAG_HINT_RE.test(input)) return plainTextToParagraphHtml(input)
  return input
}

/** Normalize stored document body/plain-text into safe read-only ProseMirror markup. */
export function normalizeDocumentStaticHtml(raw) {
  if (raw == null || String(raw).trim() === '') return EMPTY_DOC_HTML
  const input = String(raw)
  if (!HTML_TAG_HINT_RE.test(input)) {
    return plainTextToParagraphHtml(input, { trailingBreak: true })
  }
  const cleaned = stripInterBlockWhitespace(sanitizeRichHtml(input).trim())
  if (!cleaned || isSingleEmptyParagraphHtml(cleaned)) return EMPTY_DOC_HTML
  const normalizedLists = normalizeStaticListItems(
    cleaned
      .replace(/<mark([^>]*)>/gi, (_, attrs) => `<mark${normalizeMarkAttributes(attrs)}>`)
      .replace(/<ul([^>]*\bdata-type="taskList"[^>]*)>/gi, (_, attrs) => `<ul${addClassToAttrString(attrs, 'task-list')}>`),
  )
  return addDocumentTrailingBreaks(
    normalizeResearchCitations(
      normalizedLists.replace(/<table([^>]*)>/gi, (_, attrs) => `<table${addClassToAttrString(attrs, 'a6-table')}>`),
    ),
  )
}

// The doc's family, and for serif a regular heading weight: Georgia has no 600.
function docFontStyle(shape) {
  const font = writtenFont(shape)
  if (!DOC_FONT[font]) return {}
  return {
    '--nce-doc-font': DOC_FONT[font],
    ...(font === 'serif' ? { '--weight-heading': 'var(--weight-regular)' } : {}),
  }
}

function docSurfaceStyle(props) {
  const style = {}
  if (props?.shadow === false) style.boxShadow = flatOrLifted(props)
  const size = Number(props?.fontSize)
  if (size > 0) style['--writing-size'] = `${size}px`
  return style
}

function deriveDocContentMeta(html) {
  if (!html) return { autoTitle: '', plainWords: [] }
  const div = inertHtmlBody(html)
  const blocks = Array.from(div.querySelectorAll('h1, h2, h3, p, li')).map((node) => node.textContent || '')
  const text = (div.textContent || '').trim().replace(/\s+/g, ' ')
  return {
    autoTitle: documentTitleFromBlocks(blocks.length ? blocks : [div.textContent || '']),
    plainWords: text ? text.split(' ').filter(Boolean) : [],
  }
}

function isPlaceholderDocumentTitle(title) {
  if (title == null) return true
  const t = String(title).trim()
  return t === '' || t.toLowerCase() === 'untitled'
}

function applyEditorFocusIntent(editor, shapeId) {
  if (!editor?.view?.dom?.isConnected) return
  window.getSelection()?.removeAllRanges()
  const state = useCanvasStore.getState()
  const raw = state.editingIntent
  const mine = raw && raw.shapeId === shapeId
    ? { clientX: raw.clientX, clientY: raw.clientY, isDoubleClick: !!raw.isDoubleClick }
    : null
  if (mine) useCanvasStore.setState({ editingIntent: null })

  if (mine?.clientX != null && mine?.clientY != null) {
    const r = editor.view.dom.getBoundingClientRect()
    const lx = Math.min(Math.max(mine.clientX, r.left + 2), r.right - 2)
    const ly = Math.min(Math.max(mine.clientY, r.top + 2), r.bottom - 2)
    const pos = editor.view.posAtCoords({ left: lx, top: ly })
      ?? editor.view.posAtCoords({ left: mine.clientX, top: mine.clientY })
    if (pos != null) {
      if (mine.isDoubleClick) selectWordAtProseMirrorPos(editor, pos.pos)
      else {
        editor.commands.setTextSelection(pos.pos)
        editor.commands.focus()
      }
      return
    }
  }
  editor.commands.focus('end')
}

function buildDocExtensions() {
  return [
    // openOnClick off: link activation is owned by attachDocumentLinkActivation.
    StarterKit.configure({ link: { openOnClick: false } }),
    A6DocHighlight.configure({ multicolor: true }),
    TextStyle,
    Color.configure({ types: [TextStyle.name] }),
    TaskList.configure({ HTMLAttributes: { class: 'task-list' } }),
    TaskItem.configure({ nested: true, HTMLAttributes: { class: 'task-item' } }),
    Placeholder.configure({ placeholder: 'Start writing...' }),
    ...researchDocExtensions,
    Dictation,
  ]
}

// ── Active TipTap Editor (lazy-mounted while editing) ────────────────────────

function DocumentTipTapEditor({ shape, updateShape, setEditingId, containerRef, displayTitle }) {
  const camera = useToolbarCamera(true)
  const docEditSessionRef = useRef(0)
  const selfUpdateRef = useRef(false)
  const [toolbarRoot, setToolbarRoot] = useState(null)

  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  const editor = useEditor({
    extensions: buildDocExtensions(),
    content: documentEditorContent(shape.props.htmlContent || shape.props.content || ''),
    editable: true,
    editorProps: {
      // Never insert the canvas shape clipboard envelope as literal text (A6-363).
      handlePaste: (_view, event) => {
        const plain = event.clipboardData?.getData('text/plain')
        if (!isA6ShapesPayload(plain)) return false
        event.preventDefault()
        return true
      },
    },
    onUpdate({ editor: activeEditor }) {
      try {
        selfUpdateRef.current = true
        const html = activeEditor.getHTML()
        const tags = extractDocumentTags(html)
        const cur = useCanvasStore.getState().shapes[shape.id]
        const nextProps = { ...(cur?.props ?? shape.props), content: html, tags }
        if (nextProps.htmlContent) nextProps.htmlContent = undefined
        updateShape(shape.id, { props: nextProps })
      } catch (err) {
        console.debug('TipTap onUpdate (non-fatal):', err)
      }
    },
  }, [shape.id])

  useEditorDictationTarget(editor, displayTitle || 'Document')

  // Sync external store changes (e.g. from Em edit_shape_content or NotesPane) into TipTap.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (selfUpdateRef.current) { selfUpdateRef.current = false; return }
    const incoming = documentEditorContent(shape.props.htmlContent || shape.props.content || '')
    if (incoming && incoming !== editor.getHTML()) {
      editor.commands.setContent(incoming, { emitUpdate: false })
    }
  }, [shape.props.content, shape.props.htmlContent, editor])

  // Focus & place caret once mounted; clear ranges when unmounting back to static view.
  useEffect(() => {
    if (!editor) return undefined
    editor.setEditable(true)
    const session = ++docEditSessionRef.current
    let innerRaf = null
    const outerRaf = requestAnimationFrame(() => {
      if (session !== docEditSessionRef.current) return
      innerRaf = requestAnimationFrame(() => {
        if (session !== docEditSessionRef.current) return
        try {
          applyEditorFocusIntent(editor, shape.id)
        } catch (err) {
          console.debug('TipTap focus (non-fatal):', err)
        }
      })
    })
    return () => {
      cancelAnimationFrame(outerRaf)
      if (innerRaf != null) cancelAnimationFrame(innerRaf)
      try {
        window.getSelection()?.removeAllRanges()
        editor?.view?.dom?.blur()
      } catch (err) {
        console.debug('TipTap blur (non-fatal):', err)
      }
    }
  }, [editor, shape.id])

  // Clear cross-editor selection bleed on blur
  useEffect(() => {
    const dom = editor?.view?.dom
    if (!dom) return undefined
    const handleBlur = () => {
      requestAnimationFrame(() => {
        try {
          const sel = window.getSelection()
          if (sel && dom.contains(sel.anchorNode)) sel.removeAllRanges()
        } catch { /* ignore */ }
      })
    }
    dom.addEventListener('blur', handleBlur)
    return () => dom.removeEventListener('blur', handleBlur)
  }, [editor])

  // Click-outside: exit content editing when pointer lands outside containerRef + toolbar
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        const toolbarEl = document.getElementById('nce-writing-toolbar-root')
        if (toolbarEl && toolbarEl.contains(e.target)) return
        setEditingId(null)
      }
    }
    window.addEventListener('pointerdown', handleOutsideClick, true)
    return () => window.removeEventListener('pointerdown', handleOutsideClick, true)
  }, [containerRef, setEditingId])

  const TOOLBAR_H = 48
  const shapeScreenTop = (shape.y + camera.y) * camera.z
  const shapeScreenBottom = (shape.y + shape.h + camera.y) * camera.z
  const idealLeft = (shape.x + shape.w / 2 + camera.x) * camera.z
  const idealTop = shapeScreenTop - 26 * camera.z - TOOLBAR_H

  return (
    <>
      <EditorContent editor={editor} />
      {toolbarRoot && (
        <WritingToolbarPortal
          toolbarRoot={toolbarRoot}
          idealLeft={idealLeft}
          idealTop={idealTop}
          shapeScreenTop={shapeScreenTop}
          shapeScreenBottom={shapeScreenBottom}
          onPointerDown={e => e.stopPropagation()}
        >
          <NativeRichTextToolbar editor={editor} shapeId={shape.id} />
        </WritingToolbarPortal>
      )}
    </>
  )
}

// ── Title Row ────────────────────────────────────────────────────────────────

function DocumentTitleRow({
  fg,
  placeholderFg,
  isTitleEditing,
  isTitleEditingRef,
  titleInputRef,
  titleDraft,
  displayTitle,
  beginTitleEdit,
  onTitlePointerDown,
  handleTitleChange,
  commitTitle,
  handleTitleKeyDown,
}) {
  return (
    <div
      className="nce-document__title-row"
      onPointerDown={onTitlePointerDown}
      onDoubleClick={e => {
        e.stopPropagation()
        e.preventDefault()
        if (!isTitleEditingRef.current) beginTitleEdit()
      }}
      style={{ pointerEvents: 'all', color: fg }}
    >
      {isTitleEditing ? (
        <input
          ref={titleInputRef}
          className="nce-document__title-input"
          style={{ color: fg }}
          value={titleDraft}
          onChange={handleTitleChange}
          onBlur={commitTitle}
          onKeyDown={handleTitleKeyDown}
          onPointerDown={e => e.stopPropagation()}
          placeholder="Document title…"
        />
      ) : (
        <span
          className={`nce-document__title-label${displayTitle ? '' : ' nce-document__title-label--empty'}`}
          style={{ color: displayTitle ? fg : placeholderFg }}
        >
          {displayTitle || 'Add title…'}
        </span>
      )}
    </div>
  )
}

// ── Component ────────────────────────────────────────────────────────────────

export function DocumentShape({ shape, isEditing, _onStopEdit }) {
  const updateShape = useCanvasStore(s => s.updateShape)
  const setEditingId = useCanvasStore(s => s.setEditingId)
  const setSelection = useCanvasStore(s => s.setSelection)

  const containerRef = useRef(null)
  const isEditingRef = useRef(isEditing)
  const [isTitleEditing, setIsTitleEditing] = useState(false)
  const isTitleEditingRef = useRef(false)
  const titleInputRef = useRef(null)
  const titlePtrRef = useRef(null)
  const titleGestureRef = useRef({ onEnd: null, raf: null })

  useLayoutEffect(() => { isEditingRef.current = isEditing }, [isEditing])
  useLayoutEffect(() => { isTitleEditingRef.current = isTitleEditing }, [isTitleEditing])

  const clearTitleGesture = useCallback(() => {
    const g = titleGestureRef.current
    if (g.onEnd) {
      window.removeEventListener('pointerup', g.onEnd, true)
      window.removeEventListener('pointercancel', g.onEnd, true)
      g.onEnd = null
    }
    if (g.raf != null) {
      cancelAnimationFrame(g.raf)
      g.raf = null
    }
    titlePtrRef.current = null
  }, [])

  useEffect(() => () => clearTitleGesture(), [clearTitleGesture])

  const beginTitleEdit = useCallback(() => {
    if (!useCanvasStore.getState().shapes[shape.id]) return
    if (useCanvasStore.getState().editingId === shape.id) setEditingId(null)
    setSelection([shape.id])
    setIsTitleEditing(true)
  }, [shape.id, setEditingId, setSelection])

  const onTitlePointerDown = useCallback((e) => {
    if (isTitleEditingRef.current) {
      e.stopPropagation()
      return
    }
    if (e.button !== 0) return
    clearTitleGesture()
    const wasSelected = useCanvasStore.getState().selectedIds.has(shape.id)
    titlePtrRef.current = { wasSelected, x: e.clientX, y: e.clientY }
    const onEnd = (ev) => {
      const st = titlePtrRef.current
      clearTitleGesture()
      if (ev.type === 'pointercancel' || !st?.wasSelected) return
      const dx = ev.clientX - st.x
      const dy = ev.clientY - st.y
      if (dx * dx + dy * dy > 16) return
      titleGestureRef.current.raf = requestAnimationFrame(() => {
        titleGestureRef.current.raf = null
        beginTitleEdit()
      })
    }
    titleGestureRef.current.onEnd = onEnd
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
  }, [shape.id, beginTitleEdit, clearTitleGesture])

  const storedTitle = shape.props.title ?? null
  const explicitTitle = isPlaceholderDocumentTitle(storedTitle) ? null : storedTitle
  const { autoTitle, plainWords } = useMemo(
    () => deriveDocContentMeta(shape.props.content),
    [shape.props.content],
  )
  const displayTitle = explicitTitle !== null ? explicitTitle : autoTitle
  const titleDraftRef = useRef(displayTitle)
  const [titleDraft, setTitleDraft] = useState(displayTitle)

  const isResearchReport = shape.meta?.a6Kind === 'research-report'
  const hideAutoTitleStrip =
    explicitTitle == null &&
    plainWords.length > 0 &&
    plainWords.length <= 3 &&
    autoTitle === plainWords.join(' ')

  useEffect(() => {
    setTitleDraft(displayTitle)
    titleDraftRef.current = displayTitle
  }, [displayTitle])

  useEffect(() => {
    if (isTitleEditing && titleInputRef.current) {
      titleInputRef.current.focus()
      titleInputRef.current.select()
    }
  }, [isTitleEditing])

  const commitTitle = useCallback(() => {
    const trimmed = (titleDraftRef.current ?? '').trim()
    const next = trimmed === '' || isPlaceholderDocumentTitle(trimmed) ? null : trimmed
    const prevStored = shape.props.title ?? null
    const prevNorm = isPlaceholderDocumentTitle(prevStored) ? null : prevStored
    if (next !== prevNorm) {
      updateShape(shape.id, { props: { ...shape.props, title: next } })
    }
    setIsTitleEditing(false)
  }, [shape, updateShape])

  const handleTitleChange = useCallback((e) => {
    titleDraftRef.current = e.target.value
    setTitleDraft(e.target.value)
  }, [])

  const handleTitleKeyDown = useCallback((e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitTitle()
      e.stopPropagation()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      titleDraftRef.current = displayTitle
      setTitleDraft(displayTitle)
      setIsTitleEditing(false)
    }
    e.stopPropagation()
  }, [displayTitle, commitTitle])

  // Native bubble-phase blocker — keeps canvas drag off while editing body/title.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    const shapeId = shape.id
    const handler = (e) => {
      if (isEditingRef.current || isTitleEditingRef.current || useCanvasStore.getState().editingId === shapeId) {
        e.stopPropagation()
      }
    }
    container.addEventListener('pointerdown', handler)
    return () => container.removeEventListener('pointerdown', handler)
  }, [shape.id, isEditing, isTitleEditing])

  // View-mode single-click hyperlinks
  useEffect(() => {
    const root = containerRef.current
    if (!root) return undefined
    return attachDocumentLinkActivation(root, {
      isEditing: () => isEditingRef.current || useCanvasStore.getState().editingId === shape.id,
    })
  }, [shape.id])

  const handlePointerDown = useCallback((e) => {
    if (isEditing) e.stopPropagation()
  }, [isEditing])

  const rawBody = shape.props.htmlContent || shape.props.content || ''
  const staticHtml = useMemo(
    () => (isEditing ? '' : normalizeDocumentStaticHtml(rawBody)),
    [isEditing, rawBody],
  )
  const tags = useMemo(() => sanitizeDocumentTags(shape.props.tags), [shape.props.tags])
  const bg = shape.props.background ?? '#FFFFFF'
  const fg = textColorForBackground(bg)
  const placeholderFg = placeholderColorForBackground(bg)

  return (
    <div
      ref={containerRef}
      className="nce-document-wrapper"
      data-doc-id={shape.id}
      style={{ position: 'relative', width: '100%', height: '100%' }}
    >
      {(!hideAutoTitleStrip || isTitleEditing) && (
        <DocumentTitleRow
          fg={fg}
          placeholderFg={placeholderFg}
          isTitleEditing={isTitleEditing}
          isTitleEditingRef={isTitleEditingRef}
          titleInputRef={titleInputRef}
          titleDraft={titleDraft}
          displayTitle={displayTitle}
          beginTitleEdit={beginTitleEdit}
          onTitlePointerDown={onTitlePointerDown}
          handleTitleChange={handleTitleChange}
          commitTitle={commitTitle}
          handleTitleKeyDown={handleTitleKeyDown}
        />
      )}

      <div
        className={`nce-document${isEditing ? ' nce-document--editing' : ''}`}
        onPointerDown={handlePointerDown}
        style={{
          pointerEvents: 'auto',
          backgroundColor: bg,
          color: fg,
          '--nce-doc-fg': fg,
          '--nce-doc-placeholder': placeholderFg,
          ...docFontStyle(shape),
          ...docSurfaceStyle(shape.props),
        }}
      >
        <DocumentScrollChrome
          wrapClassName="nce-document__scroll-wrap"
          scrollClassName="nce-document__scroll"
          scrollStyle={{ cursor: 'default' }}
        >
          <div className={`nce-document__content text-document-content${isResearchReport ? ' a6-research-doc' : ''}`}>
            {isEditing ? (
              <DocumentTipTapEditor
                shape={shape}
                updateShape={updateShape}
                setEditingId={setEditingId}
                containerRef={containerRef}
                displayTitle={displayTitle}
              />
            ) : (
              <div
                className="ProseMirror tiptap nce-document__static"
                dangerouslySetInnerHTML={{ __html: staticHtml }}
              />
            )}
          </div>
        </DocumentScrollChrome>

        {tags.length > 0 && (
          <div className="nce-document__tags">
            {tags.map(tag => (
              <span key={tag} className="nce-document__tag">#{tag}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
