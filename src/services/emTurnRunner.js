import { useCanvasStore } from '../canvas-engine/core/store.js'
import { useCommentPins } from '../canvas-engine/comments/commentPinsStore.js'
import { pinPosition, pinThreadId } from '../../shared/commentPins.js'
import { formatEmError } from '../pages/settingsKeys.js'
import { clearBoardAttention, noteBoardAttention } from './emBoardActivity.js'
import { isBoardOpen } from './emTurnBoard.js'
import { createTurnEventHandler } from './emTurnEvents.js'
import {
  appendDetachedWorkReply,
  beginChatTurn,
  beginThreadTurn,
  boardTask,
  endChatTurn,
  endThreadTurn,
  isChatBusy,
  isThreadBusy,
  nextTurnRowId,
  setBoardTask,
  setThreadQueue,
  setThreadTurnActivity,
  setThreadTurnApproval,
  setThreadTurnWaiting,
  threadChatTurn,
  threadRows,
  threadTurn,
  updateThreadRowById,
  updateThreadTurnRows,
} from './emTurnThreads.js'
import { appendTrace } from './museBoardAction.js'
import { modelChatHistory, writeLocalConversation } from './museConversationSession.js'
import { streamEm } from './museLocalClient.js'
import { notesForEm } from './notesPane.js'
import { createTextPacer } from './textPacer.js'

export const CONVERSATION_WRITE_THROTTLE_MS = 1000

/**
 * Throttles localStorage conversation persistence while a turn streams at 30Hz,
 * then flushes synchronously when busy drops to false, the thread switches, or on unmount.
 */
export function createThrottledConversationWriter(options = {}) {
  const write = options.write || writeLocalConversation
  const intervalMs = options.intervalMs ?? CONVERSATION_WRITE_THROTTLE_MS
  const now = options.now || (() => Date.now())
  let timer = null
  let pending = null
  let lastThread = null
  let lastWrittenAt = 0

  function clearTimer() {
    if (timer == null) return
    clearTimeout(timer)
    timer = null
  }

  function commit(thread, messages) {
    clearTimer()
    pending = null
    lastThread = thread
    lastWrittenAt = now()
    write(thread, messages)
  }

  function flush() {
    if (!pending) {
      clearTimer()
      return false
    }
    commit(pending.thread, pending.messages)
    return true
  }

  function persist(thread, messages, persistOptions = {}) {
    if (pending && pending.thread !== thread) flush()
    if (!persistOptions.busy) {
      commit(thread, messages)
      return
    }
    pending = { thread, messages }
    const elapsed = now() - lastWrittenAt
    if (lastThread !== thread || elapsed >= intervalMs) {
      commit(thread, messages)
      return
    }
    if (timer == null) {
      timer = setTimeout(flush, Math.max(0, intervalMs - elapsed))
    }
  }

  return { persist, flush }
}

export function settleTurnBoardActivity(turnSurface, { stopped, aborted }) {
  clearBoardAttention(turnSurface, 'board_wait')
  clearBoardAttention(turnSurface, 'approval')
  if (!stopped && !aborted && !isBoardOpen(turnSurface)) {
    noteBoardAttention(turnSurface, { reason: 'done' })
  }
}

export function shortWorkTitle(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return 'Working on the board'
  if (clean.length <= 42) return clean
  return `${clean.slice(0, 41).trimEnd()}…`
}

export function runningWorkSummary(work, task) {
  if (!work?.detached || task?.steps?.length) return null
  return {
    title: shortWorkTitle(work.userMessage),
    goal: work.userMessage,
    activity: work.activity,
    waitingForBoard: work.waitingForBoard,
  }
}

export function takeNextQueueItem(queue, { workBusy, chatBusy, ready }) {
  if (!ready || !queue?.length) return { next: null, lane: null, rest: queue }
  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i]
    if (item.kind === 'work_followup') {
      if (workBusy) continue
      return { next: item, lane: 'work', rest: queue.filter((_, idx) => idx !== i) }
    }
    if (chatBusy) continue
    return { next: item, lane: workBusy ? 'chat' : 'work', rest: queue.filter((_, idx) => idx !== i) }
  }
  return { next: null, lane: null, rest: queue }
}

