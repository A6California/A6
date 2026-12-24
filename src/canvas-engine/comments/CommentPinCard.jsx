/**
 * On-board reply card anchored next to an active comment pin.
 *
 * Keeps the conversation on the canvas with its own reply input so the Em
 * sidebar stays the board chat. Long threads can be promoted to the sidebar
 * with one click ("Open in sidebar"); both views read the same live turn from
 * emTurnThreads.js.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, CircleCheck, ExternalLink, RotateCcw, Square } from 'lucide-react'
import { pinThreadSurfaceId } from '../../../shared/commentPins.js'
import { isBlankMessage } from '../../../shared/museMessage.js'
import { ChatMessageBody } from '../../components/chatMessageBody.jsx'
import { EmInlineApproval } from '../../components/MuseTaskChecklist.jsx'
import { EmElapsed } from '../../components/MuseTurnExtras.jsx'
import { useShell } from '../../components/ShellContext.js'
import { useEmThreadTurn } from '../../hooks/useEmThreadTurn.js'
import { OPEN_EM_SIDEBAR_EVENT } from '../../hooks/useOpenMuseSidebarOnSignal.js'
import { readComposerDraft, writeComposerDraft } from '../../services/emComposerDraft.js'
import { answerPinApproval, runPinTurn, stopPinTurn } from '../../services/emPinTurn.js'
import { isThreadBusy, threadRows, updateThreadTurnRows } from '../../services/emTurnThreads.js'
import { mergeLateVaultMessages, writeLocalConversation } from '../../services/museConversationSession.js'
import { emStatusState, fetchEmStatus, fetchSurfaceConversation } from '../../services/museLocalClient.js'
import {
  INTERRUPTED_LINE,
  formatTurnDuration,
  liveTraceLines,
  replyText,
  traceSummary,
} from '../../services/museTraceSteps.js'
import { placeCommentCard } from './commentPinCardPlacement.js'
import { pinDisplayLabel, useCommentPins } from './commentPinsStore.js'

function stop(e) {
  e.stopPropagation()
}

function useEmReadiness() {
  const [readiness, setReadiness] = useState('unknown')
  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      const next = await fetchEmStatus().catch(() => null)
      if (!cancelled) setReadiness(emStatusState(next))
    }
    refresh()
    window.addEventListener('a6:em-settings-changed', refresh)
    return () => {
      cancelled = true
      window.removeEventListener('a6:em-settings-changed', refresh)
    }
  }, [])
  return readiness
}

function usePinConversation(thread) {
  const [state, setState] = useState(() => ({ thread, rows: threadRows(thread) }))
  const settledRef = useRef(state.rows)
  const sessionStartRef = useRef(null)
  const lateVaultRef = useRef(null)

  const setSettled = (next) => {
    settledRef.current = typeof next === 'function' ? next(settledRef.current) : next
    setState({ thread, rows: settledRef.current })
  }

  // Keep settled aligned synchronously when switching between pins.
  const settled = state.thread === thread ? state.rows : threadRows(thread)
  if (state.thread !== thread) settledRef.current = settled

  const { live, busy, messages, approval, startedAt } = useEmThreadTurn(thread, settled)

  useEffect(() => {
    let cancelled = false
    const cached = threadRows(thread)
    sessionStartRef.current = null
    lateVaultRef.current = null
    settledRef.current = cached
    setState({ thread, rows: cached })
    fetchSurfaceConversation(thread)
      .then((vault) => {
        if (cancelled) return
        if (isThreadBusy(thread)) {
          if (sessionStartRef.current == null) {
            lateVaultRef.current = { thread, vault }
          } else {
            updateThreadTurnRows(thread, (prev) => mergeLateVaultMessages(prev, vault, sessionStartRef.current))
          }
          return
        }
        setSettled((prev) => {
          const next = mergeLateVaultMessages(prev, vault, sessionStartRef.current)
          writeLocalConversation(thread, next)
          return next
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread])

  const lastLive = useRef(null)
  useLayoutEffect(() => {
    const was = lastLive.current
    lastLive.current = live ? { thread, entry: live } : null
    if (live || was?.thread !== thread) return
    const vault = lateVaultRef.current?.thread === thread ? lateVaultRef.current.vault : null
    lateVaultRef.current = null
    setSettled(vault ? mergeLateVaultMessages(was.entry.rows, vault, sessionStartRef.current) : was.entry.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, thread])

  useEffect(() => {
    if (state.thread === thread) writeLocalConversation(thread, messages)
  }, [messages, state.thread, thread])

  return {
    messages,
    busy,
    approval,
    startedAt,
    settledRef,
    sessionStartRef,
    setSettled,
  }
}

const CARD_MIN_W = 260
const CARD_MAX_W = 520
const BODY_MIN_H = 96
const BODY_MAX_H = 480
const CARD_CHROME_HEIGHT = 84

function useMeasuredCardBox(cardRef, depsKey) {
  const [box, setBox] = useState(null)

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return undefined

    const measure = () => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (!(w > 0 && h > 0)) return
      setBox((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [cardRef, depsKey])

  return box
}

function resolveLiveCardSize(size, measured) {
  const cardW = size?.w || measured?.w || undefined
  const cardH = measured?.h > 0
    ? measured.h
    : (size?.h > 0 ? size.h + CARD_CHROME_HEIGHT : undefined)
  return { cardW, cardH }
}

function useCardResize(cardRef, bodyRef) {
  const [size, setSize] = useState(null)
  const [resizing, setResizing] = useState(false)
  const cleanupRef = useRef(null)

  useEffect(() => () => cleanupRef.current?.(), [])

  function startResize(e) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    cleanupRef.current?.()
    const startX = e.clientX
    const startY = e.clientY
    const startW = cardRef.current?.offsetWidth || 304
    const startH = bodyRef.current?.offsetHeight || 120
    setResizing(true)

    const onMove = (ev) => {
      const w = Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, Math.round(startW + (ev.clientX - startX))))
      const h = Math.max(BODY_MIN_H, Math.min(BODY_MAX_H, Math.round(startH + (ev.clientY - startY))))
      setSize({ w, h })
    }
    const cleanup = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
      cleanupRef.current = null
    }
    const onEnd = () => cleanup()
    cleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
  }

  return { size, resizing, startResize }
}

function PinCardTraces({ traces, activity, live, waiting, startedAt, durationMs }) {
  if (live) {
    const lines = liveTraceLines(traces, activity)
    const current = lines[lines.length - 1] || (waiting ? { text: '', current: true } : null)
    if (!current) return null
    return (
      <div className="nce-comment-card__trace nce-comment-card__trace--live" aria-live="polite">
        <span
          className={`nce-comment-card__dot${waiting ? ' is-waiting' : ''}`}
          data-testid={waiting ? 'comment-card-thinking' : undefined}
          aria-label={waiting ? 'Em is thinking' : undefined}
          aria-hidden={waiting ? undefined : 'true'}
        />
        {current.text && <span className="nce-comment-card__trace-text">{current.text}</span>}
        {current.text && <EmElapsed startedAt={startedAt} />}
      </div>
    )
  }
  const summary = traceSummary(traces)
  if (!summary) return null
  const duration = formatTurnDuration(durationMs)
  return (
    <div className="nce-comment-card__trace">
      <span className="nce-comment-card__trace-text">{summary.label}</span>
      {summary.count > 1 && <span className="nce-comment-card__trace-meta">{summary.count} steps</span>}
      {duration && <span className="nce-comment-card__trace-meta">{duration}</span>}
    </div>
  )
}

function PinCardHeader({ pinNumber, label, resolved, onOpenSidebar, onToggleResolve }) {
  const index = String(pinNumber).padStart(2, '0')
  return (
    <header className="nce-comment-card__header">
      <span className="nce-comment-card__title" data-testid="comment-card-title">
        <span className="nce-comment-card__index">{index}</span>
        {label && <span className="nce-comment-card__slash" aria-hidden="true">/</span>}
        {label && <span className="nce-comment-card__label">{label}</span>}
      </span>
      <div className="nce-comment-card__actions">
        <button
          type="button"
          className="nce-comment-card__icon-btn"
          data-testid="comment-card-open-sidebar"
          onClick={onOpenSidebar}
          aria-label="Open in sidebar"
          title="Open in sidebar"
        >
          <ExternalLink size={13} strokeWidth={1.85} />
        </button>
        <button
          type="button"
          className="nce-comment-card__icon-btn"
          data-testid="comment-card-resolve"
          data-resolved={resolved ? 'true' : 'false'}
          onClick={onToggleResolve}
          aria-label={resolved ? 'Reopen' : 'Resolve'}
          title={resolved ? 'Reopen' : 'Resolve'}
        >
          {resolved ? <RotateCcw size={13} strokeWidth={1.9} /> : <CircleCheck size={13} strokeWidth={1.9} />}
        </button>
      </div>
    </header>
  )
}

function PinCardMessages({ messages, busy, approval, startedAt, onAnswerApproval, needsKey, onOpenSettings, bodyRef, customHeight }) {
  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, approval, bodyRef])

  const bodyStyle = customHeight ? { height: customHeight, maxHeight: 'none' } : undefined

  return (
    <div
      className="nce-comment-card__messages"
      ref={bodyRef}
      style={bodyStyle}
      data-testid="comment-card-messages"
    >
      {needsKey && (
        <p className="nce-comment-card__notice" data-testid="comment-card-needs-key">
          Add a model key in{' '}
          <button type="button" className="nce-comment-card__link" onClick={onOpenSettings}>
            Settings
          </button>{' '}
          to reply with Em.
        </p>
      )}
      {messages.map((msg, idx) => {
        const isLive = busy && idx === messages.length - 1 && msg.role === 'assistant'
        const isWaiting = isLive && !msg.content
        const traces = msg?.traces?.length ? msg.traces : (msg?.actions || [])
        if (msg.role === 'user') {
          return (
            <div key={`user-${idx}`}>
              {idx > 0 && <div className="nce-comment-card__turn-sep" aria-hidden="true" />}
              <div
                className="nce-comment-card__msg nce-comment-card__msg--user"
                data-testid="comment-card-message-user"
              >
                <ChatMessageBody docked role="user" text={replyText(msg)} />
              </div>
            </div>
          )
        }
        return (
          <div
            key={`assistant-${idx}`}
            className="nce-comment-card__msg nce-comment-card__msg--assistant"
            data-testid="comment-card-message-assistant"
          >
            <PinCardTraces
              traces={traces}
              activity={msg.activity}
              live={isLive}
              waiting={isWaiting}
              startedAt={startedAt}
              durationMs={msg.durationMs}
            />
            <ChatMessageBody docked role="assistant" text={replyText(msg)} />
            {msg.interrupted && !isLive && (
              <p className="nce-comment-card__interrupted">{INTERRUPTED_LINE}</p>
            )}
            {approval && idx === messages.length - 1 && (
              <EmInlineApproval approval={approval} onAnswer={onAnswerApproval} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function PinCardComposer({ draft, setDraft, busy, needsKey, onSend, onStop, onClose, resizing, onStartResize }) {
  const inputRef = useRef(null)
  const showStop = busy && isBlankMessage(draft)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`
  }, [draft])

  const placeholder = needsKey
    ? 'Add a key in Settings first'
    : busy
      ? 'Em is replying…'
      : 'Reply to Em…'

  return (
    <form
      className="nce-comment-card__composer"
      onSubmit={(e) => {
        e.preventDefault()
        onSend()
      }}
    >
      <textarea
        ref={inputRef}
        className="nce-comment-card__input"
        data-testid="comment-card-input"
        aria-label="Reply to comment"
        placeholder={placeholder}
        rows={1}
        value={draft}
        disabled={needsKey}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            return
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.stopPropagation()
            if (!busy) onSend()
          }
        }}
      />
      {showStop ? (
        <button
          key="stop"
          type="button"
          className="nce-comment-card__send nce-comment-card__send--stop"
          data-testid="comment-card-stop"
          onClick={onStop}
          aria-label="Stop Em"
          title="Stop Em"
        >
          <Square size={10} strokeWidth={2.5} fill="currentColor" />
        </button>
      ) : (
        <button
          key="send"
          type="submit"
          className="nce-comment-card__send"
          data-testid="comment-card-send"
          disabled={needsKey || busy || isBlankMessage(draft)}
          aria-label="Send reply"
          title="Send (Enter)"
        >
          <ArrowUp size={13} strokeWidth={2.1} />
        </button>
      )}
      <span
        className={`nce-comment-card__grip${resizing ? ' is-resizing' : ''}`}
        data-testid="comment-card-resize"
        aria-hidden="true"
        title="Drag to resize"
        onPointerDown={onStartResize}
      >
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          <path d="M9 3 3 9" />
          <path d="M9 7 7 9" />
        </svg>
      </span>
    </form>
  )
}

export function CommentPinCard({
  boardId,
  pin,
  pinNumber,
  position,
  camera,
  viewportW,
  viewportH,
  shapesMap,
}) {
  const shell = useShell()
  const cardRef = useRef(null)
  const bodyRef = useRef(null)
  const { size, resizing, startResize } = useCardResize(cardRef, bodyRef)
  const thread = pinThreadSurfaceId(boardId, pin.id)
  const readiness = useEmReadiness()
  const pendingSend = useCommentPins((s) => (s.pendingSend?.pinId === pin.id ? s.pendingSend : null))
  const { messages, busy, approval, startedAt, settledRef, sessionStartRef, setSettled } = usePinConversation(thread)

  const [draftState, setDraftState] = useState(() => ({ thread, text: readComposerDraft(thread) }))
  const draft = draftState.thread === thread ? draftState.text : readComposerDraft(thread)
  const setDraft = (text) => {
    setDraftState({ thread, text })
    writeComposerDraft(thread, text)
  }

  // Send the first message of a freshly dropped pin once Em's readiness is known.
  useEffect(() => {
    if (readiness === 'unknown' || !pendingSend) return
    const taken = useCommentPins.getState().takePendingSend(pin.id)
    if (!taken) return
    if (readiness !== 'ready') {
      const fallback = [{ role: 'user', content: taken.text, at: Date.now() }]
      setSettled(fallback)
      writeLocalConversation(thread, fallback)
      return
    }
    sessionStartRef.current = 0
    runPinTurn({
      boardId,
      pinId: pin.id,
      text: taken.text,
      baseRows: [],
      firstInThread: true,
      hasShell: Boolean(shell),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readiness, pendingSend, pin.id, boardId, thread])

  const rawLabel = pinDisplayLabel(pin, shapesMap)
  const label = rawLabel && rawLabel !== 'this spot' ? rawLabel : ''
  const ariaLabel = label ? `Comment ${pinNumber} on ${label}` : `Comment ${pinNumber}`
  const shownMessages = useMemo(() => {
    if (messages.length) return messages
    if (pendingSend) return [{ role: 'user', content: pendingSend.text }]
    return []
  }, [messages, pendingSend])

  const measured = useMeasuredCardBox(cardRef, `${pin.id}:${size?.w || 0}:${size?.h || 0}:${shownMessages.length}`)
  const liveSize = resolveLiveCardSize(size, measured)
  const screenPinLeft = (position.x + camera.x) * camera.z
  const screenPinTop = (position.y + camera.y) * camera.z
  const cardPos = placeCommentCard({
    pinLeft: screenPinLeft,
    pinTop: screenPinTop,
    viewportW,
    viewportH,
    ...(liveSize.cardW ? { cardW: liveSize.cardW } : {}),
    ...(liveSize.cardH ? { cardH: liveSize.cardH } : {}),
  })
  const cardStyle = {
    ...cardPos,
    ...(size ? { width: size.w } : {}),
    ...(viewportH > 0 ? { maxHeight: Math.max(180, viewportH - 24) } : {}),
  }

  function handleSend() {
    const text = draft.trim()
    if (isBlankMessage(text) || readiness !== 'ready' || busy) return
    setDraft('')
    const base = settledRef.current
    if (sessionStartRef.current == null) sessionStartRef.current = base.length
    runPinTurn({
      boardId,
      pinId: pin.id,
      text,
      baseRows: base,
      firstInThread: false,
      hasShell: Boolean(shell),
    })
  }

  function handleOpenSidebar() {
    useCommentPins.getState().openInSidebar(pin.id)
    window.dispatchEvent(new CustomEvent(OPEN_EM_SIDEBAR_EVENT))
  }

  return (
    <section
      ref={cardRef}
      className="nce-comment-card"
      data-testid="comment-card"
      data-pin-id={pin.id}
      style={cardStyle}
      aria-label={ariaLabel}
      onPointerDown={stop}
      onPointerUp={stop}
      onClick={stop}
      onDoubleClick={stop}
      onWheel={stop}
    >
      <PinCardHeader
        pinNumber={pinNumber}
        label={label}
        resolved={pin.resolved}
        onOpenSidebar={handleOpenSidebar}
        onToggleResolve={() => useCommentPins.getState().resolvePin(pin.id, !pin.resolved)}
      />
      <PinCardMessages
        messages={shownMessages}
        busy={busy}
        approval={approval}
        startedAt={startedAt}
        onAnswerApproval={(approved) => answerPinApproval({ boardId, pinId: pin.id, approved })}
        needsKey={readiness === 'needs-key'}
        onOpenSettings={() => shell?.openSettings?.('em')}
        bodyRef={bodyRef}
        customHeight={size?.h || null}
      />
      <PinCardComposer
        draft={draft}
        setDraft={setDraft}
        busy={busy}
        needsKey={readiness === 'needs-key'}
        onSend={handleSend}
        onStop={() => stopPinTurn({ boardId, pinId: pin.id })}
        onClose={() => useCommentPins.getState().closeThread()}
        resizing={resizing}
        onStartResize={startResize}
      />
    </section>
  )
}
