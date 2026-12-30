import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, MapPin } from 'lucide-react'
import { useShell } from './ShellContext.js'
import { PaneResizeHandle } from './PaneResizeHandle.jsx'
import { EmMark } from './icons/EmMark.jsx'
import { EmConnectSlot } from './EmConnect.jsx'
import { EmTanks } from './EmTanks.jsx'
import { EmComposer } from './EmComposer.jsx'
import { EmSelectionActions } from './EmSelectionActions.jsx'
import { PUT_ON_BOARD_ASK, quoteMessage } from '../services/emQuote.js'
import { EmMessageRow, isLiveMessageRow } from './EmMessageRow.jsx'
import { useOpenEmSidebarOnSignal } from '../hooks/useOpenMuseSidebarOnSignal.js'
import {
  answerApproval,
  collectCanvasContext,
  fetchActiveTask,
  fetchEmStatus,
  fetchSurfaceConversation,
  putReplyOnBoard,
  removeTurnMessage,
  sendMessageReaction,
  skipTaskStep,
  stopEmTurn,
} from '../services/museLocalClient.js'
import { startGlancePrerender } from '../services/glancePrerender.js'
import { enqueueMessage, nextQueuedNod, normalizeTask } from '../services/museTaskPlan.js'
import { EmInlineApproval, EmJobArrivals, EmQueuedMessages, EmTaskChecklist } from './MuseTaskChecklist.jsx'
import { frameJobResult, frameWhenPlaced, useEmJobDelivery } from '../hooks/useMuseJobDelivery.js'
import {
  isAnyTurnBusy,
  nextTurnRowId,
  setBoardTask,
  setThreadQueue,
  setThreadTurnApproval,
  threadChatTurn,
  threadRows,
  threadTurn,
  updateThreadTurnRows,
} from '../services/emTurnThreads.js'
import {
  createThrottledConversationWriter,
  runEmTurn,
  runningWorkSummary,
  takeNextQueueItem,
} from '../services/emTurnRunner.js'
import { useEmThreadTurn } from '../hooks/useEmThreadTurn.js'
import { useLandingTurn } from '../hooks/useLandingTurn.js'
import { useStickyAutoScroll } from '../hooks/useStickyAutoScroll.js'
import { dayDividers } from '../services/museMessageTime.js'
import { toggleReaction } from '../../shared/museReactions.js'
import {
  hasRealConversation,
  mergeLateVaultMessages,
  writeLocalConversation,
} from '../services/museConversationSession.js'
import { toggleEmVoice, useEmVoice } from '../services/emVoiceSession.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { addToNotes } from '../services/notesPane.js'
import { isBlankMessage } from '../../shared/museMessage.js'
import { pinThreadSurfaceId } from '../../shared/commentPins.js'
import { pinDisplayLabel, useCommentPins } from '../canvas-engine/comments/commentPinsStore.js'
import './muse-panel.css'

const GREETED_KEY = 'a6:muse-greeted'
const PANEL_MIN = 280
const PANEL_MAX = 700
// How long the server has to end a stopped turn's stream before the browser cuts it.
const STOP_STREAM_GRACE_MS = 2500
const PANEL_STORAGE_KEY = 'a6:chat-panel-width'
/** What “Walk me through this board” asks Em, from Em's hello after connecting. */
const WALKTHROUGH_ASK = 'Walk me through this board.'

function markGreetedIfConversation(messages) {
  if (!hasRealConversation(messages)) return
  try { localStorage.setItem(GREETED_KEY, '1') } catch { /* ignore */ }
}

function shouldPersistLocalThread({ settledThread, thread, hydratedThread, messages }) {
  if (settledThread !== thread) return false
  return hydratedThread === thread || hasRealConversation(messages)
}

function readPanelWidth() {
  try {
    const stored = Number(localStorage.getItem(PANEL_STORAGE_KEY))
    if (stored >= PANEL_MIN && stored <= PANEL_MAX) return stored
  } catch { /* ignore */ }
  return 360
}

function applyUserReaction(prev, index, expectedContent, reaction, on) {
  const next = [...prev]
  const row = next[index]
  if (!row || row.content !== expectedContent) return prev
  const has = (row.reactions || []).some((r) => r.id === reaction && r.by === 'user')
  if (has === on) return prev
  next[index] = { ...row, reactions: toggleReaction(row.reactions, reaction, 'user') }
  return next
}

