import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight, BookOpen, ChevronRight, FileText, Maximize2, Minimize2,
  MoreHorizontal, PanelTop, Plus, Search, StickyNote, Type, X,
} from 'lucide-react'
import { PaneResizeHandle } from './PaneResizeHandle.jsx'
import { NotesEditor } from './NotesEditor.jsx'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import {
  JOURNAL_TITLE, isHiddenShape, isJournal, shapeHtml, shapePlain, shapeTitle, writtenFont, writtenKind,
} from '../canvas-engine/utils/writtenShapes.js'
import { ensureJournal, findJournalFast, notesPane, useNotesPane } from '../services/notesPane.js'
import './notes-pane.css'

const WIDTH_KEY = 'a6:notes-pane-width'
const PANE_MIN = 260
const PANE_MAX = 900
const PANE_DEFAULT = 420

const KIND_LABEL = { doc: 'Doc', card: 'Card', sticky: 'Sticky', text: 'Text' }
const KIND_ICON = { doc: FileText, card: PanelTop, sticky: StickyNote, text: Type }
const FILTERS = [['all', 'All'], ['doc', 'Docs'], ['card', 'Cards'], ['sticky', 'Stickies']]

function readWidth() {
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY))
    if (stored >= PANE_MIN && stored <= PANE_MAX) return stored
  } catch { /* ignore */ }
  return PANE_DEFAULT
}

/** The written shapes on the current page, in reading order. */
function boardRows(shapes, pageId) {
  return Object.values(shapes)
    .filter((s) => writtenKind(s) && !isJournal(s) && (!s.pageId || s.pageId === pageId))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((s) => {
      const title = shapeTitle(s)
      const text = shapePlain(s)
      const lines = text.split('\n').filter((line) => line.trim())
      const snippet = (lines[0]?.includes(title) ? lines.slice(1) : lines).join(' ')
      return { id: s.id, kind: writtenKind(s), title, text, snippet }
    })
}

function NotesList() {
  const shapes = useCanvasStore((s) => s.shapes)
  const pageId = useCanvasStore((s) => s.currentPageId)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const rows = useMemo(() => boardRows(shapes, pageId), [shapes, pageId])
  const q = query.trim().toLowerCase()
  const shown = rows.filter((row) => (filter === 'all' || row.kind === filter)
    && (!q || row.title.toLowerCase().includes(q) || row.text.toLowerCase().includes(q)))
  const journal = findJournalFast(shapes)
  const showJournal = filter === 'all' && (!q || JOURNAL_TITLE.toLowerCase().includes(q)
    || shapePlain(journal).toLowerCase().includes(q))

  return (
    <>
      <div className="notes-pane__find">
        <label className="notes-pane__search">
          <Search size={14} strokeWidth={1.8} aria-hidden="true" />
          <input type="search" value={query} placeholder="Search this board" aria-label="Search notes"
            data-testid="notes-search" onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="notes-pane__chips" role="group" aria-label="Show">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" className="notes-pane__chip" aria-pressed={filter === value}
              data-testid={`notes-filter-${value}`} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
      </div>
      <ul className="notes-pane__list" data-testid="notes-list">
        {showJournal && (
          <li className="notes-pane__row notes-pane__row--journal">
            <button type="button" className="notes-pane__row-open" data-testid="notes-row-journal" onClick={() => notesPane.open('journal')}>
              <span className="notes-pane__row-icon notes-pane__row-icon--journal" aria-hidden="true">
                <BookOpen size={17} strokeWidth={1.75} />
              </span>
              <span className="notes-pane__row-kind">{journal && !isHiddenShape(journal) ? 'Pinned' : 'Journal'}</span>
              <span className="notes-pane__row-title">{JOURNAL_TITLE}</span>
              <span className="notes-pane__row-text">{shapePlain(journal) || 'Notes for this board, off the canvas.'}</span>
            </button>
          </li>
        )}
        {showJournal && shown.length > 0 && (
          <li className="notes-pane__section-label" aria-hidden="true">On this board</li>
        )}
        {shown.map((row) => {
          const KindIcon = KIND_ICON[row.kind] || FileText
          return (
            <li key={row.id} className="notes-pane__row">
              <button type="button" className="notes-pane__row-open" data-testid="notes-row" data-shape-id={row.id}
                onClick={() => notesPane.open(row.id)}>
                <span className={`notes-pane__row-icon notes-pane__row-icon--${row.kind}`} aria-hidden="true">
                  <KindIcon size={17} strokeWidth={1.75} />
                </span>
                <span className="notes-pane__row-kind">{KIND_LABEL[row.kind]}</span>
                <span className="notes-pane__row-title">{row.title}</span>
                {row.snippet && <span className="notes-pane__row-text">{row.snippet}</span>}
              </button>
              <button type="button" className="notes-pane__row-show" data-testid="notes-row-show"
                onClick={() => notesPane.showOnBoard(row.id)}>Show on board</button>
            </li>
          )
        })}
        {!shown.length && (
          <li className="notes-pane__empty">{q || filter !== 'all' ? 'Nothing matches.' : 'No docs, cards or stickies on this board yet.'}</li>
        )}
      </ul>
      <footer className="notes-pane__footer">
        <button type="button" className="notes-pane__new" data-testid="notes-new-doc" onClick={notesPane.newDoc}>
          <Plus size={14} strokeWidth={1.8} aria-hidden="true" /> New doc
        </button>
        <kbd className="notes-pane__kbd" aria-hidden="true">⇧⌘N</kbd>
      </footer>
    </>
  )
}

