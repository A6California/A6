import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CalendarDays, Inbox, Pin, Search } from 'lucide-react'
import { displayInboxTitle } from '../lib/home-board.js'
import { matchedLineForWords, shortAgo, switcherResults } from '../lib/sidebar-lists.js'
import { matchesQuery, splitSearchWords } from '../pages/homeDeskText.js'
import { todayDateKey } from '../utils/dateUtils.js'
import './board-switcher.css'

// Kept between opens so ⌘K shows boards at once; refreshed in the background each time.
let cachedBoards = null

function titleOf(board) {
  return board.kind === 'home' ? displayInboxTitle(board.title) : board.title
}

function buildSwitcherRows(results, query) {
  const words = query.trim() ? splitSearchWords(query) : []
  const now = Date.now()
  return results.map((board, i) => ({
    board,
    line: words.length ? matchedLineForWords(board, words) : '',
    time: shortAgo(board.updatedAt, now),
    label: board.group && board.group !== results[i - 1]?.group ? board.group : null,
  }))
}

export function BoardSwitcher({ onClose }) {
  const navigate = useNavigate()
  const [boards, setBoards] = useState(cachedBoards || [])
  const [loaded, setLoaded] = useState(Boolean(cachedBoards))
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const dialogRef = useRef(null)
  const returnFocus = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const listId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    }
    inputRef.current?.focus()
    let cancelled = false
    fetch('/api/boards/index')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !Array.isArray(data?.boards)) return
        cachedBoards = data.boards
        setBoards(data.boards)
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoaded(true) })
    const focusBack = returnFocus.current
    return () => {
      cancelled = true
      if (dialog?.open) dialog.close?.()
      if (focusBack?.isConnected) focusBack.focus?.({ preventScroll: true })
    }
  }, [])

  const results = useMemo(() => {
    const today = { surfaceId: `daily-${todayDateKey()}`, kind: 'today', title: 'Today', href: `/canvas/${todayDateKey()}` }
    const found = switcherResults(boards, query)
    return matchesQuery(today, query) && query.trim() ? [today, ...found] : found
  }, [boards, query])
  const searching = Boolean(query.trim())
  const rows = useMemo(() => buildSwitcherRows(results, query), [results, query])

  useEffect(() => { setIndex(0) }, [query])
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [index])

  function open(board) {
    if (!board) return
    onClose()
    navigate(board.href)
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n')) {
      event.preventDefault()
      setIndex((i) => Math.min(results.length - 1, i + 1))
    } else if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p')) {
      event.preventDefault()
      setIndex((i) => Math.max(0, i - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(results[index])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else if (event.key === 'Tab') {
      event.preventDefault()
    }
  }

  const activeId = results[index] ? `${listId}-${index}` : undefined

  return (
    <dialog
      ref={dialogRef}
      className="board-switcher__scrim"
      data-testid="board-switcher-scrim"
      aria-label="Find a board"
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onMouseDown={(event) => {
        if (event.target === dialogRef.current) onClose()
      }}
      onKeyDown={onKeyDown}
    >
      <div className="board-switcher" data-testid="board-switcher">
        <label className="board-switcher__field">
          <Search size={15} strokeWidth={1.65} aria-hidden="true" />
          <input
            ref={inputRef}
            className="board-switcher__input"
            data-testid="board-switcher-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            placeholder="Find a board"
            aria-label="Find a board"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd className="board-switcher__key" aria-hidden="true">esc</kbd>
        </label>
        <div className="board-switcher__list" id={listId} role="listbox" aria-label="Boards" ref={listRef} data-testid="board-switcher-list">
          {rows.map(({ board, line, time, label }, i) => {
            return (
              <div key={board.surfaceId} role="presentation">
                {label && <div className="board-switcher__label" role="presentation">{label}</div>}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === index}
                  data-index={i}
                  data-testid="board-switcher-option"
                  className={`board-switcher__option${i === index ? ' is-active' : ''}`}
                  onMouseMove={() => { if (i !== index) setIndex(i) }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => open(board)}
                >
                  <span className={`board-switcher__icon${board.kind === 'home' ? ' board-switcher__icon--home' : board.kind === 'today' ? ' board-switcher__icon--today' : board.starred ? ' board-switcher__icon--pin' : ''}`} aria-hidden="true">
                    {board.kind === 'home' ? <Inbox size={15} strokeWidth={1.7} />
                      : board.kind === 'today' ? <CalendarDays size={15} strokeWidth={1.7} />
                        : board.starred ? <Pin size={14} strokeWidth={1.7} /> : null}
                  </span>
                  <span className="board-switcher__text">
                    <span className="board-switcher__title">{titleOf(board)}</span>
                    {line && <span className="board-switcher__line">{line}</span>}
                  </span>
                  {time && <span className="board-switcher__time">{time}</span>}
                </div>
              </div>
            )
          })}
          {loaded && searching && results.length === 0 && (
            <div className="board-switcher__empty" data-testid="board-switcher-empty">No boards match “{query.trim()}”</div>
          )}
        </div>
        <div className="board-switcher__foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span className="board-switcher__foot-note">Searches names and the words on every board</span>
        </div>
      </div>
    </dialog>
  )
}