export function buildDetachedWorkReply({ text, openingLength, traces, meta, workLabel, durationMs, errorText, at }) {
  const raw = errorText || (openingLength > 0 && text.length > openingLength ? text.slice(openingLength).trim() : text)
  return {
    role: 'assistant',
    content: raw,
    ...(traces?.length ? { traces } : {}),
    ...(workLabel ? { workLabel } : {}),
    ...(meta || {}),
    durationMs,
    at: at ?? Date.now(),
  }
}

export function stripRowId(row) {
  if (!row || !('_rowId' in row)) return row
  const { _rowId: _drop, ...clean } = row
  return clean
}

export function applyDetachedWorkPatch(turn, detachedMeta, updater) {
  const draft = {
    role: 'assistant',
    content: '',
    traces: turn.detachedTraces,
    activity: turn.activity,
    ...detachedMeta,
  }
  const next = updater(draft)
  if (Array.isArray(next.traces)) turn.detachedTraces = next.traces
  if (next.boardCheck) detachedMeta.boardCheck = next.boardCheck
  if (next.model) detachedMeta.model = next.model
  if (next.effort) detachedMeta.effort = next.effort
  if (next.effortOverride) detachedMeta.effortOverride = next.effortOverride
}

/** The pin's place right now, for Em's context line and glance (shared/commentPins.js). */
export function commentFor(pinId, firstInThread, deps = {}) {
  const getPins = deps.getPins || (() => useCommentPins.getState().pins)
  const getShapes = deps.getShapes || (() => useCanvasStore.getState().shapes)
  const pin = getPins().find((p) => p.id === pinId)
  if (!pin) return { pinId }
  const at = pinPosition(pin, getShapes())
  return { pinId, x: at.x, y: at.y, shapeId: at.live ? pin.shapeId : null, glance: firstInThread === true }
}

function enqueueWorkFollowup(turnThread, event) {
  const clean = String(event?.text || '').trim()
  if (!clean) return
  const id = event.id || nextTurnRowId('followup')
  setThreadQueue(turnThread, (prev) => (prev.some((item) => item.id === id)
    ? prev
    : [...prev, { id, text: clean, kind: 'work_followup', nod: 'Queued · runs when this finishes' }]))
}

function clearMatchingApproval(turnThread, isChat, approvalId) {
  const lane = isChat ? 'chat' : 'work'
  const target = isChat ? threadChatTurn(turnThread) : threadTurn(turnThread)
  if (target?.approval?.approvalId === approvalId) setThreadTurnApproval(turnThread, null, { lane })
}

function defaultDocumentHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/**
 * What a turn may change in the panel: task, queue, approval and board-wait
 * state live in emTurnThreads.js keyed by the turn's own board/thread, so
 * updates land cleanly even while another board is shown.
 */
export function buildTurnUi(options) {
  const {
    turnThread,
    turnSurface,
    pinId,
    isChat = false,
    isShowing,
    getPinsStore = () => useCommentPins.getState(),
    isDocumentHidden = defaultDocumentHidden,
  } = options
  return {
    showing: isShowing,
    setTask: (update) => setBoardTask(turnSurface, update),
    setQueue: (update) => setThreadQueue(turnThread, update),
    setApproval: (event) => setThreadTurnApproval(turnThread, event, { lane: isChat ? 'chat' : 'work' }),
    setBoardWaiting: (waiting) => setThreadTurnWaiting(turnThread, waiting),
    onActivity: isChat ? undefined : (line) => setThreadTurnActivity(turnThread, line),
    onWorkFollowup: (event) => enqueueWorkFollowup(turnThread, event),
    clearApproval: (approvalId) => clearMatchingApproval(turnThread, isChat, approvalId),
    onDone: (event) => {
      if (!pinId || !event?.conversationPersisted) return
      // Unread dot on the pin unless the user is looking at this thread.
      const pins = getPinsStore()
      pins.noteReply(pinId, { read: pins.activePinId === pinId && !isDocumentHidden() })
    },
  }
}

