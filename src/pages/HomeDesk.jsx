import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { CalendarPlus, Inbox, KeyRound, Pin, Plus, Search, Shapes, X } from 'lucide-react'
import { BoardPicture } from '../components/BoardPicture.jsx'
import { EmMark } from '../components/icons/EmMark.jsx'
import { useShell } from '../components/ShellContext.js'
import { useReadyResults } from '../hooks/useReadyBoards.js'
import { displayInboxTitle } from '../lib/home-board.js'
import { todayDateKey } from '../utils/dateUtils.js'
import { useToast } from '../contexts/ToastContext.jsx'
import {
  arrangeBoards,
  dayParts,
  deskState,
  editedLabel,
  emRunParts,
  greeting,
  hasKey,
  longDate,
  matchesQuery,
  nextTip,
  resultsLabel,
  sentenceParts,
  startedLine,
  summarySentence,
  whichDay,
} from './homeDeskText.js'
import './home-desk.css'

const TIPS_KEY = 'a6:home-tips-seen'
const SETTLED_KEY = 'a6:desk-settled'

function readSeenTips() {
  try { return JSON.parse(localStorage.getItem(TIPS_KEY) || '[]') } catch { return [] }
}

function readSettled() {
  try { return localStorage.getItem(SETTLED_KEY) === '1' } catch { return false }
}

function boardTitle(board) {
  return board.kind === 'home' ? displayInboxTitle(board.title) : board.title
}

