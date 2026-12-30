import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, House, Pin, PinOff, Plus, Search } from 'lucide-react'
import { DEFAULT_HOME_TITLE, displayInboxTitle } from '../lib/home-board.js'
import { holdOrder, PINNED_LIMIT, shortAgo, sidebarLists } from '../lib/sidebar-lists.js'
import { PaneResizeHandle } from './PaneResizeHandle.jsx'
import { SidebarBrandMark } from './RomanFoldMark.jsx'
import { useShell } from './ShellContext.js'
import {
  formatDateKey,
  formatReadableDate,
  getCurrentDate,
  getDaysInMonth,
  getFirstDayOfMonth,
  getMonthName,
  isToday,
  parseDateKey,
  todayDateKey,
} from '../utils/dateUtils.js'
import { getDatesWithData } from '../utils/storage.js'
import { refreshBoardsList, refreshBoardsListIfStale, useBoardsList } from '../services/boardsListStore.js'
import { useBoardActivity } from '../hooks/useBoardActivity.js'

const LOCAL_USER = 'local'
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const HOME_BOARD = { id: 'home', kind: 'home', canvasId: 'home', href: '/home', title: DEFAULT_HOME_TITLE }
const ALL_PINS_KEY = 'a6:sidebar-all-pins'
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')

export function resolveSidebarRenameAction({ action, boardId, editingTitle, newlyCreatedId }) {
  const isNew = Boolean(newlyCreatedId && newlyCreatedId === boardId)
  if (action === 'cancel') {
    return {
      renameTo: null,
      clearEditing: true,
      clearNewlyCreated: isNew,
      navigateToId: isNew ? boardId : null,
    }
  }
  const trimmed = String(editingTitle || '').trim()
  if (action === 'blur' && isNew && !trimmed) {
    return {
      renameTo: 'New board',
      clearEditing: true,
      clearNewlyCreated: true,
      navigateToId: null,
    }
  }
  return {
    renameTo: trimmed || (isNew ? 'New board' : null),
    clearEditing: true,
    clearNewlyCreated: isNew,
    navigateToId: isNew ? boardId : null,
  }
}

function sundayFirstCalendarGrid(year, month) {
  const daysInMonth = getDaysInMonth(year, month)
  const firstDay = getFirstDayOfMonth(year, month)
  const grid = []
  for (let i = 0; i < firstDay; i += 1) {
    grid.push({ day: null, dateKey: null, isToday: false })
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    grid.push({
      day,
      dateKey: formatDateKey(year, month, day),
      isToday: isToday(year, month, day),
    })
  }
  return grid
}

/** Date keys (YYYY-MM-DD) with saved daily data, from the board list and localStorage. */
function collectDatesWithData(boards, userId) {
  const dates = new Set()
  for (const board of boards || []) {
    if (board?.kind === 'daily' && board.id) dates.add(board.id)
  }
  try {
    for (const dateKey of getDatesWithData(userId)) dates.add(dateKey)
  } catch {
    // ignore storage read errors
  }
  return dates
}

function canvasIdFor(board) {
  if (board.kind === 'home' || board.id === 'home') return 'home'
  return board.canvasId || `project-${board.id}`
}

/** One calm activity indicator on a board row: solid yellow dot for attention, quiet pulse while working. */
function BoardActivityDot({ entry }) {
  if (!entry) return null
  if (entry.state === 'attention') {
    return (
      <span
        className="persistent-sidebar__activity-dot persistent-sidebar__activity-dot--attention"
        data-testid="sidebar-ready-badge"
        data-state="attention"
        data-reason={entry.reason}
        role="status"
        aria-label={entry.label}
        title={entry.label}
      />
    )
  }
  return (
    <span
      className="persistent-sidebar__activity-dot persistent-sidebar__activity-dot--working"
      data-testid="sidebar-working-dot"
      data-state="working"
      role="status"
      aria-label={entry.label}
      title={entry.label}
    />
  )
}

function calendarDayLabel(cell, entry) {
  if (!cell.dateKey) return undefined
  const base = `${cell.isToday ? 'Today, ' : ''}${formatReadableDate(cell.dateKey)}`
  if (entry?.state === 'attention') return `${base} (${entry.label})`
  if (entry?.state === 'working') return `${base} (${entry.label})`
  return base
}