function startLaneTurn({ isChat, turnThread, text, base, startedAt, assistantRowId, controller, landing }) {
  // A landing Em speaks on her own: no row for the person (src/runtime/landing-turn.js).
  if (landing?.mode === 'own') {
    return beginThreadTurn(turnThread, {
      controller,
      startedAt,
      userMessage: text,
      assistantRowId,
      rows: [...base, { role: 'assistant', content: '', landing: true, _rowId: assistantRowId }],
    })
  }
  if (isChat) {
    return beginChatTurn(turnThread, {
      controller,
      startedAt,
      userRow: { role: 'user', content: text, at: startedAt },
      assistantRow: { role: 'assistant', content: '', _rowId: assistantRowId },
    })
  }
  return beginThreadTurn(turnThread, {
    controller,
    startedAt,
    userMessage: text,
    assistantRowId,
    rows: [
      ...base,
      { role: 'user', content: text, at: startedAt },
      { role: 'assistant', content: '', _rowId: assistantRowId },
    ],
  })
}

function buildStreamParams(ctx) {
  const {
    text,
    history,
    requestSurfaceId,
    canvasId,
    pinId,
    firstPinTurn,
    isChat,
    notes,
    signal,
    onEvent,
    buildComment,
    landing,
  } = ctx
  return {
    ...(landing ? { landing } : {}),
    message: text,
    chatHistory: history,
    surfaceId: requestSurfaceId,
    canvasId,
    ...(isChat ? { lane: 'chat' } : {}),
    ...(pinId ? { threadId: pinThreadId(pinId), comment: buildComment(pinId, isChat ? false : firstPinTurn) } : {}),
    notes,
    signal,
    onEvent,
  }
}

function handleTurnError({ error, controller, isChat, turn, pacer, state, showStopped, patchAssistant, now }) {
  pacer.flush()
  if (controller.signal.aborted) {
    showStopped(true)
  } else if (!isChat && turn.detached) {
    state.detachedError = formatEmError(error?.message)
  } else {
    patchAssistant(() => ({ role: 'assistant', content: formatEmError(error?.message), at: now() }))
  }
}

function finalizeWorkTurn(ctx) {
  const {
    turn,
    turnThread,
    turnSurface,
    text,
    events,
    detachedMeta,
    state,
    durationMs,
    ui,
    controller,
    patchAssistant,
    onSettled,
    onRefreshTask,
    now,
  } = ctx
  if (turn.detached) {
    const workLabel = boardTask(turnSurface)?.title || shortWorkTitle(text)
    appendDetachedWorkReply(turnThread, buildDetachedWorkReply({
      text: events.text(),
      openingLength: turn.openingLength,
      traces: turn.detachedTraces,
      meta: detachedMeta,
      workLabel,
      durationMs,
      errorText: state.detachedError,
      at: now(),
    }))
  } else {
    patchAssistant((row) => stripRowId({ ...row, durationMs, at: row.at || now() }))
    // A quiet landing leaves nothing in the chat.
    if (ctx.landingOwn) updateThreadTurnRows(turnThread, (prev) => prev.filter((row) => !(row.landing && !String(row.content || '').trim())))
  }
  // Shown here: the rows become the panel's before the turn leaves the
  // registry, so a queued message that runs next starts from them.
  if (ui.showing() && !isChatBusy(turnThread)) onSettled?.(turn.rows)
  endThreadTurn(turnThread, turn)
  settleTurnBoardActivity(turnSurface, { stopped: turn.stopped, aborted: controller.signal.aborted })
  if (ui.showing()) onRefreshTask?.()
}

function finalizeChatTurn({ turn, turnThread, durationMs, ui, patchAssistant, onSettled, now }) {
  patchAssistant((row) => stripRowId({ ...row, durationMs, at: row.at || now() }))
  const finalRows = endChatTurn(turnThread, turn)
  if (ui.showing() && !isThreadBusy(turnThread) && finalRows) onSettled?.(finalRows)
}

function resolveTurnDeps(deps) {
  return {
    runStream: deps.streamEm || streamEm,
    makePacer: deps.createTextPacer || createTextPacer,
    readNotesForEm: deps.notesForEm || notesForEm,
    buildComment: deps.commentFor || commentFor,
    getPinsStore: deps.getPinsStore,
    isDocumentHidden: deps.isDocumentHidden,
    now: deps.now || (() => Date.now()),
  }
}