function useHomeData() {
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/home?today=${todayDateKey()}`)
      if (!res.ok) throw new Error(String(res.status))
      setData(await res.json())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    load()
    const onRefresh = () => { load() }
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    window.addEventListener('projects-refresh', onRefresh)
    window.addEventListener('a6:profile-changed', onRefresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('projects-refresh', onRefresh)
      window.removeEventListener('a6:profile-changed', onRefresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])
  return { data, failed, reload: load }
}

function BoardCard({ board, ready, size = 'small', onOpen }) {
  const title = boardTitle(board)
  const results = resultsLabel(ready)
  const edited = editedLabel(board.updatedAt)
  return (
    <button
      type="button"
      className={`desk-card desk-card--${size}`}
      data-testid={`desk-board-${board.surfaceId}`}
      onClick={() => onOpen(board.href)}
      aria-label={[title, edited, results].filter(Boolean).join(', ')}
    >
      <span className="desk-card__frame">
        <BoardPicture shapes={board.shapes} />
        {!board.shapes?.length && !board.shapeCount && (
          <span className="desk-card__empty">{board.kind === 'home' ? <Inbox size={18} strokeWidth={1.5} aria-hidden="true" /> : 'Empty board'}</span>
        )}
        {!board.shapes && board.shapeCount > 0 && (
          <span className="desk-card__lines" data-testid="desk-card-lines">
            {board.lines?.length
              ? board.lines.map((line) => <span key={line}>{line}</span>)
              : <span>{board.shapeCount === 1 ? '1 shape' : `${board.shapeCount} shapes`}</span>}
          </span>
        )}
        {results && <span className="desk-card__badge">{results}</span>}
      </span>
      <span className="desk-card__text">
        <span className="desk-card__title">
          {board.starred && <Pin size={12} strokeWidth={2} aria-hidden="true" className="desk-card__pin" />}
          {title}
        </span>
        <span className="desk-card__meta">{edited || 'Not edited yet'}</span>
        {size === 'large' && board.lines?.[0] && <span className="desk-card__line">{board.lines[0]}</span>}
      </span>
    </button>
  )
}

function DayTile({ day, ready, onOpen }) {
  const { weekday, date } = dayParts(day.day)
  const line = day.note?.workedOn?.[0] || (day.lines?.[0] ?? '')
  const results = resultsLabel(ready)
  return (
    <button
      type="button"
      className={`desk-day ${day.today ? 'desk-day--today' : ''} ${day.hasBoard ? '' : 'desk-day--blank'}`}
      data-testid={`desk-day-${day.day}`}
      onClick={() => onOpen(day.href)}
      aria-label={`${weekday} ${date}${day.today ? ', today' : ''}${line ? `: ${line}` : ''}`}
    >
      <span className="desk-day__head">
        <span className="desk-day__weekday">{day.today ? 'Today' : weekday}</span>
        <span className="desk-day__date">{date}</span>
      </span>
      <span className="desk-day__frame">
        {day.hasBoard
          ? <BoardPicture shapes={day.shapes} aspect={4 / 3} minSpan={640} />
          : <span className="desk-day__start">{day.today ? <><Plus size={14} strokeWidth={1.8} aria-hidden="true" /> Start today</> : null}</span>}
        {results && <span className="desk-card__badge">{results}</span>}
      </span>
      <span className="desk-day__note">{line}</span>
    </button>
  )
}

function Linked({ parts, onOpen }) {
  return parts.map((part, index) => (part.href
    ? (
      <a
        key={index}
        href={part.href}
        className="desk-summary__link"
        title={part.label}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
          event.preventDefault()
          onOpen(part.href)
        }}
      >
        {part.text}
      </a>
    )
    : <span key={index}>{part.text}</span>))
}

function Summary({ summary, today, runs, onOpen }) {
  if (!summary && !runs.length) {
    return (
      <section className="desk-summary desk-summary--quiet" data-testid="desk-summary-empty">
        <h2 className="desk-label">Where you left off</h2>
        <p className="desk-summary__lede">Each night Em writes a short note about your day. The latest one shows here.</p>
      </section>
    )
  }
  const sentence = summary?.workedOnParts
    ? sentenceParts(summary.workedOnParts)
    : [{ text: summarySentence(summary?.workedOn) }].filter((part) => part.text)
  const follow = (summary?.openThreadParts || (summary?.openThreads || []).map((text) => [{ text }])).slice(0, 3)
  return (
    <section className="desk-summary" data-testid="desk-summary" aria-labelledby="desk-summary-title">
      <h2 className="desk-label" id="desk-summary-title">Where you left off{summary ? ` ${whichDay(summary.day, today)}` : ''}</h2>
      {sentence.length > 0 && <p className="desk-summary__lede"><Linked parts={sentence} onOpen={onOpen} /></p>}
      {runs.length > 0 && (
        <p className="desk-summary__runs" data-testid="desk-summary-runs"><Linked parts={runs} onOpen={onOpen} /></p>
      )}
      {follow.length > 0 && (
        <ul className="desk-summary__follow" aria-label="Open threads">
          {follow.map((parts, index) => <li key={index}><Linked parts={parts} onOpen={onOpen} /></li>)}
        </ul>
      )}
    </section>
  )
}

function NoKeyNote({ onSettings }) {
  return (
    <section className="desk-summary desk-summary--quiet" data-testid="desk-summary-no-key">
      <h2 className="desk-label">Where you left off</h2>
      <p className="desk-summary__lede">Em can write a short note about each day once you add a model key. The canvas works without one.</p>
      <button type="button" className="desk-link" data-testid="desk-add-key" onClick={onSettings}>
        <KeyRound size={14} strokeWidth={1.8} aria-hidden="true" /> Add a key in Settings
      </button>
    </section>
  )
}

function Welcome({ data, onOpen, onMeetEm, onHide }) {
  const today = data.days.find((day) => day.today)
  return (
    <section className="desk-welcome" data-testid="desk-welcome" aria-labelledby="desk-welcome-title">
      <h2 className="desk-welcome__title" id="desk-welcome-title">Welcome to A6</h2>
      <p className="desk-welcome__lede">
        A6 is a canvas for thinking. Put ideas on a board, move them around, and see how they connect.
        Em, your thinking partner, works with you on the board.
      </p>
      <div className="desk-doors">
        {data.welcomeHref && (
          <button type="button" className="desk-door" data-testid="desk-door-welcome" onClick={() => onOpen(data.welcomeHref)}>
            <Shapes size={16} strokeWidth={1.7} aria-hidden="true" /> Open the Welcome board
          </button>
        )}
        {today && (
          <button type="button" className="desk-door" data-testid="desk-door-today" onClick={() => onOpen(today.href)}>
            <CalendarPlus size={16} strokeWidth={1.7} aria-hidden="true" /> {today.hasBoard ? 'Open today’s board' : 'Start today’s board'}
          </button>
        )}
        {/* Without a model, Em's panel is where Em is connected, so the door is the same. */}
        <button type="button" className="desk-door" data-testid="desk-door-em" onClick={() => onMeetEm(data.welcomeHref || today?.href)}>
          <EmMark size={15} /> Meet Em
        </button>
      </div>
      <p className="desk-welcome__foot">
        <span data-testid="desk-welcome-count">{startedLine(data.started, data.firstRunBoards)}</span>
        <button type="button" className="desk-welcome__hide" data-testid="desk-welcome-hide" onClick={onHide}>Hide welcome</button>
      </p>
    </section>
  )
}

function Tip() {
  const [seen, setSeen] = useState(readSeenTips)
  const tip = nextTip(seen)
  if (!tip) return null
  const done = () => {
    const next = [...seen, tip.id]
    setSeen(next)
    try { localStorage.setItem(TIPS_KEY, JSON.stringify(next)) } catch { /* the tip still moves on for this visit */ }
  }
  return (
    <aside className="desk-tip" data-testid="desk-tip" aria-label="Tip">
      <h2 className="desk-label">Tip</h2>
      <p className="desk-tip__text">{tip.text}</p>
      <button type="button" className="desk-tip__next" onClick={done}>Next tip</button>
    </aside>
  )
}

export function HomeDesk() {
  const navigate = useNavigate()
  const location = useLocation()
  const { showToast } = useToast()
  const { data, failed, reload } = useHomeData()
  const readyResults = useReadyResults()
  const ready = useMemo(() => Object.fromEntries(readyResults.map((board) => [board.surfaceId, board.count])), [readyResults])
  const runs = useMemo(
    () => emRunParts(readyResults, (board) => (board.surfaceId === 'home' ? displayInboxTitle(board.title) : board.title)),
    [readyResults],
  )
  const [query, setQuery] = useState('')
  const searchRef = useRef(null)
  const [now] = useState(() => new Date())
  const shell = useShell()
  const settingsOpen = Boolean(shell?.settingsOpen)
  const settingsWasOpen = useRef(false)
  const [settled, setSettled] = useState(readSettled)

  const open = useCallback((href) => navigate(href), [navigate])
  const openKeySettings = useCallback(() => shell?.openSettings?.('em'), [shell])
  const meetEm = useCallback((href) => {
    if (!href) return
    navigate(href)
    shell?.setEmOpen?.(true)
  }, [navigate, shell])
  const settle = useCallback(() => {
    setSettled(true)
    try { localStorage.setItem(SETTLED_KEY, '1') } catch { /* the Desk still settles for this visit */ }
  }, [])
  const boards = useMemo(() => data?.boards || [], [data])
  const { pickUp, rest } = useMemo(() => arrangeBoards(boards, ready), [boards, ready])
  const archived = useMemo(() => boards.filter((board) => board.archived), [boards])
  const [showArchived, setShowArchived] = useState(false)
  const allRef = useRef(null)
  const archivedRef = useRef(null)
  const handledHashRef = useRef(null)

  // The sidebar's "See all" and "Archived N" land here. Run once per navigation
  // key + hash so periodic /api/home refreshes do not wipe search or reopen archived.
  useEffect(() => {
    if (!data) return
    if (location.hash !== '#all-boards' && location.hash !== '#archived') {
      handledHashRef.current = null
      return
    }
    const navKey = `${location.key}:${location.hash}`
    if (handledHashRef.current === navKey) return
    handledHashRef.current = navKey
    if (location.hash === '#archived') setShowArchived(true)
    setQuery('')
    const target = location.hash === '#archived' ? archivedRef : allRef
    requestAnimationFrame(() => requestAnimationFrame(() => (target.current || allRef.current)?.scrollIntoView({ block: 'start' })))
  }, [data, location.hash, location.key])
  const matches = useMemo(
    () => (query.trim() ? boards.filter((board) => !board.archived && matchesQuery(board, query)) : []),
    [boards, query],
  )

  // Once the Desk has been a returning Desk, archiving boards never brings the welcome back.
  useEffect(() => {
    if (data && !data.firstRun && !settled) settle()
  }, [data, settled, settle])

  // A key added in Settings changes the doors and the note card right away.
  useEffect(() => {
    if (settingsWasOpen.current && !settingsOpen) reload()
    settingsWasOpen.current = settingsOpen
  }, [settingsOpen, reload])

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey) return
      if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function createBoard() {
    const res = await fetch('/api/canvas/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(() => null)
    const made = await res?.json().catch(() => ({}))
    if (!res?.ok || !made?.href) {
      showToast({ title: 'Could not make a new board. Is A6 still running?', variant: 'error' })
      return
    }
    window.dispatchEvent(new Event('projects-refresh'))
    navigate(made.href)
  }

  const searching = Boolean(query.trim())
  const firstRun = deskState(data, settled) === 'first-run'
  const keyReady = hasKey(data)
  const showWeek = Boolean(data) && (!firstRun || data.days.some((day) => day.hasBoard))

  return (
    <div className="desk" data-testid="home-desk">
      <div className="desk__inner">
        <header className="desk-head">
          <div className="desk-head__title">
            <h1 data-testid="desk-greeting">{greeting(now, data?.you?.name)}</h1>
            <p className="desk-head__date">{longDate(now)}</p>
          </div>
          <div className="desk-head__actions">
            <label className="desk-search">
              <Search size={15} strokeWidth={1.8} aria-hidden="true" />
              <input
                ref={searchRef}
                id="desk-search"
                type="search"
                value={query}
                placeholder="Find a board"
                aria-label="Find a board"
                data-testid="desk-search"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && matches[0]) open(matches[0].href)
                  if (event.key === 'Escape') { setQuery(''); event.currentTarget.blur() }
                }}
              />
              {searching
                ? <button type="button" className="desk-search__clear" aria-label="Clear search" onClick={() => setQuery('')}><X size={14} strokeWidth={1.8} /></button>
                : <kbd className="desk-search__key" aria-hidden="true">/</kbd>}
            </label>
            <button type="button" className="desk-new" data-testid="desk-new-board" onClick={createBoard}>
              <Plus size={15} strokeWidth={2} aria-hidden="true" /> New board
            </button>
          </div>
        </header>

        {failed && !data && (
          <div className="desk-error" role="alert">
            A6 is not answering yet. <button type="button" onClick={reload}>Try again</button>
          </div>
        )}

        {searching ? (
          <section className="desk-section" aria-label="Search results">
            <div className="desk-section__head">
              <h2 className="desk-label">{matches.length ? `${matches.length} ${matches.length === 1 ? 'board' : 'boards'}` : 'No boards match'}</h2>
              {matches.length > 0 && <span className="desk-hint">Enter opens the first</span>}
            </div>
            <div className="desk-grid">
              {matches.map((board) => <BoardCard key={board.surfaceId} board={board} ready={ready[board.surfaceId]} onOpen={open} />)}
            </div>
          </section>
        ) : data && (
          <>
            {firstRun ? (
              <Welcome data={data} onOpen={open} onMeetEm={meetEm} onHide={settle} />
            ) : (
              <div className="desk-top">
                {!data.summary && !keyReady && !runs.length
                  ? <NoKeyNote onSettings={openKeySettings} />
                  : <Summary summary={data.summary} today={data.today} runs={runs} onOpen={open} />}
                <Tip />
              </div>
            )}

            <section className="desk-section" aria-labelledby="desk-pickup">
              <div className="desk-section__head"><h2 className="desk-label" id="desk-pickup">Pick up</h2></div>
              <div className="desk-pickup">
                {pickUp.map((board) => <BoardCard key={board.surfaceId} board={board} ready={ready[board.surfaceId]} size="large" onOpen={open} />)}
              </div>
            </section>

            {showWeek && (
              <section className="desk-section" aria-labelledby="desk-week">
                <div className="desk-section__head">
                  <h2 className="desk-label" id="desk-week">This week</h2>
                  {keyReady && <span className="desk-hint">Em’s note for each day</span>}
                </div>
                <div className="desk-week">
                  {data.days.map((day) => <DayTile key={day.day} day={day} ready={ready[day.surfaceId]} onOpen={open} />)}
                </div>
              </section>
            )}

            {(rest.length > 0 || archived.length > 0) && (
              <section className="desk-section desk-section--all" id="all-boards" ref={allRef} aria-labelledby="desk-all">
                <div className="desk-section__head">
                  <h2 className="desk-label" id="desk-all">All boards</h2>
                  <span className="desk-section__tools">
                    <span className="desk-hint">{rest.length + pickUp.length} boards</span>
                    {archived.length > 0 && (
                      <button type="button" className="desk-hint desk-hint--button" data-testid="desk-show-archived"
                        aria-pressed={showArchived} onClick={() => setShowArchived((on) => !on)}>
                        {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
                      </button>
                    )}
                  </span>
                </div>
                {rest.length > 0 && (
                  <div className="desk-grid">
                    {rest.map((board) => <BoardCard key={board.surfaceId} board={board} ready={ready[board.surfaceId]} onOpen={open} />)}
                  </div>
                )}
                {showArchived && archived.length > 0 && (
                  <>
                    <h3 className="desk-label desk-label--sub" id="desk-archived" ref={archivedRef}>Archived</h3>
                    <div className="desk-grid" data-testid="desk-archived" aria-labelledby="desk-archived">
                      {archived.map((board) => <BoardCard key={board.surfaceId} board={board} onOpen={open} />)}
                    </div>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
