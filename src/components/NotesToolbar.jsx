import { useEffect, useRef, useState } from 'react'
import { useEditorState } from '@tiptap/react'
import { DictationMicButton } from './NotesDictation.jsx'
import { Bold, CheckSquare, Heading1, Heading2, Highlighter, Italic, List, ListOrdered, TextQuote, Underline } from 'lucide-react'
import { toggleExclusiveBlock } from '../canvas-engine/utils/tiptapBlockToggle.js'

const setBlock = (editor, name) => toggleExclusiveBlock(editor, name)

const FONT_META = {
  sans: { label: 'Sans', next: 'serif', nextLabel: 'Serif', pressed: false },
  serif: { label: 'Serif', next: 'mono', nextLabel: 'Mono', pressed: true },
  mono: { label: 'Mono', next: 'sans', nextLabel: 'Sans', pressed: true },
}

const GROUPS = [
  [
    ['h1', 'Heading 1', Heading1, ['heading', { level: 1 }], (e) => e.chain().focus().toggleHeading({ level: 1 }).run()],
    ['h2', 'Heading 2', Heading2, ['heading', { level: 2 }], (e) => e.chain().focus().toggleHeading({ level: 2 }).run()],
  ],
  [
    ['bold', 'Bold (⌘B)', Bold, ['bold'], (e) => e.chain().focus().toggleBold().run()],
    ['italic', 'Italic (⌘I)', Italic, ['italic'], (e) => e.chain().focus().toggleItalic().run()],
    ['underline', 'Underline (⌘U)', Underline, ['underline'], (e) => e.chain().focus().toggleUnderline().run()],
    ['highlight', 'Highlight', Highlighter, ['highlight'], (e) => e.chain().focus().toggleHighlight().run()],
  ],
  [
    ['bullets', 'Bulleted list', List, ['bulletList'], (e) => setBlock(e, 'bulletList')],
    ['numbers', 'Numbered list', ListOrdered, ['orderedList'], (e) => setBlock(e, 'orderedList')],
    ['todo', 'To-do list', CheckSquare, ['taskList'], (e) => setBlock(e, 'taskList')],
    ['quote', 'Quote', TextQuote, ['blockquote'], (e) => setBlock(e, 'blockquote')],
  ],
]

const BUTTONS = GROUPS.flat()

function nextToolbarIndex(key, current, length) {
  if (length <= 0) return -1
  if (key === 'ArrowRight') return (current + 1) % length
  if (key === 'ArrowLeft') return (current - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return -1
}

function syncRovingTabIndex(toolbarEl, activeTestId) {
  if (!toolbarEl) return
  const buttons = [...toolbarEl.querySelectorAll('button:not(:disabled)')]
  const hasActive = buttons.some((b) => b.dataset.testid === activeTestId)
  buttons.forEach((btn, idx) => {
    btn.tabIndex = hasActive ? (btn.dataset.testid === activeTestId ? 0 : -1) : (idx === 0 ? 0 : -1)
  })
}

export function NotesToolbar({ editor, dictationId, font = 'sans', onFont }) {
  const toolbarRef = useRef(null)
  const [rovingTestId, setRovingTestId] = useState('notes-tool-font')
  // Lit only while the caret is in the editor: a blurred editor keeps its old selection (the first line, a heading), which is not where the person is.
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => Object.fromEntries(BUTTONS.map(([key, , , is]) => [key, Boolean(e?.isFocused && e.isActive(...is))])),
  })
  const fontMeta = FONT_META[font] || FONT_META.sans
  const fontTitle = `${fontMeta.label} (click for ${fontMeta.nextLabel})`

  useEffect(() => {
    syncRovingTabIndex(toolbarRef.current, rovingTestId)
  }, [rovingTestId, dictationId])

  const onKeyDown = (event) => {
    const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
    const at = items.indexOf(document.activeElement)
    if (at < 0) return
    const nextIdx = nextToolbarIndex(event.key, at, items.length)
    if (nextIdx < 0) return
    event.preventDefault()
    const next = items[nextIdx]
    const nextId = next.dataset.testid || 'notes-tool-font'
    syncRovingTabIndex(event.currentTarget, nextId)
    setRovingTestId(nextId)
    next.focus()
  }

  const onFocusCapture = (event) => {
    const id = event.target?.dataset?.testid
    if (id) setRovingTestId(id)
  }

  return (
    <div
      ref={toolbarRef}
      className="notes-pane__toolbar"
      role="toolbar"
      aria-label="Formatting"
      data-testid="notes-toolbar"
      onKeyDown={onKeyDown}
      onFocusCapture={onFocusCapture}
    >
      <div className="notes-pane__toolbar-group">
        <button type="button" className="notes-pane__tool notes-pane__tool--font" data-font={font}
          aria-label={`Font: ${fontTitle}`} title={fontTitle}
          aria-pressed={fontMeta.pressed} data-testid="notes-tool-font"
          tabIndex={rovingTestId === 'notes-tool-font' ? 0 : -1}
          onMouseDown={(event) => event.preventDefault()} onClick={() => onFont?.(fontMeta.next)}>
          Aa
        </button>
      </div>
      {GROUPS.map((group, i) => (
        <div key={i} className="notes-pane__toolbar-group">
          {group.map(([key, label, Icon, , run]) => {
            const testId = `notes-tool-${key}`
            return (
              <button key={key} type="button" className="notes-pane__tool" aria-label={label} title={label}
                aria-pressed={active?.[key] ?? false} data-testid={testId}
                tabIndex={rovingTestId === testId ? 0 : -1}
                onMouseDown={(event) => event.preventDefault()} onClick={() => editor && run(editor)}>
                <Icon size={15} strokeWidth={1.65} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      ))}
      <DictationMicButton targetId={dictationId} />
    </div>
  )
}