function prepareTurnConfig(options, now) {
  const isChat = options.lane === 'chat'
  const turnThread = options.thread
  const base = isChat ? threadRows(turnThread) : (options.settledRows || [])
  const history = !isChat && options.history ? options.history : modelChatHistory(base)
  return {
    isChat,
    turnThread,
    turnSurface: options.surface,
    base,
    history,
    firstPinTurn: Boolean(options.firstInThread) || (options.pinId != null && !history.length),
    startedAt: now(),
    assistantRowId: nextTurnRowId(isChat ? 'chat' : 'work'),
  }
}

/**
 * Unified Work-Lane and Chat-Lane turn runner for EmPanel.
 */
export async function runEmTurn(options) {
  const deps = resolveTurnDeps(options.deps || {})
  const cfg = prepareTurnConfig(options, deps.now)
  options.onSessionStart?.(cfg.base.length)
  if (!cfg.isChat) options.onClearDoneTask?.()

  const controller = new AbortController()
  const turn = startLaneTurn({ ...cfg, text: options.text, controller, landing: options.landing })
  const notes = options.hasShell ? deps.readNotesForEm() : null
  const detachedMeta = {}
  const state = { detachedError: '' }
  let pacer = null

  const patchAssistant = (updater) => {
    if (!cfg.isChat && turn.detached) {
      applyDetachedWorkPatch(turn, detachedMeta, updater)
      return
    }
    updateThreadRowById(cfg.turnThread, cfg.assistantRowId, (row) => updater({
      ...row,
      role: 'assistant',
      content: row.content || pacer.shownText(),
    }))
  }

  pacer = deps.makePacer({
    onText: (shown) => {
      if (cfg.isChat || !turn.detached) patchAssistant((row) => ({ ...row, content: shown }))
    },
  })
  turn.flushPacer = () => pacer.flush()

  const showStopped = (stopped) => {
    if (!stopped) return
    pacer.flush()
    patchAssistant((row) => ({ ...row, traces: appendTrace(row.traces || row.actions, 'Stopped'), activity: undefined }))
  }
  controller.signal.addEventListener('abort', () => pacer.flush(), { once: true })

  const ui = buildTurnUi({
    turnThread: cfg.turnThread,
    turnSurface: cfg.turnSurface,
    pinId: options.pinId,
    isChat: cfg.isChat,
    isShowing: options.isShowing,
    getPinsStore: deps.getPinsStore,
    isDocumentHidden: deps.isDocumentHidden,
  })
  const events = createTurnEventHandler({
    rows: (updater) => updateThreadTurnRows(cfg.turnThread, updater),
    patchAssistant,
    pacer,
    ui,
  })

  let endedAt = null
  try {
    await deps.runStream(buildStreamParams({
      text: options.text,
      history: cfg.history,
      requestSurfaceId: options.requestSurfaceId,
      canvasId: options.canvasId,
      pinId: options.pinId,
      firstPinTurn: cfg.firstPinTurn,
      isChat: cfg.isChat,
      notes,
      signal: controller.signal,
      onEvent: events.onEvent,
      buildComment: deps.buildComment,
      landing: options.landing || null,
    }))
    endedAt = deps.now()
    if (!cfg.isChat) turn.streamDone = true
    showStopped(turn.stopped)
    if (!cfg.isChat && turn.detached) pacer.flush()
    else await pacer.drain()
  } catch (error) {
    handleTurnError({ error, controller, isChat: cfg.isChat, turn, pacer, state, showStopped, patchAssistant, now: deps.now })
  } finally {
    const durationMs = (endedAt ?? deps.now()) - cfg.startedAt
    if (cfg.isChat) {
      finalizeChatTurn({ turn, turnThread: cfg.turnThread, durationMs, ui, patchAssistant, onSettled: options.onSettled, now: deps.now })
    } else {
      finalizeWorkTurn({
        turn,
        turnThread: cfg.turnThread,
        turnSurface: cfg.turnSurface,
        text: options.text,
        events,
        detachedMeta,
        state,
        durationMs,
        ui,
        controller,
        patchAssistant,
        onSettled: options.onSettled,
        onRefreshTask: options.onRefreshTask,
        now: deps.now,
        landingOwn: options.landing?.mode === 'own',
      })
    }
  }
}
