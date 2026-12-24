/**
 * Rich TipTap surface for note/text shapes (ProseMirror).
 * Supports inline marks (bold, italic, underline, highlight, color)
 * and exposes the editor instance via onEditorReady for toolbar integration.
 */
import { useEffect, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { useCanvasStore } from '../core/store'
import { inlineRichExtensions } from './inlineRichSchema.js'
import { isDictatingInto } from '../../dictation/controller.js'
import { useEditorDictationTarget } from '../../dictation/targets.js'
import { takeTypeAhead } from '../utils/typeAhead'
import { scheduleApplyTipTapEditingIntent } from '../utils/applyTipTapEditingIntent'
import { isA6ShapesPayload } from '../utils/a6ClipboardPayload'
import {
  normalizeAuthoredPlainFromEditor,
  normalizeAuthoredRichHtml,
} from '../utils/normalizeRichHtml'

function plainToParagraphHtml(text) {
  if (text == null || text === '') return '<p></p>'
  const lines = String(text).replace(/\r\n/g, '\n').split('\n')
  return lines
    .map((ln) => {
      const p = document.createElement('p')
      if (ln) p.textContent = ln
      return p.outerHTML
    })
    .join('')
}

function initialEditorHtml(htmlContent, plainContent) {
  if (htmlContent) return normalizeAuthoredRichHtml(htmlContent)
  return plainToParagraphHtml(plainContent)
}

function flushEditorBlurUpdate(editor, plainContentRef, userClearedRef, hasDocChangedRef, onUpdateRef) {
  if (!hasDocChangedRef.current) return
  try {
    const plain = normalizeAuthoredPlainFromEditor(editor.getText({ blockSeparator: '\n' }))
    const html = normalizeAuthoredRichHtml(editor.getHTML())
    const prior = String(plainContentRef.current || '')
    if (plain || !prior.trim() || userClearedRef.current) {
      onUpdateRef.current?.(plain, html)
    }
  } catch (_) {
    /* non-fatal */
  }
}

export function InlinePlainTipTapEditor({
  shapeId,
  plainContent,
  htmlContent,
  onUpdate,
  onBlur,
  onEscape,
  onEditorReady,
  className,
  style,
  /** 'sticky' = marks only (no headings/lists); 'rich' = full inline schema */
  richness = 'rich',
  /** What the dictation pill calls this surface ("into Sticky note"). */
  dictationLabel,
  /** Single-idea labels take dictated paragraph breaks as spaces. */
  dictationOneParagraph = false,
}) {
  const editSessionRef = useRef(0)
  const onUpdateRef = useRef(onUpdate)
  const onEscapeRef = useRef(onEscape)
  const plainContentRef = useRef(plainContent)
  const userClearedRef = useRef(false)
  const hasDocChangedRef = useRef(false)
  const isStickyRichness = richness === 'sticky'

  useEffect(() => { onUpdateRef.current = onUpdate }, [onUpdate])
  useEffect(() => { onEscapeRef.current = onEscape }, [onEscape])
  useEffect(() => { plainContentRef.current = plainContent }, [plainContent])

  const editor = useEditor(
    {
      extensions: inlineRichExtensions({ sticky: isStickyRichness }),
      content: initialEditorHtml(htmlContent, plainContent),
      editable: true,
      editorProps: {
        attributes: { class: 'nce-inline-rich-prose' },
        // Never insert the canvas shape clipboard envelope as literal text (A6-363).
        handlePaste: (_view, event) => {
          const plain = event.clipboardData?.getData('text/plain')
          if (!isA6ShapesPayload(plain)) return false
          event.preventDefault()
          return true
        },
        handleDOMEvents: {
          keydown: (_view, e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              onEscapeRef.current?.()
              return true
            }
            return false
          },
        },
      },
      onUpdate: ({ editor: ed, transaction }) => {
        const plain = normalizeAuthoredPlainFromEditor(ed.getText({ blockSeparator: '\n' }))
        const html = normalizeAuthoredRichHtml(ed.getHTML())
        // Guard against destroy/blur transactions that briefly empty the doc and
        // would otherwise persist truncated content when the shape exits edit.
        // Focused + docChanged distinguishes a user clear (A6-364) from teardown.
        const prior = String(plainContentRef.current || '')
        if (!plain && prior.trim()) {
          if (!(ed.isFocused && transaction?.docChanged)) return
          userClearedRef.current = true
        } else if (plain) {
          userClearedRef.current = false
        }
        if (transaction?.docChanged) hasDocChangedRef.current = true
        onUpdateRef.current?.(plain, html)
      },
    },
    // Remount when richness tier changes (e.g. sticky ↔ card) so TipTap schema matches.
    [shapeId, isStickyRichness]
  )

  useEffect(() => {
    hasDocChangedRef.current = false
  }, [editor, shapeId])

  useEffect(() => {
    if (editor) onEditorReady?.(editor)
  }, [editor, onEditorReady])

  useEditorDictationTarget(editor, dictationLabel, { oneParagraph: dictationOneParagraph })

  // Letters typed while this shape was opening, before the editor had focus.
  useEffect(() => {
    if (!editor) return
    const takeHeldLetters = () => {
      const held = takeTypeAhead(shapeId)
      if (held) editor.chain().focus('end').insertContent({ type: 'text', text: held }).run()
    }
    editor.on('focus', takeHeldLetters)
    return () => editor.off('focus', takeHeldLetters)
  }, [editor, shapeId])

  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom
    let cancelled = false
    let blurRafId = null
    const handleBlur = () => {
      if (blurRafId != null) cancelAnimationFrame(blurRafId)
      blurRafId = requestAnimationFrame(() => {
        blurRafId = null
        if (cancelled || editor.isDestroyed || !editor.view?.dom?.isConnected) return
        const toolbar = document.getElementById('nce-writing-toolbar-root')
        if (toolbar && toolbar.contains(document.activeElement)) return
        // The macOS mic prompt takes window focus; the shape stays open for the words.
        if (isDictatingInto(editor)) return
        // Flush normalized HTML one last time before the editor unmounts so
        // click-out cannot persist a TipTap trailing empty <p> (A6-332).
        // Skip if the user never mutated the document in this edit session.
        flushEditorBlurUpdate(editor, plainContentRef, userClearedRef, hasDocChangedRef, onUpdateRef)
        onBlur?.()
      })
    }
    dom.addEventListener('blur', handleBlur, true)
    return () => {
      cancelled = true
      if (blurRafId != null) cancelAnimationFrame(blurRafId)
      dom.removeEventListener('blur', handleBlur, true)
    }
  }, [editor, onBlur])

  // Match DocumentShape: double-rAF + session before reading editingIntent.
  // Otherwise React Strict Mode runs effect → clears intent → remount → word coords are gone.
  useEffect(() => {
    if (!editor) return
    const session = ++editSessionRef.current
    let cancelled = false
    let cancelSchedule = () => {}
    let id2 = null

    const id1 = requestAnimationFrame(() => {
      if (cancelled || session !== editSessionRef.current) return
      id2 = requestAnimationFrame(() => {
        if (cancelled || session !== editSessionRef.current) return
        if (!editor?.view?.dom?.isConnected) return
        try {
          window.getSelection()?.removeAllRanges()

          const state = useCanvasStore.getState()
          const raw = state.editingIntent
          const mine =
            raw && raw.shapeId === shapeId
              ? {
                  clientX: raw.clientX,
                  clientY: raw.clientY,
                  isDoubleClick: !!raw.isDoubleClick,
                }
              : null

          if (raw && raw.shapeId === shapeId) {
            useCanvasStore.setState({ editingIntent: null })
          }

          cancelSchedule = scheduleApplyTipTapEditingIntent(editor, mine, {
            sessionRef: editSessionRef,
            session,
            maxFrames: 14,
          })
        } catch (_) {
          /* non-fatal */
        }
      })
    })

    return () => {
      cancelled = true
      cancelAnimationFrame(id1)
      if (id2 != null) cancelAnimationFrame(id2)
      cancelSchedule()
    }
  }, [editor, shapeId])

  if (!editor) return null

  return (
    <div className={className} style={style}>
      <EditorContent editor={editor} />
    </div>
  )
}