export function computeNotesMenuShift(menuRect, paneRect, pad = 8) {
  if (!menuRect || !paneRect) return 0
  if (menuRect.left < paneRect.left + pad) return Math.round(paneRect.left + pad - menuRect.left)
  if (menuRect.right > paneRect.right - pad) return Math.round(paneRect.right - pad - menuRect.right)
  return 0
}

function useMoreMenuDismiss(open, wrapRef, triggerRef, setOpen) {
  useEffect(() => {
    if (!open) return undefined
    const onDown = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, wrapRef, triggerRef, setOpen])
}

function MoreMenu({ shape }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const hidden = isHiddenShape(shape)
  const items = isJournal(shape)
    ? [hidden ? ['Pin to board', () => notesPane.setPinned(shape.id, true)] : ['Unpin', () => notesPane.setPinned(shape.id, false)]]
    : []
  if (!hidden) items.push(['Show on board', () => notesPane.showOnBoard(shape.id)])

  useEffect(() => setOpen(false), [shape?.id])
  useMoreMenuDismiss(open, wrapRef, triggerRef, setOpen)
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!open || !menu) return
    menu.style.transform = ''
    const pane = menu.closest?.('.notes-pane')
    if (!pane) return
    const shift = computeNotesMenuShift(menu.getBoundingClientRect(), pane.getBoundingClientRect())
    if (shift) menu.style.transform = `translateX(${shift}px)`
  }, [open])

  return (
    <div ref={wrapRef} className="notes-pane__more" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
      <button ref={triggerRef} type="button" className="notes-pane__icon" aria-label="More" aria-expanded={open} title="More"
        data-testid="notes-more" onClick={() => setOpen((value) => !value)}>
        <MoreHorizontal size={15} strokeWidth={1.65} aria-hidden="true" />
      </button>
      {open && (
        <div ref={menuRef} className="notes-pane__menu" role="menu">
          {items.map(([label, run]) => (
            <button key={label} type="button" role="menuitem" className="notes-pane__menu-item"
              onClick={() => { setOpen(false); run() }}>{label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

function NotesPaneHeader({ side, focus, target, shape }) {
  return (
    <header className="notes-pane__header">
      <nav className="notes-pane__crumbs" aria-label="Notes location" data-drag-hole="notes-crumbs">
        <button type="button" className="notes-pane__crumb" data-testid="notes-home" onClick={notesPane.showList}>Notes</button>
        {target !== 'list' && (
          <>
            <ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />
            <span className="notes-pane__crumb-current" data-testid="notes-title">{shape ? shapeTitle(shape) : JOURNAL_TITLE}</span>
          </>
        )}
      </nav>
      <div className="notes-pane__header-actions" data-drag-hole="notes-actions">
        {shape && <MoreMenu shape={shape} />}
        <button type="button" className="notes-pane__icon" data-testid="notes-side" onClick={notesPane.flipSide}
          aria-label={`Move notes to the ${side === 'left' ? 'right' : 'left'}`} title="Switch side (⌥⌘J)">
          <ArrowLeftRight size={15} strokeWidth={1.65} aria-hidden="true" />
        </button>
        <button type="button" className="notes-pane__icon" data-testid="notes-focus" onClick={notesPane.toggleFocus}
          aria-pressed={focus} aria-label={focus ? 'Leave focus' : 'Focus'} title={focus ? 'Leave focus (Esc)' : 'Focus (⇧⌘J)'}>
          {focus ? <Minimize2 size={15} strokeWidth={1.65} aria-hidden="true" /> : <Maximize2 size={15} strokeWidth={1.65} aria-hidden="true" />}
        </button>
        <button type="button" className="notes-pane__icon" data-testid="notes-close" onClick={notesPane.close}
          aria-label="Hide notes" title="Hide notes (⌘J)">
          <X size={15} strokeWidth={1.65} aria-hidden="true" />
        </button>
      </div>
    </header>
  )
}

function NotesPaneBody({ target, shape }) {
  if (target === 'list') return <NotesList />
  if (!shape) return <p className="notes-pane__empty">Opening…</p>
  return (
    <NotesEditor
      key={shape.id}
      id={shape.id}
      html={shapeHtml(shape)}
      font={writtenFont(shape)}
      placeholder={isJournal(shape) ? 'Notes for this board. Em reads them and can write here too.' : undefined}
    />
  )
}

export function NotesPane() {
  const side = useNotesPane((s) => s.side)
  const focus = useNotesPane((s) => s.focus)
  const target = useNotesPane((s) => s.target)
  const board = useNotesPane((s) => s.board)
  const [width, setWidth] = useState(readWidth)

  const shape = useCanvasStore((s) => {
    if (target === 'list') return null
    if (target === 'journal') return findJournalFast(s.shapes)
    return s.shapes[target] || null
  })

  useEffect(() => {
    if (target === 'journal' && !shape && board) ensureJournal(board)
  }, [target, shape, board])

  // The open shape was deleted, or belongs to another board.
  useEffect(() => {
    if (board && target !== 'list' && target !== 'journal' && !shape) notesPane.showList()
  }, [board, target, shape])

  useEffect(() => {
    document.documentElement.style.setProperty('--notes-pane-width', `${width}px`)
    try { localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* ignore */ }
  }, [width])

  return (
    <aside id="notes-pane" className={`notes-pane is-open notes-pane--${side}${focus ? ' is-focus' : ''}`}
      data-testid="notes-pane" data-board={board || ''} data-side={side} aria-label="Notes">
      {!focus && (
        <PaneResizeHandle label="Resize notes" controls="notes-pane"
          value={width} onChange={setWidth} min={PANE_MIN} max={PANE_MAX} defaultWidth={PANE_DEFAULT}
          direction={side === 'left' ? 1 : -1} maxFraction={0.5} testId="notes-resize-handle" />
      )}
      <NotesPaneHeader side={side} focus={focus} target={target} shape={shape} />
      <div className="notes-pane__body">
        <NotesPaneBody target={target} shape={shape} />
      </div>
    </aside>
  )
}
