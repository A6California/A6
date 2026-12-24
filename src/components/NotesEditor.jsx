import { useEffect, useRef } from 'react'
import { Extension, InputRule } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Highlight from '@tiptap/extension-highlight'
import { TextStyle } from '@tiptap/extension-text-style'
import Color from '@tiptap/extension-color'
import { highlightInkColor, isLegacyWhiteHighlight } from '../canvas-engine/utils/textHighlightPalette.js'
import { researchDocExtensions } from './writing/researchDocExtensions.js'
import { isA6ShapesPayload } from '../canvas-engine/utils/a6ClipboardPayload.js'
import { notesPane, useOpenNoteTitle, writeShapeHtml } from '../services/notesPane.js'
import { NotesToolbar } from './NotesToolbar.jsx'
import { Dictation } from '../dictation/extension.js'
import { useEditorDictationTarget } from '../dictation/targets.js'
import './writing/writing.css'

const A6NotesHighlight = Highlight.extend({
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

// Markdown writes a task as "- [ ] ", but "- " has already made a bullet by the time "[ ] " arrives.
const BulletToTask = Extension.create({
  name: 'bulletToTask',
  addInputRules() {
    return [new InputRule({
      find: /^\[([ xX]?)\]\s$/,
      handler: ({ state, range, match, chain }) => {
        if (state.selection.$from.node(-1)?.type.name !== 'listItem') return null
        chain().deleteRange(range).toggleTaskList().updateAttributes('taskItem', { checked: /x/i.test(match[1]) }).run()
      },
    })]
  },
})

/** Extensions used by NotesEditor so canvas multicolor highlights and text colors round-trip intact. */
export function buildNotesExtensions(placeholder = 'Start writing…') {
  return [
    // No trailing node: its empty paragraph would count as an edit and rewrite the shape on open.
    StarterKit.configure({ link: { openOnClick: false }, trailingNode: false }),
    A6NotesHighlight.configure({ multicolor: true }),
    TextStyle,
    Color.configure({ types: [TextStyle.name] }),
    TaskList.configure({ HTMLAttributes: { class: 'task-list' } }),
    TaskItem.configure({ nested: true, HTMLAttributes: { class: 'task-item' } }),
    BulletToTask,
    Placeholder.configure({ placeholder }),
    ...researchDocExtensions,
    Dictation,
  ]
}

/**
 * One live editor over a written shape. Markdown shortcuts (# - [ ] >) come
 * from the StarterKit and TaskItem input rules. Every keystroke lands on the
 * shape; changes from elsewhere (the canvas, Em) flow back in unless they are
 * the echo of what this editor just wrote.
 */
export function NotesEditor({ id, html, font = 'sans', placeholder = 'Start writing…' }) {
  const lastWritten = useRef(html)
  const editor = useEditor({
    extensions: buildNotesExtensions(placeholder),
    content: html,
    editorProps: {
      attributes: { class: 'notes-editor text-document-content', 'data-testid': 'notes-editor', 'aria-label': 'Note text' },
      handlePaste: (_view, event) => isA6ShapesPayload(event.clipboardData?.getData('text/plain')),
    },
    onUpdate({ editor }) {
      lastWritten.current = writeShapeHtml(id, editor.getHTML()) ?? lastWritten.current
    },
  }, [id])

  useEffect(() => {
    if (!editor || editor.isDestroyed || html === lastWritten.current) return
    lastWritten.current = html
    editor.commands.setContent(html, { emitUpdate: false })
  }, [editor, html])

  const dictationId = `notes:${id}`
  useEditorDictationTarget(editor, useOpenNoteTitle() || 'Note', { id: dictationId })

  return (
    <>
      <NotesToolbar editor={editor} dictationId={dictationId} font={font} onFont={(next) => notesPane.setFont(id, next)} />
      <EditorContent editor={editor} className="notes-pane__editor" data-font={font} />
    </>
  )
}