function applySavedReactions(prev, index, expectedContent, saved) {
  const next = [...prev]
  const row = next[index]
  if (!row || row.content !== expectedContent) return prev
  next[index] = { ...row, reactions: saved.reactions, ...(saved.at && !row.at ? { at: saved.at } : {}) }
  return next
}

function resolvePanelProps(props) {
  const canvasId = props.canvasId || 'home'
  return {
    canvasId,
    surface: props.surfaceId || canvasId,
    requestSurfaceId: props.surfaceId || props.canvasId || 'home',
    docked: props.variant === 'dock',
    defaultOpen: Boolean(props.defaultOpen),
    boardReady: Boolean(props.boardReady),
  }
}

export function emSurfaceTitle(canvasId) {
  if (!canvasId || canvasId === 'home') return 'Em'
  if (String(canvasId).startsWith('daily-')) return 'Em'
  if (String(canvasId).startsWith('project-')) return 'Em'
  return 'Em'
}

function useThrottledConversationPersist({ thread, settledThread, hydratedThread, messages, anyBusy }) {
  const writerRef = useRef(null)
  if (!writerRef.current) writerRef.current = createThrottledConversationWriter()

  useEffect(() => () => writerRef.current?.flush(), [thread])

  useEffect(() => {
    if (shouldPersistLocalThread({ settledThread, thread, hydratedThread, messages })) {
      writerRef.current.persist(thread, messages, { busy: anyBusy })
    }
  }, [messages, settledThread, hydratedThread, thread, anyBusy])
}

function useExternalThreadSync({ thread, setSettled, sessionStart }) {
  useEffect(() => {
    let cancelled = false
    const onUpdated = (event) => {
      if (event?.detail?.surfaceId !== thread || isAnyTurnBusy(thread)) return
      fetchSurfaceConversation(thread)
        .then((vault) => {
          if (cancelled || isAnyTurnBusy(thread)) return
          setSettled((prev) => {
            const next = mergeLateVaultMessages(prev, vault, sessionStart.current)
            writeLocalConversation(thread, next)
            markGreetedIfConversation(next)
            return next
          })
        })
        .catch(() => {})
    }
    window.addEventListener('a6:em-conversation-updated', onUpdated)
    return () => {
      cancelled = true
      window.removeEventListener('a6:em-conversation-updated', onUpdated)
    }
  }, [thread, setSettled, sessionStart])
}