/** How long the scroll bar stays visible after the list stops moving. */
const SCROLLBAR_IDLE_MS = 900

/** Scroll edges that still hide rows, for the soft fade at the top or bottom of the lists. */
function fadeEdges(el) {
  if (!el) return ''
  const top = el.scrollTop > 1
  const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1
  return [top && 'top', bottom && 'bottom'].filter(Boolean).join(' ')
}

export function PersistentSidebar({ isVisible = true, width = 220, onWidthChange }) {
  const navigate = useNavigate()
  const location = useLocation()
  const shell = useShell()
  const { year: currentYear, month: currentMonth } = getCurrentDate()
  const [selectedMonth, setSelectedMonth] = useState(currentMonth)
  const [selectedYear, setSelectedYear] = useState(currentYear)
  const { boards, updatedAt: boardsUpdatedAt } = useBoardsList()
  const [editingProjectId, setEditingProjectId] = useState(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [pendingBoard, setPendingBoard] = useState(null)
  const [showAllPins, setShowAllPins] = useState(() => {
    try { return localStorage.getItem(ALL_PINS_KEY) === 'true' } catch { return false }
  })
  const [fade, setFade] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const newlyCreatedRef = useRef(null)
  const renameSettledRef = useRef(false)
  const activity = useBoardActivity()
  const titleInputRef = useRef(null)
  const scrollRef = useRef(null)
  const scrollIdleRef = useRef(null)

  const isDeskActive = location.pathname === '/'
  const isHomeActive = location.pathname === '/home'
  const canvasDateMatch = location.pathname.match(/^\/canvas\/(.+)$/)
  const currentCanvasDate = canvasDateMatch ? canvasDateMatch[1] : null
  const projectMatch = location.pathname.match(/^\/project\/(.+)$/)
  const currentProjectId = projectMatch ? projectMatch[1] : null
  const activeId = isHomeActive ? 'home' : currentProjectId

  useEffect(() => {
    refreshBoardsListIfStale()
  }, [location.pathname])

  useEffect(() => {
    if (boardsUpdatedAt) setNow(boardsUpdatedAt)
  }, [boardsUpdatedAt])

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(tick)
  }, [])

  useEffect(() => {
    if (!currentCanvasDate) return
    try {
      const { year, month } = parseDateKey(currentCanvasDate)
      setSelectedMonth(month)
      setSelectedYear(year)
    } catch {
      // ignore invalid route dates
    }
  }, [currentCanvasDate])

  const listBoards = useMemo(() => {
    const rows = boards.filter((board) => board.kind === 'project' || board.kind === 'home')
      .map((board) => (board.kind === 'home'
        ? { ...HOME_BOARD, ...board, id: 'home', href: '/home', title: displayInboxTitle(board.title) }
        : board))
    // There is no Inbox until something is on it. It keeps a row while it is open, or while Em has work on it.
    const inboxInUse = isHomeActive || Boolean(activity.byBoard.home)
    if (inboxInUse && !rows.some((board) => board.kind === 'home')) rows.push({ ...HOME_BOARD, title: displayInboxTitle(HOME_BOARD.title) })
    // A board made a moment ago is named in place before the list catches up.
    if (pendingBoard && !rows.some((board) => board.id === pendingBoard.id)) rows.push({ ...pendingBoard, editedAt: Date.now() })
    return rows
  }, [boards, pendingBoard, isHomeActive, activity.byBoard.home])

  const fresh = useMemo(() => sidebarLists(listBoards, {
    activeId: editingProjectId && newlyCreatedRef.current?.id === editingProjectId ? editingProjectId : activeId,
    ready: activity.attentionMap,
    surfaceId: canvasIdFor,
    showAllPins,
  }), [listBoards, activeId, editingProjectId, activity.attentionMap, showAllPins])

  // While the pointer or focus is in the sidebar, rows keep the order they had
  // when it arrived; a board edited meanwhile moves up once the person leaves.
  const navRef = useRef(null)
  const shownRef = useRef(null)
  const [held, setHeld] = useState(null)
  const lists = useMemo(() => (held
    ? { ...fresh, pinned: holdOrder(fresh.pinned, held.pinned), recent: holdOrder(fresh.recent, held.recent) }
    : fresh), [fresh, held])
  shownRef.current = lists
  const hold = useCallback(() => {
    setHeld((current) => current || {
      pinned: shownRef.current.pinned.map((board) => board.id),
      recent: shownRef.current.recent.map((board) => board.id),
    })
  }, [])
  const pointerInside = useRef(false)
  const release = useCallback(() => {
    if (pointerInside.current) return
    const focused = document.activeElement
    if (navRef.current?.contains(focused) && focused.matches?.(':focus-visible')) return
    setHeld(null)
  }, [])
  useEffect(() => {
    if (!held) return undefined
    // A finger lifting off fires pointerleave, so touch lets go on the next tap elsewhere.
    const onPointerDown = (event) => {
      if (navRef.current?.contains(event.target)) return
      pointerInside.current = false
      setHeld(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [held])

  const todayKey = todayDateKey()
  const calendarGrid = useMemo(
    () => sundayFirstCalendarGrid(selectedYear, selectedMonth),
    [selectedYear, selectedMonth],
  )
  const datesWithData = useMemo(
    () => collectDatesWithData(boards, LOCAL_USER),
    // `boardsUpdatedAt`, `now`, and `location.pathname` refresh localStorage flags after sync/navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boards, boardsUpdatedAt, now, location.pathname],
  )

  const updateFade = useCallback(() => {
    setFade((prev) => {
      const next = fadeEdges(scrollRef.current)
      return prev === next ? prev : next
    })
  }, [])
  // The scroll bar stays hidden until the list moves, then fades out shortly after it stops.
  const handleScroll = useCallback(() => {
    updateFade()
    const el = scrollRef.current
    if (!el) return
    el.dataset.scrolling = 'true'
    clearTimeout(scrollIdleRef.current)
    scrollIdleRef.current = setTimeout(() => { delete el.dataset.scrolling }, SCROLLBAR_IDLE_MS)
  }, [updateFade])
  useEffect(() => () => clearTimeout(scrollIdleRef.current), [])
  useLayoutEffect(updateFade, [updateFade, isVisible, lists, selectedMonth, selectedYear, showAllPins, width])
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(updateFade)
    observer.observe(el)
    return () => observer.disconnect()
  }, [updateFade])

  // The open board's row is always in view, even after a jump from ⌘K or the Desk.
  useEffect(() => {
    const row = scrollRef.current?.querySelector('[data-board-row][aria-current="page"]')
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [location.pathname, lists.transient])

  useEffect(() => {
    if (!editingProjectId || !titleInputRef.current) return
    titleInputRef.current.focus()
    titleInputRef.current.select()
    titleInputRef.current.scrollIntoView?.({ block: 'nearest' })
  }, [editingProjectId])

  async function createBoard() {
    const res = await fetch('/api/canvas/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.id) return
    renameSettledRef.current = false
    newlyCreatedRef.current = { id: data.id }
    setPendingBoard(data)
    setEditingProjectId(data.id)
    setEditingTitle('')
    await refreshBoardsList()
  }

  async function saveRename(board, event) {
    event?.stopPropagation?.()
    if (renameSettledRef.current) return
    renameSettledRef.current = true
    const plan = resolveSidebarRenameAction({
      action: event?.type === 'blur' ? 'blur' : 'submit',
      boardId: board.id,
      editingTitle,
      newlyCreatedId: newlyCreatedRef.current?.id ?? null,
    })
    setEditingProjectId(null)
    setEditingTitle('')
    if (plan.clearNewlyCreated) newlyCreatedRef.current = null
    try {
      if (plan.renameTo) {
        await fetch('/api/canvas/rename', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ canvasId: canvasIdFor(board), title: plan.renameTo }),
        })
        const refreshed = refreshBoardsList()
        window.dispatchEvent(new Event('projects-refresh'))
        await refreshed
      }
      if (plan.navigateToId) navigate(`/project/${plan.navigateToId}`)
    } finally {
      if (plan.clearNewlyCreated) setPendingBoard((cur) => (cur?.id === board.id ? null : cur))
    }
  }

  function cancelRename(board, event) {
    event?.preventDefault?.()
    event?.stopPropagation?.()
    if (renameSettledRef.current) return
    renameSettledRef.current = true
    const plan = resolveSidebarRenameAction({
      action: 'cancel',
      boardId: board.id,
      editingTitle,
      newlyCreatedId: newlyCreatedRef.current?.id ?? null,
    })
    setEditingProjectId(null)
    setEditingTitle('')
    if (plan.clearNewlyCreated) {
      newlyCreatedRef.current = null
      setPendingBoard((cur) => (cur?.id === board.id ? null : cur))
    }
    if (plan.navigateToId) navigate(`/project/${plan.navigateToId}`)
  }

  function startRename(board, event) {
    event?.stopPropagation?.()
    event?.preventDefault?.()
    renameSettledRef.current = false
    if (newlyCreatedRef.current && newlyCreatedRef.current.id !== board.id) {
      newlyCreatedRef.current = null
      setPendingBoard(null)
    }
    setEditingProjectId(board.id)
    setEditingTitle(board.title === 'Untitled' || board.title === 'New board' ? '' : board.title)
  }

  async function patchBoard(board, patch) {
    await fetch('/api/canvas/patch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId: canvasIdFor(board), ...patch }),
    })
    const refreshed = refreshBoardsList()
    window.dispatchEvent(new Event('projects-refresh'))
    await refreshed
    if (patch.archived && activeId === board.id) navigate('/')
  }

  function toggleAllPins() {
    setShowAllPins((open) => {
      try { localStorage.setItem(ALL_PINS_KEY, String(!open)) } catch { /* still toggles for this visit */ }
      return !open
    })
  }

  // Arrow keys walk the rows; Tab still reaches each row's pin and archive.
  function onNavKeyDown(event) {
    if (event.target.closest?.('input, textarea')) return
    const row = event.target.closest?.('[data-nav-row]')
    if (!row) return
    if (event.key === 'F2' && row.dataset.boardRow !== undefined) {
      const board = listBoards.find((b) => b.id === row.dataset.boardId)
      if (board) startRename(board, event)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const rows = [...event.currentTarget.querySelectorAll('[data-nav-row]')]
    const at = rows.indexOf(row)
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
        : Math.min(rows.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))
    event.preventDefault()
    rows[next]?.focus()
    rows[next]?.scrollIntoView?.({ block: 'nearest' })
  }

  function renderTitleInput(board) {
    return (
      <div className="persistent-sidebar__row is-selected is-editing">
        <input
          ref={titleInputRef}
          className="persistent-sidebar__title-input"
          data-testid="sidebar-board-title-input"
          value={editingTitle}
          placeholder={board.kind === 'home' ? 'Inbox' : 'Board name'}
          aria-label="Board title"
          onChange={(e) => setEditingTitle(e.target.value)}
          onBlur={(e) => saveRename(board, e)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              saveRename(board, e)
            } else if (e.key === 'Escape') {
              cancelRename(board, e)
            }
          }}
        />
      </div>
    )
  }

  function activityDot(surfaceId) {
    return <BoardActivityDot entry={activity.byBoard[surfaceId] || null} />
  }

  function renderBoardRow(board, { transient = false } = {}) {
    const selected = board.id === activeId
    if (editingProjectId === board.id) return <div key={board.id}>{renderTitleInput(board)}</div>
    const isHome = board.kind === 'home'
    // The Inbox pins and archives like any board once it is saved; an open, empty one has nothing to archive.
    const hasActions = !isHome || board.rev != null
    const time = board.archived ? 'Archived' : shortAgo(board.editedAt, now)
    return (
      <div
        key={board.id}
        className={`persistent-sidebar__row${selected ? ' is-selected' : ''}${transient ? ' is-transient' : ''}`}
        data-testid={transient ? 'sidebar-transient-row' : undefined}
      >
        <button
          type="button"
          className="persistent-sidebar__row-button"
          data-testid={isHome ? 'sidebar-home' : `sidebar-board-${board.id}`}
          data-nav-row=""
          data-board-row=""
          data-board-id={board.id}
          aria-current={selected ? 'page' : undefined}
          title={board.title}
          onClick={() => navigate(board.href)}
          onDoubleClick={(e) => startRename(board, e)}
        >
          <span className="persistent-sidebar__board-title">{board.title}</span>
          {activityDot(canvasIdFor(board))}
          {time && <span className="persistent-sidebar__time" data-testid="sidebar-board-time">{time}</span>}
        </button>
        {hasActions && (
          <div className="persistent-sidebar__row-actions">
            {!board.archived && (
              <button
                type="button"
                className={`persistent-sidebar__row-action${board.starred ? ' is-on' : ''}`}
                data-testid={`sidebar-board-pin-${board.id}`}
                aria-label={board.starred ? `Unpin ${board.title}` : `Pin ${board.title}`}
                title={board.starred ? 'Unpin' : 'Pin'}
                onClick={(e) => {
                  e.stopPropagation()
                  patchBoard(board, { starred: !board.starred })
                }}
              >
                {board.starred
                  ? <PinOff size={14} strokeWidth={1.65} aria-hidden="true" />
                  : <Pin size={14} strokeWidth={1.65} aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              className="persistent-sidebar__row-action"
              data-testid={`sidebar-board-archive-${board.id}`}
              aria-label={board.archived ? `Unarchive ${board.title}` : `Archive ${board.title}`}
              title={board.archived ? 'Unarchive' : 'Archive'}
              onClick={(e) => {
                e.stopPropagation()
                patchBoard(board, { archived: !board.archived })
              }}
            >
              {board.archived
                ? <ArchiveRestore size={14} strokeWidth={1.65} aria-hidden="true" />
                : <Archive size={14} strokeWidth={1.65} aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>
    )
  }

  if (!isVisible) return null

  const { pinned, morePins, recent, transient, total, archivedCount } = lists
  const canHidePins = showAllPins && pinned.length > PINNED_LIMIT

  return (
    <nav
      id="navigation-sidebar"
      aria-label="Boards"
      className="persistent-sidebar is-visible"
      data-testid="persistent-sidebar"
      data-order-held={held ? 'true' : undefined}
      ref={navRef}
      onKeyDown={onNavKeyDown}
      onPointerEnter={() => { pointerInside.current = true; hold() }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'touch') return
        pointerInside.current = false
        release()
      }}
      onFocus={hold}
      onBlur={(event) => { if (!navRef.current?.contains(event.relatedTarget)) release() }}
    >
      {onWidthChange && <PaneResizeHandle label="Resize navigation" controls="navigation-sidebar"
        value={width} onChange={onWidthChange} min={200} max={400} defaultWidth={220}
        direction={1} maxFraction={0.4} testId="sidebar-resize-handle" />}

      <div className="persistent-sidebar__top" data-testid="sidebar-top">
        <button type="button" className="persistent-sidebar__action" data-testid="sidebar-new-board" data-nav-row="" onClick={createBoard}>
          <Plus size={15} strokeWidth={1.65} aria-hidden="true" />
          <span>New board</span>
        </button>
        <button type="button" className="persistent-sidebar__action" data-testid="sidebar-search" data-nav-row=""
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'} onClick={() => shell?.openSwitcher?.()}>
          <Search size={15} strokeWidth={1.65} aria-hidden="true" />
          <span>Search</span>
          <kbd className="persistent-sidebar__key" aria-hidden="true">{IS_MAC ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <button type="button" className={`persistent-sidebar__action${isDeskActive ? ' is-selected' : ''}`}
          data-testid="sidebar-desk" data-nav-row="" aria-current={isDeskActive ? 'page' : undefined} onClick={() => navigate('/')}>
          <House size={15} strokeWidth={1.65} aria-hidden="true" />
          <span>Home</span>
        </button>
      </div>

      <div className="persistent-sidebar__scroll" ref={scrollRef} data-fade={fade || undefined} onScroll={handleScroll} data-testid="sidebar-scroll">
        <section className="persistent-sidebar__calendar-section" aria-label="Calendar">
          <div className="persistent-sidebar__section-header">
            <h3 className="persistent-sidebar__label">
              {getMonthName(selectedMonth)} {selectedYear}
            </h3>
            <div className="persistent-sidebar__month-nav-group">
              <button
                type="button"
                className="persistent-sidebar__month-nav"
                aria-label="Previous month"
                onClick={() => {
                  setSelectedMonth(selectedMonth === 0 ? 11 : selectedMonth - 1)
                  setSelectedYear(selectedMonth === 0 ? selectedYear - 1 : selectedYear)
                }}
              >
                <ChevronLeft size={15} strokeWidth={1.6} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="persistent-sidebar__month-nav"
                aria-label="Next month"
                onClick={() => {
                  setSelectedMonth(selectedMonth === 11 ? 0 : selectedMonth + 1)
                  setSelectedYear(selectedMonth === 11 ? selectedYear + 1 : selectedYear)
                }}
              >
                <ChevronRight size={15} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="persistent-sidebar__calendar-weekdays" aria-hidden="true">
            {WEEKDAYS.map((day, idx) => (
              <div key={`${day}-${idx}`} className="persistent-sidebar__weekday">{day}</div>
            ))}
          </div>
          <div className="persistent-sidebar__calendar-grid" data-testid="sidebar-calendar">
            {calendarGrid.map((cell, idx) => {
              const hasNote = cell.dateKey ? datesWithData.has(cell.dateKey) : false
              const isSelected = currentCanvasDate !== null && cell.dateKey === currentCanvasDate
              const dayActivity = cell.dateKey ? activity.byBoard[`daily-${cell.dateKey}`] : null
              const hasReady = dayActivity?.state === 'attention'
              const isWorking = dayActivity?.state === 'working'
              return (
                <button
                  key={cell.dateKey || `empty-${idx}`}
                  type="button"
                  className={`persistent-sidebar__calendar-day ${!cell.day ? 'empty' : ''} ${cell.isToday ? 'today' : ''} ${hasNote ? 'has-note' : ''} ${isSelected ? 'is-selected' : ''} ${hasReady ? 'has-ready' : ''} ${isWorking ? 'is-working' : ''}`}
                  data-testid={cell.isToday ? 'sidebar-today' : undefined}
                  disabled={!cell.day}
                  aria-current={isSelected ? 'page' : cell.isToday ? 'date' : undefined}
                  aria-label={calendarDayLabel(cell, dayActivity)}
                  title={cell.isToday ? 'Today' : dayActivity?.label}
                  onClick={() => { if (cell.dateKey) navigate(`/canvas/${cell.dateKey}`) }}
                >
                  {cell.day && <span className="persistent-sidebar__day-number">{cell.day}</span>}
                </button>
              )
            })}
          </div>
        </section>

        {pinned.length > 0 && (
          <section className="persistent-sidebar__section" aria-labelledby="sidebar-pinned-label">
            <div className="persistent-sidebar__section-header">
              <h3 className="persistent-sidebar__label" id="sidebar-pinned-label">Pinned</h3>
            </div>
            <div className="persistent-sidebar__list" data-testid="sidebar-pins">
              {pinned.map((board) => renderBoardRow(board))}
            </div>
            {(morePins > 0 || canHidePins) && (
              <button type="button" className="persistent-sidebar__quiet" data-testid="sidebar-more-pins" data-nav-row=""
                aria-expanded={showAllPins} onClick={toggleAllPins}>
                {morePins > 0 ? `${morePins} more` : 'Show fewer'}
              </button>
            )}
          </section>
        )}

        <section className="persistent-sidebar__section" aria-labelledby="sidebar-recent-label">
          <div className="persistent-sidebar__section-header">
            <h3 className="persistent-sidebar__label" id="sidebar-recent-label">Recent</h3>
          </div>
          <div className="persistent-sidebar__list" data-testid="sidebar-boards">
            {transient && renderBoardRow(transient, { transient: true })}
            {recent.map((board) => renderBoardRow(board))}
            {!transient && recent.length === 0 && (
              <div className="persistent-sidebar__empty">No boards yet.</div>
            )}
          </div>
          <div className="persistent-sidebar__foot">
            <button type="button" className="persistent-sidebar__quiet" data-testid="sidebar-see-all" data-nav-row=""
              aria-label={`See all ${total} boards on Home`} onClick={() => navigate('/#all-boards')}>
              See all
            </button>
            {archivedCount > 0 && (
              <button type="button" className="persistent-sidebar__quiet persistent-sidebar__quiet--end" data-testid="sidebar-archived-link"
                aria-label={`${archivedCount} archived boards on Home`} onClick={() => navigate('/#archived')}>
                Archived {archivedCount}
              </button>
            )}
          </div>
        </section>
      </div>
      <div className="persistent-sidebar__brand" data-testid="sidebar-brand">
        <SidebarBrandMark />
      </div>
    </nav>
  )
}