function useSurfaceSync({ thread, live, setSettled, sessionStart }) {
  // A vault load that came while a turn ran on the thread: merged when it ends.
  const lateVault = useRef(null)
  const [hydratedThread, setHydratedThread] = useState(null)

  useExternalThreadSync({ thread, setSettled, sessionStart })

  useEffect(() => {
    let cancelled = false
    const cached = threadRows(thread)
    sessionStart.current = null
    lateVault.current = null
    setSettled(cached)
    setHydratedThread(null)
    markGreetedIfConversation(cached)
    fetchSurfaceConversation(thread)
      .then((vault) => {
        if (cancelled) return
        setHydratedThread(thread)
        if (isAnyTurnBusy(thread)) {
          markGreetedIfConversation(vault)
          if (sessionStart.current == null) lateVault.current = { thread, vault }
          else updateThreadTurnRows(thread, (prev) => mergeLateVaultMessages(prev, vault, sessionStart.current))
          return
        }
        setSettled((prev) => {
          const next = mergeLateVaultMessages(prev, vault, sessionStart.current)
          writeLocalConversation(thread, next)
          markGreetedIfConversation(next)
          return next
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [thread, setSettled, sessionStart])

  // A turn on this thread ended (started here, or before this panel mounted):
  // its rows become the thread's, before the next paint.
  const lastLive = useRef(null)
  useLayoutEffect(() => {
    const was = lastLive.current
    lastLive.current = live ? { thread, entry: live } : null
    if (live || was?.thread !== thread) return
    const vault = lateVault.current?.thread === thread ? lateVault.current.vault : null
    lateVault.current = null
    setSettled(vault ? mergeLateVaultMessages(was.entry.rows, vault, sessionStart.current) : was.entry.rows)
  }, [live, thread, setSettled, sessionStart])

  return hydratedThread
}

function useEmPanelHotkeys({ open, setOpen, settingsOpen }) {
  useEffect(() => {
    const onKey = (event) => {
      if (settingsOpen || event.target.closest?.('dialog')) return
      if (event.key === 'Escape' && open && !event.target.closest?.('input, textarea, [contenteditable="true"]')) {
        setOpen(false)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '/') {
        event.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen, settingsOpen])
}

function EmToggleButton({ className, open, setOpen }) {
  return (
    <button
      type="button"
      className={className}
      data-testid="em-toggle"
      aria-expanded={open}
      aria-label={open ? 'Hide Em' : 'Show Em'}
      onClick={() => setOpen((v) => !v)}
    >
      <EmMark size={22} />
    </button>
  )
}

function EmPinThreadBar({ threadPin }) {
  if (!threadPin) return null
  return (
    <div className="em-pin-thread" data-testid="em-pin-thread">
      <button
        type="button"
        className="em-pin-thread__back"
        data-testid="em-pin-thread-back"
        onClick={() => useCommentPins.getState().closeThread()}
        aria-label="Back to the board chat"
        title="Back to the board chat"
      >
        <ArrowLeft size={13} strokeWidth={2} />
      </button>
      <span className="em-pin-thread__title" data-testid="em-pin-thread-title">
        <MapPin size={12} strokeWidth={2} aria-hidden="true" />
        <span>Comment on “{pinDisplayLabel(threadPin, useCanvasStore.getState().shapes)}”</span>
      </span>
      <button
        type="button"
        className="em-pin-thread__resolve"
        data-testid="em-pin-resolve"
        onClick={() => useCommentPins.getState().resolvePin(threadPin.id, !threadPin.resolved)}
      >
        {threadPin.resolved ? 'Reopen' : 'Resolve'}
      </button>
    </div>
  )
}

function EmTaskDock({
  approval,
  workDetached,
  onAnswer,
  jobs,
  surface,
  navigate,
  queue,
  onRemoveQueue,
}) {
  return (
    <div className="em-task-dock" data-testid="em-task-dock">
      {approval && workDetached && (
        <EmInlineApproval approval={approval} onAnswer={onAnswer} />
      )}
      <EmJobArrivals
        arrivals={jobs.arrivals}
        surface={surface}
        onOpen={(arrival) => {
          frameWhenPlaced(arrival.jobId)
          navigate(arrival.href || '/home')
        }}
        onShow={(arrival) => frameJobResult(arrival.shapeIds)}
        onDiscard={jobs.discardArrival}
        onDismiss={jobs.dismissArrival}
      />
      {jobs.approval && (
        <EmInlineApproval approval={jobs.approval} onAnswer={jobs.answerApproval} />
      )}
      <EmQueuedMessages queue={queue} onRemove={onRemoveQueue} />
    </div>
  )
}

function EmMessageList({
  scroller,
  contentRef,
  docked,
  messages,
  dividers,
  liveRowIds,
  anyBusy,
  workDetached,
  chatAssistantRowId,
  chatStartedAt,
  turnStartedAt,
  approval,
  onAnswer,
  onReact,
  boardReady,
  addReplyToNotes,
  downNoteAt,
  onSendDownNote,
  onSkipDownNote,
}) {
  const showInlineApproval = Boolean(approval && !workDetached)
  return (
    <div className={docked ? 'agent-chat-scroll chat-messages' : 'em-panel__messages'} ref={scroller}>
      <div className="em-messages-content" ref={contentRef}>
        {messages.map((msg, i) => {
          const isLive = isLiveMessageRow(msg, i, messages.length, { liveRowIds, anyBusy, workDetached })
          const isLastAssistant = i === messages.length - 1 && msg.role === 'assistant'
          const rowStartedAt = isLive
            ? (msg._rowId && chatAssistantRowId === msg._rowId ? chatStartedAt : turnStartedAt)
            : 0
          return (
            <EmMessageRow
              key={msg._rowId || `${msg.role}-${i}`}
              msg={msg}
              index={i}
              divider={dividers.get(i)}
              docked={docked}
              isLive={isLive}
              rowStartedAt={rowStartedAt}
              approval={showInlineApproval && isLastAssistant ? approval : null}
              onAnswer={onAnswer}
              onReact={onReact}
              boardReady={boardReady}
              addReplyToNotes={addReplyToNotes}
              showDownNote={downNoteAt === i}
              onSendDownNote={onSendDownNote}
              onSkipDownNote={onSkipDownNote}
            />
          )
        })}
      </div>
    </div>
  )
}

/**
 * Text picked in Em's reply. Reply holds it above the text box for the next message.
 * Put on board hands it to Em, who reads the board and picks a sticky, card or document
 * and its place; with Em not connected it lands as a card in the middle of the view.
 */
function useEmPicks({ thread, inputRef, handleSend, boardReady }) {
  const [quote, setQuote] = useState('')
  const [quoteThread, setQuoteThread] = useState(thread)
  if (quoteThread !== thread) {
    setQuoteThread(thread)
    setQuote('')
  }
  const reply = useCallback((text) => {
    setQuote(text)
    inputRef.current?.focus()
  }, [inputRef])
  const putOnBoard = useCallback((text) => {
    if (handleSend(quoteMessage(text, PUT_ON_BOARD_ASK)) !== false) return
    if (boardReady) putReplyOnBoard(text)
  }, [handleSend, boardReady])
  const clearQuote = useCallback(() => {
    setQuote('')
    inputRef.current?.focus()
  }, [inputRef])
  return { quote, reply, putOnBoard, clearQuote }
}

function EmPanelAside(props) {
  const {
    docked,
    surface,
    panelWidth,
    setPanelWidth,
    title,
    threadPin,
    task,
    busy,
    runningWork,
    skip,
    stopWork,
    setTask,
    jobs,
    status,
    needsKey,
    emReady,
    messages,
    setStatus,
    openEmSettings,
    onWalkthrough,
    inputRef,
    scroller,
    contentRef,
    dividers,
    liveRowIds,
    anyBusy,
    workDetached,
    chatAssistantRowId,
    chatStartedAt,
    turnStartedAt,
    approval,
    answer,
    react,
    boardReady,
    notesReplyHandler,
    downNoteAt,
    sendDownNote,
    skipDownNote,
    playing,
    setPlaying,
    navigate,
    queue,
    removeQueued,
    thread,
    chatBusy,
    handleSend,
    stopComposer,
    open,
    voiceActive,
    onToggleVoice,
  } = props
  const picks = useEmPicks({ thread, inputRef, handleSend, boardReady })

  return (
    <aside
      className={docked ? 'agent-chat-panel is-open' : 'em-panel'}
      id="em-sidebar"
      data-testid="em-panel"
      data-surface={surface}
      aria-label="Em"
    >
      {docked && <PaneResizeHandle label="Resize Em" controls="em-sidebar"
        value={panelWidth} onChange={setPanelWidth} min={PANEL_MIN} max={PANEL_MAX} defaultWidth={360}
        direction={-1} maxFraction={0.45} testId="em-resize-handle" />}
      <header className={docked ? 'agent-header' : 'em-panel__header'} data-testid="em-header">
        <span className="em-header__identity">
          <EmMark size={16} className="em-header__mark" />
          <strong className={docked ? 'agent-header__title em-panel__title' : 'em-panel__title'}>{title}</strong>
        </span>
      </header>

      <EmPinThreadBar threadPin={threadPin} />

      <div className="em-panel__body">
        <EmTaskChecklist
          task={task}
          busy={busy}
          runningWork={runningWork}
          onSkip={skip}
          onStop={stopWork}
          onDismiss={() => setTask(null)}
          jobProgress={jobs.progress}
        />
        <EmConnectSlot
          status={status}
          needsKey={needsKey}
          ready={emReady}
          messageCount={messages.length}
          onStatus={setStatus}
          onOpenSettings={openEmSettings}
          onWalkthrough={onWalkthrough}
          onFocusComposer={() => inputRef.current?.focus()}
        />
        <EmMessageList
          scroller={scroller}
          contentRef={contentRef}
          docked={docked}
          messages={messages}
          dividers={dividers}
          liveRowIds={liveRowIds}
          anyBusy={anyBusy}
          workDetached={workDetached}
          chatAssistantRowId={chatAssistantRowId}
          chatStartedAt={chatStartedAt}
          turnStartedAt={turnStartedAt}
          approval={approval}
          onAnswer={answer}
          onReact={react}
          boardReady={boardReady}
          addReplyToNotes={notesReplyHandler}
          downNoteAt={downNoteAt}
          onSendDownNote={sendDownNote}
          onSkipDownNote={skipDownNote}
        />
        <EmSelectionActions rootRef={scroller} onPutOnBoard={picks.putOnBoard} onReply={picks.reply} />
        {playing && <EmTanks onClose={() => { setPlaying(false); inputRef.current?.focus() }} />}
        <EmTaskDock
          approval={approval}
          workDetached={workDetached}
          onAnswer={answer}
          jobs={jobs}
          surface={surface}
          navigate={navigate}
          queue={queue}
          onRemoveQueue={removeQueued}
        />
        <EmComposer
          inputRef={inputRef}
          thread={thread}
          docked={docked}
          needsKey={needsKey}
          anyBusy={anyBusy}
          chatBusy={chatBusy}
          threadPin={threadPin}
          messageCount={messages.length}
          panelWidth={panelWidth}
          open={open}
          onSend={handleSend}
          onStop={stopComposer}
          voiceActive={voiceActive}
          onToggleVoice={onToggleVoice}
          quote={picks.quote}
          onClearQuote={picks.clearQuote}
        />
      </div>
    </aside>
  )
}

function usePanelLandingTurn({ arrivals, surface, busy, chatBusy, queue, threadPinId, status, inputRef, launchTurn }) {
  const composerEmpty = useCallback(() => !String(inputRef.current?.value || '').trim(), [inputRef])
  const launchLanding = useCallback((landing) => launchTurn('work', '(work landed)', { landing }), [launchTurn])
  return useLandingTurn({
    arrivals,
    surface,
    idle: !busy && !chatBusy && !queue?.length && !threadPinId,
    ready: status?.muse === 'ready',
    composerEmpty,
    launch: launchLanding,
  })
}

function useEmVoiceControl({ status, surface, surfaceRef, canvasIdRef }) {
  const voiceEnabled = status?.voiceMode === true
  const voicePhase = useEmVoice((s) => s.phase)
  const voiceBoardBusy = useEmVoice((s) => Boolean(s.boardWork && s.boardWork.surfaceId === surface))
  const voiceActive = voicePhase !== 'idle' && voicePhase !== 'error'
  const handleToggleVoice = useCallback(
    () => toggleEmVoice({ surfaceId: surfaceRef.current, canvasId: canvasIdRef.current }),
    [surfaceRef, canvasIdRef],
  )
  return {
    voiceActive,
    voiceBoardBusy,
    onToggleVoice: voiceEnabled ? handleToggleVoice : null,
  }
}

function resolvePanelOpen(shell, localOpen, setLocalOpen) {
  return {
    open: shell ? shell.emOpen : localOpen,
    setOpen: shell ? shell.setEmOpen : setLocalOpen,
  }
}

export function EmPanel(props) {
  const { canvasId, surface, requestSurfaceId, docked, defaultOpen, boardReady } = resolvePanelProps(props)
  const shell = useShell()
  const hasShell = Boolean(shell)
  // Only follow a comment pin when the user explicitly chose "Open in sidebar".
  // Otherwise the sidebar stays on the board chat while comments live on-board.
  const threadPinId = useCommentPins((s) => (s.board === surface && s.activeSurface === 'sidebar' ? s.activePinId : null))
  const threadPin = useCommentPins((s) => (threadPinId ? s.pins.find((p) => p.id === threadPinId) || null : null))
  const thread = threadPinId ? pinThreadSurfaceId(surface, threadPinId) : surface
  const [localOpen, setLocalOpen] = useState(defaultOpen)
  const { open, setOpen } = resolvePanelOpen(shell, localOpen, setLocalOpen)
  const [status, setStatus] = useState(null)

  // Rows of the thread between turns, tagged with their thread so a switch
  // never writes the previous thread's rows into the next thread's cache.
  const [settledState, setSettledBox] = useState(() => ({ thread, rows: threadRows(thread) }))
  const settled = settledState.thread === thread ? settledState.rows : threadRows(thread)
  const settledRef = useRef(settled)
  if (settledState.thread !== thread) settledRef.current = settled

  const threadRef = useRef(thread)
  threadRef.current = thread
  const surfaceRef = useRef(surface)
  surfaceRef.current = surface
  const canvasIdRef = useRef(canvasId)
  canvasIdRef.current = canvasId
  const requestSurfaceIdRef = useRef(requestSurfaceId)
  requestSurfaceIdRef.current = requestSurfaceId
  const threadPinIdRef = useRef(threadPinId)
  threadPinIdRef.current = threadPinId
  const hasShellRef = useRef(hasShell)
  hasShellRef.current = hasShell
  const statusRef = useRef(status)
  statusRef.current = status

  const setSettled = useCallback((next) => {
    const activeThread = threadRef.current
    settledRef.current = typeof next === 'function' ? next(settledRef.current) : next
    setSettledBox({ thread: activeThread, rows: settledRef.current })
  }, [])

  const {
    live,
    work,
    chat,
    busy,
    chatBusy,
    anyBusy,
    workDetached,
    liveRowIds,
    messages,
    approval,
    startedAt: turnStartedAt,
    chatStartedAt,
    queue,
    task,
  } = useEmThreadTurn(thread, settled, surface)

  const turnStateRef = useRef({ busy, chatBusy, work, queue })
  turnStateRef.current = { busy, chatBusy, work, queue }
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const approvalRef = useRef(approval)
  approvalRef.current = approval

  const setTask = useCallback((next) => setBoardTask(surface, next), [surface])
  const setQueue = useCallback((next) => setThreadQueue(thread, next), [thread])

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const [playing, setPlaying] = useState(false)
  // The Em reply waiting on an optional 👎 note (its index in `messages`).
  const [downNoteAt, setDownNoteAt] = useState(-1)
  useEffect(() => { setDownNoteAt(-1) }, [thread])
  // Queued messages removed with × while their hand-off to the turn was still on its way.
  const takenBack = useRef(new Set())
  const [panelWidth, setPanelWidth] = useState(readPanelWidth)
  const scroller = useRef(null)
  const contentRef = useRef(null)
  const inputRef = useRef(null)
  const restoreComposerFocus = useRef(false)
  // Index of the first row sent in this session, so a late vault load cannot drop the live turn.
  const sessionStart = useRef(null)

  useEffect(() => {
    if (anyBusy || !restoreComposerFocus.current) return
    restoreComposerFocus.current = false
    if (open && !document.querySelector('dialog[open]') && document.activeElement === document.body) {
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [anyBusy, open])
  useOpenEmSidebarOnSignal(setOpen)

  // Pre-render the changes glance after visual edits (src/services/glancePrerender.js).
  const emReady = Boolean(status?.muse) && status.muse !== 'needs-key'
  useEffect(() => {
    if (!emReady || !open) return undefined
    return startGlancePrerender({ surfaceId: surface, subscribe: useCanvasStore.subscribe, collect: () => collectCanvasContext() })
  }, [surface, emReady, open])

  const refreshStatus = useCallback(async () => {
    const next = await fetchEmStatus().catch(() => ({ muse: 'needs-key' }))
    setStatus(next)
    return next
  }, [])

  useEffect(() => {
    refreshStatus()
    window.addEventListener('a6:em-settings-changed', refreshStatus)
    return () => window.removeEventListener('a6:em-settings-changed', refreshStatus)
  }, [refreshStatus])

  const hydratedThread = useSurfaceSync({ thread, live, setSettled, sessionStart })

  useThrottledConversationPersist({
    thread,
    settledThread: settledState.thread,
    hydratedThread,
    messages,
    anyBusy,
  })

  // Opening a pin in the sidebar reveals the panel immediately.
  useEffect(() => {
    if (threadPinId) setOpen(true)
  }, [threadPinId, setOpen])

  const refreshTask = useCallback(async () => {
    const activeSurface = surfaceRef.current
    const next = await fetchActiveTask(activeSurface).catch(() => null)
    setBoardTask(activeSurface, (prev) => (!next && prev?.status === 'done' ? prev : normalizeTask(next)))
  }, [])
  const { voiceActive, voiceBoardBusy, onToggleVoice } = useEmVoiceControl({
    status, surface, surfaceRef, canvasIdRef,
  })

  // Background research: progress on the checklist step, results placed on
  // this board when it is loaded, one quiet line when something arrives.
  const navigate = useNavigate()
  const jobs = useEmJobDelivery({
    surface,
    boardReady,
    busy,
    queued: queue,
    onTask: (next) => setTask((prev) => (!next && prev?.status === 'done' ? prev : normalizeTask(next))),
  })

  useEffect(() => {
    if (open) refreshTask()
  }, [open, refreshTask])

  const pinToBottom = useStickyAutoScroll(scroller, contentRef, { open, thread, messages, approval })

  useEffect(() => {
    document.documentElement.style.setProperty('--chat-panel-width', `${panelWidth}px`)
    try { localStorage.setItem(PANEL_STORAGE_KEY, String(panelWidth)) } catch { /* ignore */ }
  }, [panelWidth])

  useEmPanelHotkeys({ open, setOpen, settingsOpen: shell?.settingsOpen })

  const launchTurn = useCallback((lane, text, extra = {}) => {
    const turnThread = threadRef.current
    const turnSurface = surfaceRef.current
    return runEmTurn({
      lane,
      text,
      thread: turnThread,
      surface: turnSurface,
      requestSurfaceId: requestSurfaceIdRef.current,
      canvasId: canvasIdRef.current,
      pinId: threadPinIdRef.current,
      settledRows: settledRef.current,
      hasShell: hasShellRef.current,
      history: extra.history || null,
      firstInThread: Boolean(extra.firstInThread),
      landing: extra.landing || null,
      isShowing: () => mountedRef.current && threadRef.current === turnThread,
      onSessionStart: (baseLength) => {
        if (sessionStart.current == null) sessionStart.current = baseLength
      },
      onClearDoneTask: () => setBoardTask(turnSurface, (prev) => (prev?.status === 'done' ? null : prev)),
      onSettled: setSettled,
      onRefreshTask: refreshTask,
    })
  }, [refreshTask, setSettled])

  // Background work Em started landed on this board: she closes it (useLandingTurn.js).
  const landingTurn = usePanelLandingTurn({
    arrivals: jobs.arrivals,
    surface,
    busy,
    chatBusy,
    queue,
    threadPinId,
    status,
    inputRef,
    launchTurn,
  })
  const takeLandingFold = landingTurn.takeFold

  const handleSend = useCallback((text) => {
    // `/play` opens a quick game right here. It never reaches the model.
    if (/^\/(play|tanks)$/i.test(text)) {
      setPlaying(true)
      return true
    }
    if (isBlankMessage(text) || statusRef.current?.muse !== 'ready') return false
    pinToBottom()
    restoreComposerFocus.current = document.activeElement === inputRef.current
      || document.activeElement?.closest('[data-testid="em-send-button"]') != null
    const { busy: workBusy, chatBusy: laneChatBusy, work: currentWork } = turnStateRef.current
    if (laneChatBusy) {
      const nod = nextQueuedNod()
      const item = enqueueMessage([], text, () => nod)[0]
      if (item) setThreadQueue(threadRef.current, (prev) => [...prev, item])
      return true
    }
    if (workBusy) {
      if (currentWork?.streamDone) {
        currentWork.flushPacer?.()
        setThreadQueue(threadRef.current, (prev) => [...prev, { id: nextTurnRowId('next'), text, kind: 'work_followup' }])
        return true
      }
      launchTurn('chat', text)
      return true
    }
    const landing = threadPinIdRef.current ? null : takeLandingFold()
    launchTurn('work', text, landing ? { landing } : {})
    return true
  }, [launchTurn, pinToBottom, takeLandingFold])

  const stopWork = useCallback(async () => {
    const turn = threadTurn(threadRef.current)
    const controller = turn?.controller
    // The turn the person pressed Stop on: the server ends its stream; the fetch is cut only if it does not.
    if (turn) turn.stopped = true
    const landed = await stopEmTurn(surfaceRef.current).catch(() => false)
    // A server that took the stop ends the stream itself, which the browser logs as a finished
    // request. Cutting the fetch right away would log it as a failed one (ERR_ABORTED).
    if (controller) setTimeout(() => controller.abort(), landed ? STOP_STREAM_GRACE_MS : 0)
  }, [])

  const stopComposer = useCallback(async () => {
    const chatTurn = threadChatTurn(threadRef.current)
    if (chatTurn) {
      chatTurn.stopped = true
      chatTurn.controller?.abort()
      return
    }
    await stopWork()
  }, [stopWork])

  const skip = useCallback(async (stepIndex) => {
    const next = await skipTaskStep(surfaceRef.current, stepIndex).catch(() => null)
    if (next) setTask(normalizeTask(next))
    else refreshTask()
  }, [refreshTask, setTask])

  const answer = useCallback((approved) => {
    const current = approvalRef.current
    const activeThread = threadRef.current
    setThreadTurnApproval(activeThread, null, { lane: 'work' })
    setThreadTurnApproval(activeThread, null, { lane: 'chat' })
    if (current) answerApproval(current.approvalId, approved).catch(() => {})
  }, [])

  useEffect(() => {
    const { next, lane, rest } = takeNextQueueItem(queue, { workBusy: busy, chatBusy, ready: status?.muse === 'ready' })
    if (!next) return
    setQueue(rest)
    launchTurn(lane, next.text)
  }, [queue, busy, chatBusy, status?.muse, setQueue, launchTurn])

  const addReplyToNotes = useCallback((text) => addToNotes(canvasId, text), [canvasId])
  const notesReplyHandler = hasShell ? addReplyToNotes : null

  const updateMessages = useCallback((updater) => {
    if (!updateThreadTurnRows(threadRef.current, updater)) setSettled(updater)
  }, [setSettled])

  /** Reaction on Em's reply: shown at once, saved on the vault row, 👍 / 👎 logged as a rating. */
  const react = useCallback((index, reaction, on) => {
    const activeThread = threadRef.current
    const message = messagesRef.current[index]
    if (!message || message.role !== 'assistant') return
    updateMessages((prev) => applyUserReaction(prev, index, message.content, reaction, on))
    // 👎 asks for an optional note; 👍 or taking 👎 off closes it.
    if (reaction === 'down' && on) setDownNoteAt(index)
    else if (reaction === 'up' || reaction === 'down') setDownNoteAt((at) => (at === index ? -1 : at))
    sendMessageReaction({ surfaceId: activeThread, message, reaction, on })
      .then((saved) => {
        if (!Array.isArray(saved?.reactions)) return
        updateMessages((prev) => applySavedReactions(prev, index, message.content, saved))
      })
      // Not saved yet (the vault has not caught up): it stays in this browser.
      .catch(() => {})
  }, [updateMessages])

  const sendDownNote = useCallback((index, note) => {
    const message = messagesRef.current[index]
    setDownNoteAt(-1)
    if (message) sendMessageReaction({ surfaceId: threadRef.current, message, reaction: 'down', on: true, note }).catch(() => {})
  }, [])

  const skipDownNote = useCallback(() => setDownNoteAt(-1), [])

  const removeQueued = useCallback((id) => {
    // Take it back from the turn too; once Em has read it, it shows in the chat.
    const item = turnStateRef.current.queue.find((queued) => queued.id === id)
    if (item?.sending) takenBack.current.add(id)
    else if (item?.sent) removeTurnMessage(surfaceRef.current, id).catch(() => {})
    setThreadQueue(threadRef.current, (prev) => prev.filter((queued) => queued.id !== id))
  }, [])

  const dividers = useMemo(() => dayDividers(messages), [messages])

  const needsKey = status?.muse === 'needs-key'
  // Settings is a modal in the app; the bench has no shell, so it takes the /settings/<id> route.
  const openEmSettings = useCallback((target) => (shell ? shell.openSettings(target) : navigate(`/settings/${target}`)), [shell, navigate])
  const handleWalkthrough = useCallback(() => launchTurn('work', WALKTHROUGH_ASK), [launchTurn])
  const title = emSurfaceTitle(canvasId)
  const runningWork = runningWorkSummary(work, task)

  return (
    <>
      {!shell && <EmToggleButton className="app-chrome__icon app-chrome__icon--em-corner" open={open} setOpen={setOpen} />}
      {open && (
        <EmPanelAside
          docked={docked}
          surface={surface}
          panelWidth={panelWidth}
          setPanelWidth={setPanelWidth}
          title={title}
          threadPin={threadPin}
          task={task}
          busy={busy}
          runningWork={runningWork}
          skip={skip}
          stopWork={stopWork}
          setTask={setTask}
          jobs={jobs}
          status={status}
          needsKey={needsKey}
          emReady={emReady}
          messages={messages}
          setStatus={setStatus}
          openEmSettings={openEmSettings}
          onWalkthrough={handleWalkthrough}
          inputRef={inputRef}
          scroller={scroller}
          contentRef={contentRef}
          dividers={dividers}
          liveRowIds={liveRowIds}
          anyBusy={anyBusy || voiceBoardBusy}
          workDetached={workDetached}
          chatAssistantRowId={chat?.assistantRowId}
          chatStartedAt={chatStartedAt}
          turnStartedAt={turnStartedAt}
          approval={approval}
          answer={answer}
          react={react}
          boardReady={boardReady}
          notesReplyHandler={notesReplyHandler}
          downNoteAt={downNoteAt}
          sendDownNote={sendDownNote}
          skipDownNote={skipDownNote}
          playing={playing}
          setPlaying={setPlaying}
          navigate={navigate}
          queue={queue}
          removeQueued={removeQueued}
          thread={thread}
          chatBusy={chatBusy}
          handleSend={handleSend}
          stopComposer={stopComposer}
          open={open}
          voiceActive={voiceActive}
          onToggleVoice={onToggleVoice}
        />
      )}
    </>
  )
}
