import { create } from 'zustand'
import { DEFAULT_REALTIME_MODEL, shouldRequestVoiceToolFollowUp, voiceWorkRecordLabel } from '../../shared/voiceModels.js'
import { estimateRealtimeUsageUsd } from '../../shared/voiceCost.js'
import { cancel as cancelDictation, useDictation } from '../dictation/controller.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { applyWorkspaceView, describeAppLocation, getAppNavigator } from './appNavigator.js'
import { whenBoardOpen } from './emTurnBoard.js'
import { closeAllActiveVoiceTransports, openVoiceWebRtcTransport, voiceMicErrorMessage } from './emVoiceAudio.js'
import { startVoiceContextSync } from './emVoiceContextSync.js'
import { executeVoiceTool } from './emVoiceTools.js'
import { modelChatHistory, readLocalConversation, writeLocalConversation } from './museConversationSession.js'
import { answerApproval, collectCanvasContext, stopEmTurn, streamEm } from './museLocalClient.js'
import { notesForEm } from './notesPane.js'

const CAMERA_FOLLOW_KEY = 'a6:em-voice-camera-follow'
const CAPTIONS_KEY = 'a6:em-voice-captions'
const DEFAULT_IDLE_PAUSE_MS = 5 * 60_000
const DEFAULT_SESSION_ROLLOVER_MS = 55 * 60_000
const ECHO_LEVEL_THRESHOLD = 0.2
const ECHO_HIT_THRESHOLD = 3
const QUICK_EDIT_SILENT_WINDOW_MS = 15000
const SLOW_WORK_NOTE_MS = 12000
const SLOW_WORK_REPEAT_MS = 30000
const MAX_SLOW_WORK_TICKS = 5
const MAX_WORK_OUTPUTS = 6
const DEFAULT_WORK_SUMMARY_CHARS = 600
const RESEARCH_WORK_SUMMARY_CHARS = 1600

function readStoredBool(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch { /* ignore */ }
  return fallback
}

function writeStoredBool(key, value) {
  try { localStorage.setItem(key, String(Boolean(value))) } catch { /* ignore */ }
}

const INITIAL_STATE = {
  phase: 'idle',
  muted: false,
  idlePaused: false,
  cameraFollow: readStoredBool(CAMERA_FOLLOW_KEY, true),
  captionsOpen: readStoredBool(CAPTIONS_KEY, true),
  surfaceId: '',
  canvasId: '',
  locationKind: 'desk',
  pathname: '/',
  model: '',
  voice: '',
  userLevel: 0,
  emLevel: 0,
  liveUserText: '',
  liveEmText: '',
  lastCaption: null,
  sessionTurns: [],
  sessionStartedAt: 0,
  sessionCostUsd: 0,
  sessionLimitWarning: false,
  echoWarning: false,
  toolActivity: '',
  boardWork: null,
  summary: null,
  error: '',
  errorCode: '',
}

export const useEmVoice = create(() => ({ ...INITIAL_STATE }))

const get = () => useEmVoice.getState()
const set = (patch) => useEmVoice.setState(patch)

const TOOL_LABELS = Object.freeze({
  focus_on_items: 'Focusing the view…',
  adjust_view: 'Adjusting the view…',
  highlight_items: 'Pointing to the board…',
  tour_items: 'Walking through the board…',
  set_canvas_layout: 'Adjusting layout…',
  find_places: 'Looking across A6…',
  go_to: 'Opening…',
  read_board_items: 'Reading the board…',
  look_at_board: 'Looking at the board…',
  work_on_board: 'Working on the board…',
  answer_board_approval: 'Applying board confirmation…',
  stop_board_work: 'Stopping board work…',
})

const MIC_ERROR_NAMES = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'NotFoundError',
  'DevicesNotFoundError',
  'NotReadableError',
  'TrackStartError',
  'AbortError',
  'OverconstrainedError',
  'SecurityError',
])

let activeSession = null
let activeBoardWork = null
let summarySeq = 0
let shellControls = { setEmOpen: null, setSidebarVisible: null, openSettings: null, isEmOpen: null }

function isCurrentWork(controller) {
  return Boolean(activeBoardWork && activeBoardWork.controller === controller)
}

function liveWorkSession(controller) {
  if (!isCurrentWork(controller)) return null
  const session = activeBoardWork.session
  return session && !session.closed ? session : null
}

function detachBoardWorkFromSession(session) {
  if (!activeBoardWork || activeBoardWork.session !== session) return
  clearTimeout(activeBoardWork.state?.slowTimer)
  activeBoardWork.state.slowTimer = null
  activeBoardWork.session = null
}

function attachRunningWorkToSession(session) {
  if (!activeBoardWork || activeBoardWork.controller.signal.aborted) return false
  activeBoardWork.session = session
  return true
}

function notifyAdoptedBoardWork(session) {
  const work = activeBoardWork
  if (!work || work.session !== session || work.controller.signal.aborted || session.closed) return
  if (work.state.adoptedNotifiedFor === session) return
  const state = work.state
  state.inBackground = true
  const elapsedSec = Math.max(1, Math.round((Date.now() - state.startedAt) / 1000))
  const label = compactWorkSummary(state.instruction).slice(0, 90)
  const sent = sendContextNote(
    session,
    `[BOARD WORK IN PROGRESS] "${label}" is still running on board "${state.originSurfaceId}" (${elapsedSec}s elapsed; ${state.lastActivity}). It has NOT landed yet.`,
  )
  if (sent) state.adoptedNotifiedFor = session
}

export function setVoiceShellControls(controls = {}) {
  shellControls = {
    setEmOpen: controls.setEmOpen || null,
    setSidebarVisible: controls.setSidebarVisible || null,
    openSettings: controls.openSettings || null,
    isEmOpen: controls.isEmOpen || null,
  }
}

export function openVoiceSettings(target = 'em.openaiKey') {
  shellControls.openSettings?.(target)
}

function editorFromWindow() {
  return typeof window !== 'undefined' ? window.__NCE_EDITOR__ || null : null
}

function visibleTurns(turns) {
  return (turns || []).filter((t) => t && t.text && t.text.trim())
}

function syncTurnsState(session) {
  if (session.closed) return
  set({ sessionTurns: visibleTurns(session.turns) })
}

function ensureUserTurnSlot(session, itemId) {
  if (!itemId) return null
  const existing = session.turns.find((t) => t.role === 'user' && t.itemId === itemId)
  if (existing) return existing
  const slot = { id: `u:${itemId}`, itemId, role: 'user', text: '', at: Date.now() }
  session.turns.push(slot)
  return slot
}

function setUserTurnText(session, itemId, text) {
  const clean = String(text || '').trim()
  if (!clean) return
  const slot = itemId ? ensureUserTurnSlot(session, itemId) : null
  if (slot) {
    slot.text = clean
  } else {
    session.turns.push({ id: `u:${Date.now()}:${session.turns.length}`, itemId: '', role: 'user', text: clean, at: Date.now() })
  }
  syncTurnsState(session)
}

function findAssistantTurn(turns, itemId, responseId) {
  if (itemId) {
    const byItem = turns.find((t) => t.role === 'assistant' && t.itemId === itemId)
    if (byItem) return byItem
    return responseId ? turns.find((t) => t.role === 'assistant' && !t.itemId && t.responseId === responseId) : null
  }
  return responseId ? turns.find((t) => t.role === 'assistant' && t.responseId === responseId) : null
}

function recordAssistantTurn(session, { itemId = '', responseId = '', text = '', interrupted = false }) {
  const clean = String(text || '').trim()
  if (!clean) return
  const key = itemId || responseId
  const existing = findAssistantTurn(session.turns, itemId, responseId)
  if (existing) {
    if (itemId && !existing.itemId) existing.itemId = itemId
    existing.text = clean
    existing.interrupted = existing.interrupted || interrupted
  } else {
    session.turns.push({
      id: `a:${key || `${Date.now()}:${session.turns.length}`}`,
      itemId,
      responseId,
      role: 'assistant',
      text: clean,
      at: Date.now(),
      interrupted,
    })
  }
  syncTurnsState(session)
}

function markResponseTurnInterrupted(session, responseId) {
  if (!responseId) return
  for (let i = session.turns.length - 1; i >= 0; i -= 1) {
    const turn = session.turns[i]
    if (turn.role === 'assistant' && turn.responseId === responseId) {
      turn.interrupted = true
      syncTurnsState(session)
      set({ lastCaption: { role: 'assistant', text: turn.text, interrupted: true } })
      return
    }
  }
}

function commitInterruptedEmTurn(session, responseId = session.activeResponseId) {
  const spoken = String(get().liveEmText || '').trim()
  if (responseId) session.interruptedResponseIds.add(responseId)
  if (!spoken) {
    markResponseTurnInterrupted(session, responseId)
    return
  }
  recordAssistantTurn(session, { responseId, text: spoken, interrupted: true })
  set({ liveEmText: '', lastCaption: { role: 'assistant', text: spoken, interrupted: true } })
}

function resetIdleTimer(session) {
  clearTimeout(session.idleTimer)
  if (session.closed) return
  const ms = Number.isFinite(session.deps?.idlePauseMs) ? session.deps.idlePauseMs : DEFAULT_IDLE_PAUSE_MS
  if (!(ms > 0)) return
  session.idleTimer = setTimeout(() => {
    if (session.closed || activeSession !== session) return
    if (get().muted || activeBoardWork || session.audioPlaying || session.responseActive) {
      resetIdleTimer(session)
      return
    }
    session.transport?.setMuted(true)
    set({ muted: true, idlePaused: true, userLevel: 0 })
  }, ms)
}

function startRolloverTimer(session) {
  clearTimeout(session.rolloverTimer)
  const ms = Number.isFinite(session.deps?.sessionRolloverMs) ? session.deps.sessionRolloverMs : DEFAULT_SESSION_ROLLOVER_MS
  if (!(ms > 0)) return
  session.rolloverTimer = setTimeout(() => {
    if (!session.closed && activeSession === session) {
      set({ sessionLimitWarning: true })
    }
  }, ms)
}

function canRespondToContext(session) {
  return Boolean(
    session
    && !session.closed
    && !session.responseActive
    && !session.audioPlaying
    && !session.userSpeaking
    && session.activeTools === 0,
  )
}

function sendContextNote(session, text, { respond = false } = {}) {
  if (!session || session.closed || !text) return false
  const ok = session.transport?.send({
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'system',
      content: [{ type: 'input_text', text }],
    },
  })
  if (ok && respond) {
    if (canRespondToContext(session)) {
      session.pendingContextResponse = false
      session.transport?.send({ type: 'response.create' })
    } else {
      session.pendingContextResponse = true
    }
  }
  return Boolean(ok)
}

function nextImageItemId(session) {
  session.imageSeq += 1
  return `vimg_${Date.now().toString(36)}_${session.imageSeq}`
}

function sendBoardImage(session, dataUrl, caption) {
  if (!session || session.closed || !dataUrl) return false
  if (session.lastBoardImageItemId) {
    session.transport?.send({ type: 'conversation.item.delete', item_id: session.lastBoardImageItemId })
    session.lastBoardImageItemId = ''
  }
  const itemId = nextImageItemId(session)
  const ok = session.transport?.send({
    type: 'conversation.item.create',
    item: {
      id: itemId,
      type: 'message',
      role: 'user',
      content: [
        ...(caption ? [{ type: 'input_text', text: caption }] : []),
        { type: 'input_image', image_url: dataUrl },
      ],
    },
  })
  if (ok) session.lastBoardImageItemId = itemId
  return Boolean(ok)
}

function applyCanvasLayout(view) {
  const registered = getAppNavigator()
  const merged = {
    navigate: registered.navigate,
    openSettings: shellControls.openSettings || registered.openSettings,
    closeSettings: registered.closeSettings,
    openSwitcher: registered.openSwitcher,
    closeSwitcher: registered.closeSwitcher,
    setEmOpen: shellControls.setEmOpen || registered.setEmOpen,
    setSidebarVisible: shellControls.setSidebarVisible || registered.setSidebarVisible,
  }
  return applyWorkspaceView(view, merged)
}

function approvalBoardSuffix(board) {
  if (!board?.title && !board?.id) return ''
  return ` (on board "${board.title || board.id}")`
}

function recordVoiceApprovalRequest(controller, event, state) {
  const board = event.board && typeof event.board === 'object'
    ? { id: event.board.id || '', title: event.board.title || '' }
    : null
  const approval = {
    approvalId: event.approvalId,
    description: event.description || 'Confirm this board change?',
    count: event.count || 0,
    ...(board ? { board } : {}),
  }
  state.approval = approval
  set({ boardWork: { ...get().boardWork, approval, activity: approval.description } })
  const session = liveWorkSession(controller)
  if (!session) return
  sendContextNote(
    session,
    `[APPROVAL NEEDED]${approvalBoardSuffix(board)} ${approval.description} Ask the user aloud if they want to apply this, then call answer_board_approval.`,
    { respond: true },
  )
}

function applyDoneEvent(event, state) {
  if (event.stopped) state.stopped = true
  if (Array.isArray(event.toolsUsed)) state.toolsUsed = event.toolsUsed
  if (typeof event.landedEdit === 'boolean') state.landedEdit = event.landedEdit
  if (typeof event.conversationPersisted === 'boolean') state.conversationPersisted = event.conversationPersisted
  return true
}

function applySimpleStreamEvent(event, state) {
  if (event.type === 'content' && event.content) {
    state.reply += event.content
    state.roundReply += event.content
    return true
  }
  if (event.type === 'content_set') {
    const next = String(event.content || '')
    state.reply = next
    state.roundReply = next
    return true
  }
  if (event.type === 'done') return applyDoneEvent(event, state)
  if (event.type === 'error' && event.message) { state.error = event.message; return true }
  return false
}

function handleBoardStreamEvent(controller, event, state) {
  if (!isCurrentWork(controller)) return
  if (applySimpleStreamEvent(event, state)) return
  if (event.type === 'action_request') {
    state.roundReply = ''
    return
  }
  if (event.type === 'thinking' && event.text) {
    state.roundReply = ''
    state.lastActivity = event.text
    set({ boardWork: { ...get().boardWork, activity: event.text } })
    return
  }
  if (event.type === 'approval_request') {
    recordVoiceApprovalRequest(controller, event, state)
    return
  }
  if (event.type === 'approval_settled') {
    state.approval = null
    if (get().boardWork) set({ boardWork: { ...get().boardWork, approval: null } })
  }
}

function clearActiveWorkHandle(controller, workState) {
  clearTimeout(workState?.slowTimer)
  if (isCurrentWork(controller)) {
    activeBoardWork = null
  }
}

function compactWorkSummary(text, maxChars = DEFAULT_WORK_SUMMARY_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean
}

function getBoardWorkStatus() {
  if (!activeBoardWork?.state) return null
  const w = activeBoardWork.state
  return {
    running: true,
    kind: w.kind,
    elapsedSec: Math.max(0, Math.round((Date.now() - w.startedAt) / 1000)),
    activity: w.lastActivity,
    boardSurfaceId: w.originSurfaceId,
  }
}

function shouldSpeakBoardWorkCompletion(workState) {
  if (workState.error || workState.stopped) return true
  if (/\blocked\b/i.test(String(workState.roundReply || workState.reply || ''))) return true
  if (workState.landedEdit === false) return true
  return !(workState.kind === 'quick_edit' && Date.now() - workState.startedAt < QUICK_EDIT_SILENT_WINDOW_MS)
}

function shouldRequestToolFollowUp(name, result, session) {
  return shouldRequestVoiceToolFollowUp(name, result, Boolean(session.turnHadSpeech))
}

function boardLabelSuffix(workState, session) {
  return workState.originSurfaceId && workState.originSurfaceId !== session.surfaceId
    ? ` on board "${workState.originSurfaceId}"`
    : ''
}

function formatWorkDoneTag(workState, scope) {
  if (workState.landedEdit === true) return `BOARD WORK DONE${scope} — LANDED ON BOARD, FINISHED, NOTHING RUNNING NOW`
  if (workState.landedEdit === false) return `BOARD WORK DONE${scope} — TEXT ONLY (NO BOARD CHANGES MADE), FINISHED, NOTHING RUNNING NOW`
  return `BOARD WORK DONE${scope} — FINISHED, NOTHING RUNNING NOW`
}

function recordSessionWorkOutput(session, workState, finalReply) {
  if (!session || workState.error || workState.stopped || !finalReply) return
  const entry = {
    instruction: compactWorkSummary(workState.instruction, 240),
    kind: workState.kind,
    landedEdit: workState.landedEdit,
    toolsUsed: Array.isArray(workState.toolsUsed) ? workState.toolsUsed : [],
    elapsedMs: Math.max(0, Date.now() - workState.startedAt),
    reply: compactWorkSummary(finalReply, 1200),
    at: Date.now(),
  }
  session.workOutputs = [...(session.workOutputs || []), entry].slice(-MAX_WORK_OUTPUTS)
}

function readDurableBoardHistory(surfaceId) {
  return modelChatHistory(readLocalConversation(surfaceId))
}

function buildVoiceCallContext(session) {
  const turns = visibleTurns(session?.turns).slice(-10).map(({ role, text }) => ({ role, text }))
  const workOutputs = (session?.workOutputs || []).slice(-2)
  return turns.length || workOutputs.length ? { turns, workOutputs } : null
}

function syncPersistedVoiceWorkToThread(workState, finalReply) {
  if (workState?.conversationPersisted !== true || !workState.originSurfaceId || !finalReply) return
  const surfaceId = workState.originSurfaceId
  const existing = readLocalConversation(surfaceId).filter((row) => row?.meetGreet !== true && row?.greeting !== true)
  const next = [
    ...existing,
    {
      role: 'assistant',
      content: finalReply,
      at: Date.now(),
      fromVoice: true,
      workLabel: voiceWorkRecordLabel(workState.kind),
    },
  ]
  writeLocalConversation(surfaceId, next)
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('a6:em-conversation-updated', { detail: { surfaceId } }))
  }
}

function scheduleSlowWorkTimer(controller, workState, delayMs) {
  clearTimeout(workState.slowTimer)
  if (workState.slowTicks >= MAX_SLOW_WORK_TICKS) {
    workState.slowTimer = null
    return
  }
  workState.slowTimer = setTimeout(() => {
    workState.slowTimer = null
    const live = liveWorkSession(controller)
    if (!live) return
    workState.slowTicks += 1
    const elapsedSec = Math.max(1, Math.round((Date.now() - workState.startedAt) / 1000))
    const label = compactWorkSummary(workState.instruction, 90)
    sendContextNote(
      live,
      `[BOARD WORK STILL RUNNING] Still working on "${label}" (${elapsedSec}s elapsed; ${workState.lastActivity}). It has NOT landed on the board yet.`,
    )
    scheduleSlowWorkTimer(controller, workState, Math.max(Number(delayMs) || 0, SLOW_WORK_REPEAT_MS))
  }, delayMs)
}

function resolveWorkRawSummary(workState, finalReply) {
  if (workState.error) return workState.error
  if (workState.stopped) return 'Stopped before finishing.'
  return finalReply || 'Completed without board changes.'
}

function buildWorkCompletionNote(workState, session, summary) {
  const scope = boardLabelSuffix(workState, session)
  if (workState.error || workState.stopped) return `[BOARD WORK ISSUE${scope}] ${summary}`
  return `[${formatWorkDoneTag(workState, scope)}] ${summary} (Your board work is finished and nothing is running now. Own what you put down or found in first person ("I added…", "I pulled…") in 1–2 short, matter-of-fact sentences — include the core takeaway or any gap plainly. Never speak like an outside observer of what dropped on the board, and NEVER say it is still running. If the person clarifies or asks to continue, call work_on_board again.)`
}

function finishBoardWorkSuccess(controller, workState) {
  const isCurrent = isCurrentWork(controller)
  const session = liveWorkSession(controller)
  const finalReply = workState.roundReply.trim() || workState.reply.trim()
  const raw = resolveWorkRawSummary(workState, finalReply)
  const maxChars = workState.landedEdit === false || workState.kind === 'research'
    ? RESEARCH_WORK_SUMMARY_CHARS
    : DEFAULT_WORK_SUMMARY_CHARS
  const summary = compactWorkSummary(raw, maxChars)
  recordSessionWorkOutput(session, workState, finalReply)
  syncPersistedVoiceWorkToThread(workState, finalReply)
  clearActiveWorkHandle(controller, workState)
  if (isCurrent) {
    set({ boardWork: null })
    if (session && workState.inBackground) {
      sendContextNote(session, buildWorkCompletionNote(workState, session, summary), { respond: shouldSpeakBoardWorkCompletion(workState) })
    }
  }
  return { ok: !workState.error && !workState.stopped, stopped: Boolean(workState.stopped), landedEdit: workState.landedEdit, toolsUsed: workState.toolsUsed, summary: raw }
}

function finishBoardWorkError(controller, workState, err) {
  const isCurrent = isCurrentWork(controller)
  const session = liveWorkSession(controller)
  clearActiveWorkHandle(controller, workState)
  const aborted = controller.signal.aborted
  const summary = aborted ? 'Board work stopped.' : compactWorkSummary(err?.message || 'Board work failed.')
  if (isCurrent) {
    set({ boardWork: null })
    if (session && !aborted && workState.inBackground) {
      const scope = boardLabelSuffix(workState, session)
      sendContextNote(session, `[BOARD WORK ISSUE${scope}] ${summary}`, { respond: true })
    }
  }
  return { ok: false, stopped: aborted, summary }
}

function startBoardWorkForVoice(session, instruction, { kind = 'build' } = {}) {
  if (!session || session.closed) return Promise.resolve({ ok: false, error: 'Voice session closed' })
  if (!session.surfaceId) return Promise.resolve({ ok: false, error: 'Open a board before editing items.' })
  activeBoardWork?.controller?.abort()
  clearTimeout(activeBoardWork?.state?.slowTimer)
  const controller = new AbortController()
  const surfaceId = session.surfaceId
  const canvasId = session.canvasId
  const slowMs = Number.isFinite(session.deps?.slowWorkMs) ? session.deps.slowWorkMs : SLOW_WORK_NOTE_MS
  const workState = {
    instruction,
    reply: '',
    roundReply: '',
    lastActivity: 'Working on the board…',
    error: '',
    stopped: false,
    toolsUsed: [],
    landedEdit: null,
    conversationPersisted: false,
    approval: null,
    inBackground: false,
    kind,
    originSurfaceId: surfaceId,
    startedAt: Date.now(),
    slowTimer: null,
    slowTicks: 0,
  }
  scheduleSlowWorkTimer(controller, workState, slowMs)
  activeBoardWork = { controller, state: workState, session }
  set({ boardWork: { surfaceId, instruction, activity: workState.lastActivity, approval: null } })

  const runStream = session.deps.streamEm || streamEm
  const readNotes = session.deps.notesForEm || notesForEm
  const history = readDurableBoardHistory(surfaceId)
  const voiceContext = buildVoiceCallContext(session)
  return runStream({
    message: instruction,
    chatHistory: history,
    surfaceId,
    canvasId,
    notes: readNotes(),
    voiceWork: true,
    voiceWorkKind: kind,
    ...(voiceContext ? { voiceContext } : {}),
    signal: controller.signal,
    onEvent: (ev) => handleBoardStreamEvent(controller, ev, workState),
  })
    .then(() => finishBoardWorkSuccess(controller, workState))
    .catch((err) => finishBoardWorkError(controller, workState, err))
}

function clearApprovalIfMatching(approvalId) {
  const latest = get().boardWork
  if (latest?.approval?.approvalId === approvalId) {
    set({ boardWork: { ...latest, approval: null } })
  }
}

export async function answerPendingVoiceApproval(approved) {
  const current = get().boardWork?.approval
  if (!current?.approvalId) return { ok: false, error: 'No pending board approval right now.' }
  const answer = activeSession?.deps?.answerApproval || answerApproval
  const flag = Boolean(approved)
  try {
    const res = await answer(current.approvalId, flag)
    if (res === false || res?.ok === false) {
      return { ok: false, error: res?.error || 'Could not apply board confirmation.' }
    }
    clearApprovalIfMatching(current.approvalId)
    return { ok: true, approved: flag }
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not apply board confirmation.' }
  }
}

function resolveStopWorkTarget(work, session) {
  return work?.state?.originSurfaceId || get().boardWork?.surfaceId || session?.surfaceId || ''
}

function resolveStopTurnApi(work, session) {
  return work?.session?.deps?.stopEmTurn || session?.deps?.stopEmTurn || stopEmTurn
}

/** Explicitly abort any in-flight voice board work or research task on its origin board. */
export function stopVoiceBoardWork(session = activeSession) {
  const work = activeBoardWork
  if (!work && !get().boardWork) return false
  const targetSurface = resolveStopWorkTarget(work, session)
  clearTimeout(work?.state?.slowTimer)
  activeBoardWork = null
  work?.controller?.abort()
  Promise.resolve(resolveStopTurnApi(work, session)(targetSurface)).catch(() => {})
  set({ boardWork: null })
  return true
}

function sendFollowUpResponse(session) {
  const sent = Boolean(session.transport?.send({ type: 'response.create' }))
  if (sent) set({ phase: 'thinking' })
  return sent
}

function flushPendingResponses(session) {
  if (!canRespondToContext(session)) return false
  if (session.pendingToolResponse) {
    session.pendingToolResponse = false
    session.pendingContextResponse = false
    return sendFollowUpResponse(session)
  }
  if (session.pendingContextResponse) {
    session.pendingContextResponse = false
    return sendFollowUpResponse(session)
  }
  return false
}

function safeParseToolArgs(raw) {
  if (raw == null || raw === '') return { ok: true, args: {} }
  if (typeof raw === 'object') return { ok: true, args: raw }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Tool arguments must be a JSON object.' }
    }
    return { ok: true, args: parsed }
  } catch {
    return { ok: false, error: 'Malformed JSON tool arguments.' }
  }
}

function buildVoiceToolContext(session) {
  return {
    surfaceId: session.surfaceId,
    canvasId: session.canvasId,
    editor: session.deps.getEditor?.() || editorFromWindow(),
    fetchImpl: session.deps.fetch || globalThis.fetch,
    waitForBoard: session.deps.whenBoardOpen || whenBoardOpen,
    cameraFollow: get().cameraFollow,
    noteEmCameraMove: (ms) => session.contextSync?.suppressCameraFor(ms),
    sendImage: (dataUrl, caption) => sendBoardImage(session, dataUrl, caption),
    startBoardWork: (instruction, opts) => startBoardWorkForVoice(session, instruction, opts),
    onBoardWorkBackground: () => { if (activeBoardWork?.state) activeBoardWork.state.inBackground = true },
    getBoardWorkStatus: () => getBoardWorkStatus(),
    answerBoardApproval: (approved) => answerPendingVoiceApproval(approved),
    stopBoardWork: () => stopVoiceBoardWork(session),
    setCanvasLayout: applyCanvasLayout,
    ...(session.deps.toolOverrides || {}),
  }
}

function bufferToolCall(session, event) {
  if (!session || session.closed) return
  const responseId = event?.response_id || session.activeResponseId || '__anon'
  const call = {
    callId: String(event?.call_id || ''),
    name: String(event?.name || ''),
    rawArgs: event?.arguments,
    responseId,
  }
  const list = session.pendingCallsByResponse.get(responseId) || []
  list.push(call)
  session.pendingCallsByResponse.set(responseId, list)
}

async function runSingleBufferedToolCall(session, call) {
  if (session.closed) return
  const parsed = safeParseToolArgs(call.rawArgs)
  const result = parsed.ok
    ? await executeVoiceTool({ name: call.name, args: parsed.args, context: buildVoiceToolContext(session) })
    : { ok: false, error: parsed.error }
  if (session.closed) return
  session.transport?.send({
    type: 'conversation.item.create',
    item: { type: 'function_call_output', call_id: call.callId, output: JSON.stringify(result) },
  })
  if (shouldRequestToolFollowUp(call.name, result, session)) {
    session.pendingToolResponse = true
  }
}

async function executeBufferedToolCalls(session, calls) {
  if (!session || session.closed || !calls.length) return
  resetIdleTimer(session)
  session.activeTools += calls.length
  set({ toolActivity: TOOL_LABELS[calls[0].name] || 'Working…' })
  try {
    for (const call of calls) {
      if (session.closed) break
      set({ toolActivity: TOOL_LABELS[call.name] || 'Working…' })
      await runSingleBufferedToolCall(session, call)
    }
  } finally {
    session.activeTools = Math.max(0, session.activeTools - calls.length)
    if (!session.closed && session.activeTools === 0) set({ toolActivity: '' })
  }
  if (!flushPendingResponses(session)) maybeEnterListening(session)
}

function isStaleResponse(session, event) {
  const id = event?.response_id || event?.response?.id || ''
  if (!id) return false
  if (session.activeResponseId && id !== session.activeResponseId) return true
  return session.interruptedResponseIds.has(id)
}

function finalizeUserTranscript(session, event) {
  const itemId = event?.item_id || ''
  if (itemId && session.seenItems.has(`user:${itemId}`)) return
  const text = String(event?.transcript || get().liveUserText || '').trim()
  if (!text) {
    set({ liveUserText: '' })
    return
  }
  if (itemId) session.seenItems.add(`user:${itemId}`)
  resetIdleTimer(session)
  setUserTurnText(session, itemId, text)
  set({ liveUserText: '', lastCaption: { role: 'user', text } })
}

function finalizeEmTranscript(session, event) {
  if (isStaleResponse(session, event)) return
  const itemId = event?.item_id || ''
  const responseId = event?.response_id || session.activeResponseId || ''
  if (itemId && session.seenItems.has(`em:${itemId}`)) return
  const text = String(event?.transcript || get().liveEmText || '').trim()
  if (!text) {
    set({ liveEmText: '' })
    return
  }
  if (itemId) session.seenItems.add(`em:${itemId}`)
  session.turnHadSpeech = true
  recordAssistantTurn(session, { itemId, responseId, text, interrupted: false })
  set({ liveEmText: '', lastCaption: { role: 'assistant', text } })
}

function maybeEnterListening(session) {
  if (!session.closed && !session.audioPlaying && !session.responseActive && session.activeTools === 0 && get().phase !== 'idle') {
    set({ phase: 'listening' })
    return true
  }
  return false
}

function handleAudioOutputStopped(session, event) {
  const eventResp = event?.response_id || ''
  const expected = session.audioResponseId || session.activeResponseId || ''
  if (eventResp && expected && eventResp !== expected) return
  session.audioPlaying = false
  session.audioResponseId = ''
  if (flushPendingResponses(session)) return
  if (!maybeEnterListening(session) && get().phase === 'speaking') set({ phase: 'thinking' })
}

function handleAudioOutputCleared(session, event) {
  const eventResp = event?.response_id || ''
  const expected = session.audioResponseId || session.activeResponseId || ''
  if (eventResp && expected && eventResp !== expected) return
  commitInterruptedEmTurn(session, eventResp || expected)
  handleAudioOutputStopped(session, event)
}

function handleEmDelta(session, event) {
  if (isStaleResponse(session, event)) return
  const delta = String(event?.delta || '')
  if (!delta) return
  session.turnHadSpeech = true
  const next = `${get().liveEmText}${delta}`
  set({ liveEmText: next, lastCaption: { role: 'assistant', text: next } })
}

function recordResponseUsage(session, usage) {
  if (!usage) return
  const model = get().model || session.model || DEFAULT_REALTIME_MODEL
  session.costUsd += estimateRealtimeUsageUsd(usage, model)
  set({ sessionCostUsd: session.costUsd })
}

function surfaceFailedResponse(event) {
  const detail = event?.response?.status_details?.error
  const message = String(detail?.message || 'Em could not answer just now — try again.')
  set({ error: message, errorCode: detail?.code || 'response_failed' })
}

function takeBufferedCalls(session, responseId) {
  const key = responseId || '__anon'
  const calls = session.pendingCallsByResponse.get(key) || []
  session.pendingCallsByResponse.delete(key)
  return calls
}

function isStaleResponseId(session, responseId) {
  return Boolean(responseId && session.activeResponseId && responseId !== session.activeResponseId)
}

function applyResponseDoneOutcome(session, event, { responseId, status, calls }) {
  if (status === 'failed') {
    surfaceFailedResponse(event)
    session.pendingToolResponse = false
    return false
  }
  if (status !== 'completed' || isStaleResponse(session, event)) {
    session.pendingToolResponse = false
    if (status === 'cancelled') commitInterruptedEmTurn(session, responseId)
    return false
  }
  if (calls.length) {
    executeBufferedToolCalls(session, calls)
    return true
  }
  return false
}

function handleResponseDone(session, event) {
  const response = event?.response
  const responseId = response?.id || ''
  const status = response?.status || 'completed'
  recordResponseUsage(session, response?.usage)
  const calls = takeBufferedCalls(session, responseId)
  if (isStaleResponseId(session, responseId)) return
  session.responseActive = false
  if (applyResponseDoneOutcome(session, event, { responseId, status, calls })) return
  if (!flushPendingResponses(session)) maybeEnterListening(session)
}

function handleSpeechStarted(session, event) {
  resetIdleTimer(session)
  session.userSpeaking = true
  session.pendingToolResponse = false
  session.contextSync?.flushPendingSelection?.()
  if (session.audioPlaying || get().liveEmText) {
    commitInterruptedEmTurn(session, session.audioResponseId || session.activeResponseId)
  }
  if (event?.item_id) ensureUserTurnSlot(session, event.item_id)
  session.liveUserItemId = event?.item_id || ''
  set({ phase: 'listening', liveUserText: '' })
}

function handleUserStoppedSpeaking(session, event) {
  resetIdleTimer(session)
  session.userSpeaking = false
  if (event?.item_id) ensureUserTurnSlot(session, event.item_id)
  flushPendingResponses(session)
}

function handleUserDelta(session, event) {
  const delta = String(event?.delta || '')
  if (!delta) return
  const itemId = event?.item_id || ''
  const reset = itemId && session.liveUserItemId && itemId !== session.liveUserItemId
  if (itemId) session.liveUserItemId = itemId
  const base = reset ? '' : get().liveUserText
  const next = `${base}${delta}`
  set({ liveUserText: next, lastCaption: { role: 'user', text: next } })
}

function handleItemTruncated(session, event) {
  const itemId = event?.item_id || ''
  if (!itemId) return
  const turn = session.turns.find((t) => t.role === 'assistant' && t.itemId === itemId)
  if (!turn) return
  turn.interrupted = true
  syncTurnsState(session)
}

const REALTIME_HANDLERS = {
  'session.created': (session) => {
    set({ phase: 'listening' })
    session.ensureContextSync()
  },
  'session.updated': (session) => {
    if (get().phase === 'connecting') set({ phase: 'listening' })
    session.ensureContextSync()
  },
  'input_audio_buffer.speech_started': handleSpeechStarted,
  'input_audio_buffer.speech_stopped': handleUserStoppedSpeaking,
  'input_audio_buffer.committed': handleUserStoppedSpeaking,
  'conversation.item.input_audio_transcription.delta': handleUserDelta,
  'conversation.item.input_audio_transcription.completed': finalizeUserTranscript,
  'conversation.item.input_audio_transcription.failed': () => set({ liveUserText: '' }),
  'conversation.item.truncated': handleItemTruncated,
  'response.created': (session, event) => {
    resetIdleTimer(session)
    session.responseActive = true
    session.activeResponseId = event?.response?.id || ''
    session.turnHadSpeech = false
    set({ phase: 'thinking', liveEmText: '' })
  },
  'response.done': handleResponseDone,
  'output_audio_buffer.started': (session, event) => {
    resetIdleTimer(session)
    session.audioPlaying = true
    session.audioResponseId = event?.response_id || session.activeResponseId || ''
    session.turnHadSpeech = true
    set({ phase: 'speaking' })
  },
  'output_audio_buffer.stopped': handleAudioOutputStopped,
  'output_audio_buffer.cleared': handleAudioOutputCleared,
  'response.output_audio_transcript.delta': handleEmDelta,
  'response.audio_transcript.delta': handleEmDelta,
  'response.output_audio_transcript.done': finalizeEmTranscript,
  'response.audio_transcript.done': finalizeEmTranscript,
  'response.function_call_arguments.done': bufferToolCall,
  error: (_session, event) => {
    const code = event?.error?.code || ''
    if (code === 'response_cancel_not_active') return
    set({ error: String(event?.error?.message || 'Realtime voice error'), errorCode: code })
  },
}

function handleRealtimeEvent(session, event) {
  if (!session || session.closed || !event?.type) return
  const handler = Object.hasOwn(REALTIME_HANDLERS, event.type) ? REALTIME_HANDLERS[event.type] : null
  if (handler) handler(session, event)
}

function resolveSessionLocation({ pathname = '', surfaceId = '', canvasId = '' }) {
  if (pathname) return describeAppLocation(pathname)
  const id = surfaceId || canvasId || ''
  if (!id) return { kind: 'desk', surfaceId: '', pathname: '/' }
  if (id === 'home') return { kind: 'inbox', surfaceId: 'home', pathname: '/home' }
  return { kind: 'board', surfaceId: id, pathname: `/board/${id}` }
}

async function negotiateVoiceSession({ surfaceId, canvasId, location, sdpOffer, fullCanvas, deps, signal }) {
  const fetchImpl = deps.fetch || globalThis.fetch
  const collect = deps.collectCanvasContext || collectCanvasContext
  const canvasContext = surfaceId ? collect(deps.getEditor?.() || editorFromWindow()) : { shapes: [], selectedIds: [] }
  const recentConversation = surfaceId ? modelChatHistory(readLocalConversation(surfaceId)).slice(-10) : []
  const isFullCanvas = typeof fullCanvas === 'boolean' ? fullCanvas : !(shellControls.isEmOpen?.() ?? false)

  const res = await fetchImpl('/api/em/voice/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal,
    body: JSON.stringify({
      surfaceId,
      canvasId,
      location,
      sdpOffer,
      canvasContext,
      recentConversation,
      fullCanvas: isFullCanvas,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || `Could not start voice (${res.status})`)
    err.code = data.code || 'voice_session_failed'
    throw err
  }
  return data
}

function formatVoiceError(error) {
  if (error?.code === 'voice_needs_openai_key' || error?.code === 'voice_unauthorized' || error?.code === 'voice_disabled' || error?.code === 'voice_rate_limited') {
    return error.message
  }
  if (error?.name && MIC_ERROR_NAMES.has(error.name)) return voiceMicErrorMessage(error)
  return error?.message || 'Could not start voice.'
}

function resetVoiceStore({ error = '', errorCode = '', summary = null } = {}) {
  set({
    ...INITIAL_STATE,
    cameraFollow: get().cameraFollow,
    captionsOpen: get().captionsOpen,
    boardWork: activeBoardWork ? get().boardWork : null,
    phase: error ? 'error' : 'idle',
    summary,
    error,
    errorCode,
  })
}

function buildReadySummaryObject(summaryId, data, meta) {
  return {
    id: summaryId,
    status: 'ready',
    surfaceId: meta.surfaceId,
    title: data.title || 'Voice call summary',
    bullets: Array.isArray(data.bullets) ? data.bullets : [],
    gist: data.gist || '',
    markdown: data.markdown || '',
    source: data.source || 'fallback',
    durationSec: meta.durationSec,
    estimatedCostUsd: meta.estimatedCostUsd,
    savedToNotes: false,
    ...(meta.disconnectError ? { disconnectError: meta.disconnectError } : {}),
  }
}

function buildCallSummaryPayload(session, meta) {
  return {
    surfaceId: meta.surfaceId,
    turns: meta.turns.map(({ role, text }) => ({ role, text })),
    boardsVisited: [...session.boardsVisited.values()].filter(Boolean),
    durationSec: meta.durationSec,
    estimatedCostUsd: meta.estimatedCostUsd,
    model: session.model || '',
    voice: session.voice || '',
    workEvents: session.workOutputs || [],
  }
}

async function requestCallEndSummary(session, meta) {
  const { summaryId } = meta
  const fetchImpl = session.deps.fetch || globalThis.fetch
  if (typeof fetchImpl !== 'function') return
  const res = await fetchImpl('/api/em/voice/summary', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildCallSummaryPayload(session, meta)),
  }).catch(() => null)
  if (activeSession !== null || get().summary?.id !== summaryId) return
  if (!res?.ok) { set({ summary: null }); return }
  const data = await res.json().catch(() => null)
  if (!data?.ok || activeSession !== null || get().summary?.id !== summaryId) return
  set({ summary: buildReadySummaryObject(summaryId, data, meta) })
}

function shouldSummarizeCall(session, skipSummary = false) {
  if (skipSummary || !session || session.summaryEnabled === false) return false
  return visibleTurns(session.turns).length >= 2
}

/** Stop any active Voice Em session, clean up media resources, and generate a call-end summary by default. */
export async function stopEmVoice({ error = '', errorCode = '', skipSummary = false, abortWork = false } = {}) {
  const session = activeSession
  activeSession = null
  if (!session) {
    if (abortWork) stopVoiceBoardWork(null)
    closeAllActiveVoiceTransports()
    resetVoiceStore({ error, errorCode })
    return
  }
  session.closed = true
  session.connectAbort?.abort()
  clearTimeout(session.idleTimer)
  clearTimeout(session.rolloverTimer)
  session.contextSync?.stop()
  if (abortWork) stopVoiceBoardWork(session)
  else detachBoardWorkFromSession(session)
  session.transport?.close()
  closeAllActiveVoiceTransports()

  const turns = visibleTurns(session.turns)
  const durationSec = Math.max(1, Math.round((Date.now() - session.startedAt) / 1000))
  const estimatedCostUsd = session.costUsd
  const surfaceId = session.surfaceId

  if (shouldSummarizeCall(session, skipSummary)) {
    const summaryId = (summarySeq += 1)
    resetVoiceStore({
      summary: {
        id: summaryId,
        status: 'loading',
        surfaceId,
        durationSec,
        estimatedCostUsd,
        savedToNotes: false,
        ...(error ? { disconnectError: error } : {}),
      },
    })
    await requestCallEndSummary(session, { summaryId, surfaceId, durationSec, estimatedCostUsd, turns, disconnectError: error })
    return
  }
  resetVoiceStore({ error, errorCode })
}

function createVoiceSessionRecord({ location, activeSurface, deps }) {
  const session = {
    surfaceId: activeSurface,
    canvasId: activeSurface,
    location,
    deps,
    closed: false,
    connectAbort: new AbortController(),
    transport: null,
    contextSync: null,
    idleTimer: null,
    rolloverTimer: null,
    activeTools: 0,
    navSeq: 0,
    imageSeq: 0,
    lastBoardImageItemId: '',
    responseActive: false,
    activeResponseId: '',
    audioResponseId: '',
    interruptedResponseIds: new Set(),
    pendingCallsByResponse: new Map(),
    audioPlaying: false,
    userSpeaking: false,
    liveUserItemId: '',
    pendingToolResponse: false,
    pendingContextResponse: false,
    turnHadSpeech: false,
    seenItems: new Set(),
    turns: [],
    workOutputs: [],
    boardsVisited: new Map(activeSurface ? [[activeSurface, activeSurface]] : []),
    startedAt: Date.now(),
    costUsd: 0,
    model: DEFAULT_REALTIME_MODEL,
    voice: '',
    summaryEnabled: true,
    echoHits: 0,
    lastEchoHitAt: 0,
    ensureContextSync: () => {},
  }
  session.ensureContextSync = () => {
    if (session.closed || session.contextSync || !session.surfaceId) return
    const store = deps.canvasStore || useCanvasStore
    session.contextSync = (deps.startVoiceContextSync || startVoiceContextSync)({
      subscribe: store.subscribe,
      getState: store.getState,
      getEditor: () => deps.getEditor?.() || editorFromWindow(),
      isWorkRunning: () => Boolean(activeBoardWork),
      onContextNote: (text) => sendContextNote(session, text),
    })
  }
  return session
}

function checkEchoLevel(session, userLevel) {
  if (get().muted || get().phase !== 'speaking' || !(userLevel > ECHO_LEVEL_THRESHOLD) || get().echoWarning) return
  const now = Date.now()
  if (now - session.lastEchoHitAt > 60_000) session.echoHits = 0
  if (now - session.lastEchoHitAt < 900) return
  session.lastEchoHitAt = now
  session.echoHits += 1
  if (session.echoHits >= ECHO_HIT_THRESHOLD) set({ echoWarning: true })
}

function buildTransportCallbacks(session, deps, fullCanvas) {
  return {
    initialMuted: get().muted,
    signal: session.connectAbort.signal,
    negotiateSdp: (sdpOffer, signal) => negotiateVoiceSession({
      surfaceId: session.surfaceId,
      canvasId: session.canvasId,
      location: session.location,
      sdpOffer,
      fullCanvas,
      deps,
      signal,
    }),
    onEvent: (event) => handleRealtimeEvent(session, event),
    onOpen: () => {
      if (session.closed) return
      if (get().phase === 'connecting') set({ phase: 'listening' })
      session.ensureContextSync()
      notifyAdoptedBoardWork(session)
      resetIdleTimer(session)
      startRolloverTimer(session)
    },
    onClose: () => {
      if (!session.closed && activeSession === session) stopEmVoice()
    },
    onError: (err) => {
      if (!session.closed && activeSession === session) {
        stopEmVoice({ error: formatVoiceError(err), errorCode: err?.code || '' })
      }
    },
    onMicLost: () => {
      if (!session.closed && activeSession === session) {
        set({ error: 'Microphone disconnected. Check your mic or restart Voice.', errorCode: 'mic_lost' })
      }
    },
    onUserLevel: (userLevel) => {
      if (session.closed) return
      checkEchoLevel(session, userLevel)
      set({ userLevel })
    },
    onEmLevel: (emLevel) => { if (!session.closed) set({ emLevel }) },
    deps: deps.audioDeps,
  }
}

function cancelActiveDictation(deps) {
  if (useDictation.getState().phase === 'idle') return Promise.resolve()
  return (deps.cancelDictation || cancelDictation)().catch(() => {})
}

function applyTransportMeta(session, transport) {
  const meta = transport?.meta || {}
  session.transport = transport
  session.model = meta.model || DEFAULT_REALTIME_MODEL
  session.voice = meta.voice || ''
  if (typeof meta.summaryEnabled === 'boolean') session.summaryEnabled = meta.summaryEnabled
  transport?.setMuted?.(get().muted)
  set({ model: session.model, voice: meta.voice || '' })
  notifyAdoptedBoardWork(session)
}

async function connectVoiceTransport(session, deps, fullCanvas) {
  try {
    const openTransport = deps.openVoiceWebRtcTransport || openVoiceWebRtcTransport
    const transport = await openTransport(buildTransportCallbacks(session, deps, fullCanvas))
    if (session.closed || activeSession !== session) {
      transport?.close()
      return null
    }
    if (!transport) {
      await stopEmVoice()
      return null
    }
    applyTransportMeta(session, transport)
    return session
  } catch (error) {
    if (activeSession === session) {
      if (session.closed || error?.name === 'AbortError') {
        await stopEmVoice()
      } else {
        await stopEmVoice({ error: formatVoiceError(error), errorCode: error?.code || '' })
      }
    }
    return null
  }
}

function resolveStartLocation(options = {}) {
  const pathname = options.pathname || ''
  const surfaceId = pathname ? (options.surfaceId || '') : (options.surfaceId ?? options.canvasId ?? 'home')
  const canvasId = pathname ? (options.canvasId || '') : (options.canvasId ?? surfaceId)
  return resolveSessionLocation({ pathname, surfaceId, canvasId })
}

/** Start a voice-first Realtime WebRTC session with Em on the current board or Home Desk. */
export async function startEmVoice(options = {}) {
  const { fullCanvas, deps = {} } = options
  if (activeSession && !activeSession.closed) return activeSession
  closeAllActiveVoiceTransports()
  const location = resolveStartLocation(options)
  const session = createVoiceSessionRecord({ location, activeSurface: location.surfaceId, deps })
  activeSession = session
  attachRunningWorkToSession(session)
  set({
    ...INITIAL_STATE,
    cameraFollow: get().cameraFollow,
    captionsOpen: get().captionsOpen,
    boardWork: activeBoardWork ? get().boardWork : null,
    phase: 'connecting',
    surfaceId: session.surfaceId,
    canvasId: session.canvasId,
    locationKind: location.kind,
    pathname: location.pathname,
    sessionStartedAt: session.startedAt,
  })
  await cancelActiveDictation(deps)
  if (session.closed || activeSession !== session) return null
  return connectVoiceTransport(session, deps, fullCanvas)
}

export async function toggleEmVoice(options) {
  const phase = get().phase
  if (phase === 'idle' || phase === 'error') return startEmVoice(options)
  await stopEmVoice()
  return null
}

export function toggleVoiceMute() {
  if (!activeSession || activeSession.closed) return false
  const next = !get().muted
  activeSession.transport?.setMuted(next)
  if (!next) resetIdleTimer(activeSession)
  set({ muted: next, idlePaused: false, ...(next ? { userLevel: 0 } : {}) })
  return next
}

export function toggleVoiceCameraFollow() {
  const next = !get().cameraFollow
  writeStoredBool(CAMERA_FOLLOW_KEY, next)
  set({ cameraFollow: next })
  return next
}

export function toggleVoiceCaptions() {
  const next = !get().captionsOpen
  writeStoredBool(CAPTIONS_KEY, next)
  set({ captionsOpen: next })
  return next
}

export function dismissVoiceError() {
  if (get().phase === 'error') set({ phase: 'idle', error: '', errorCode: '' })
}

export function dismissVoiceSummary() {
  set({ summary: null })
}

export function markVoiceSummarySaved() {
  const current = get().summary
  if (current) set({ summary: { ...current, savedToNotes: true } })
}

export function dismissEchoWarning() {
  if (activeSession) activeSession.echoHits = 0
  set({ echoWarning: false })
}

function buildLocationContextBody(session, location) {
  const surfaceId = location.surfaceId
  const collect = session.deps.collectCanvasContext || collectCanvasContext
  const canvasContext = surfaceId ? collect(session.deps.getEditor?.() || editorFromWindow()) : { shapes: [], selectedIds: [] }
  const recentConversation = surfaceId ? modelChatHistory(readLocalConversation(surfaceId)).slice(-10) : []
  return {
    surfaceId,
    location,
    canvasContext,
    recentConversation,
    fullCanvas: !(shellControls.isEmOpen?.() ?? false),
  }
}

async function waitForNavReady(session, location, seq) {
  if (!location.surfaceId) return true
  const waitBoard = session.deps.whenBoardOpen || whenBoardOpen
  const ready = await waitBoard(location.surfaceId, { timeoutMs: 4000, requireTracked: true }).catch(() => false)
  if (session.closed || session.navSeq !== seq) return false
  if (ready !== true) return false
  session.ensureContextSync()
  session.contextSync?.resetBaseline()
  return true
}

function scheduleNavRetry(session, location, seq) {
  const waitBoard = session.deps.whenBoardOpen || whenBoardOpen
  Promise.resolve(waitBoard(location.surfaceId, { requireTracked: true }))
    .then((ready) => {
      if (ready === true && !session.closed && session.navSeq === seq) {
        refreshLocationContextNote(session, location).catch(() => {})
      }
    })
    .catch(() => {})
}

function isActiveNavSeq(session, seq) {
  return Boolean(session && !session.closed && session.navSeq === seq)
}

/**
 * Append a compact tail `[NOW VIEWING]` system message instead of calling
 * `session.update` with rewritten `instructions` (which would invalidate
 * OpenAI's prompt prefix cache across the whole session).
 */
async function refreshLocationContextNote(session, location) {
  const seq = (session.navSeq += 1)
  if (!(await waitForNavReady(session, location, seq))) {
    if (isActiveNavSeq(session, seq) && location.surfaceId) scheduleNavRetry(session, location, seq)
    return
  }
  const fetchImpl = session.deps.fetch || globalThis.fetch
  if (typeof fetchImpl !== 'function') return
  const res = await fetchImpl('/api/em/voice/context', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildLocationContextBody(session, location)),
  }).catch(() => null)
  if (!res?.ok || !isActiveNavSeq(session, seq)) return
  const data = await res.json().catch(() => null)
  if (!data?.locationSnapshot || !isActiveNavSeq(session, seq)) return
  if (location.surfaceId && data.boardTitle) session.boardsVisited.set(location.surfaceId, data.boardTitle)
  sendContextNote(session, `[NOW VIEWING]\n${data.locationSnapshot}`)
}

function sendLocationTransitionNote(session, next) {
  if (!next.surfaceId) {
    session.contextSync?.stop()
    session.contextSync = null
    sendContextNote(session, '[LOCATION CHANGED] User returned to Home Desk (no open board).')
    return
  }
  if (!session.boardsVisited.has(next.surfaceId)) session.boardsVisited.set(next.surfaceId, next.surfaceId)
  session.ensureContextSync()
  session.contextSync?.resetBaseline()
  sendContextNote(
    session,
    `[BOARD SWITCHED] User switched to board "${next.surfaceId}". Waiting for board snapshot…`,
  )
}

function isSameVoiceLocation(session, next, pathname) {
  return session.location?.kind === next.kind
    && session.surfaceId === next.surfaceId
    && (!pathname || session.location?.pathname === next.pathname)
}

/** Keep a live continuous voice session synced when navigating anywhere across A6 (including Desk). */
export function notifyVoiceLocationChanged({ pathname = '', surfaceId = '', canvasId = '' } = {}) {
  const session = activeSession
  if (!session || session.closed) return
  const next = resolveSessionLocation({ pathname, surfaceId, canvasId })
  if (isSameVoiceLocation(session, next, pathname)) return

  session.location = next
  session.surfaceId = next.surfaceId
  session.canvasId = next.surfaceId
  set({
    surfaceId: next.surfaceId,
    canvasId: next.surfaceId,
    locationKind: next.kind,
    pathname: next.pathname,
  })
  sendLocationTransitionNote(session, next)
  refreshLocationContextNote(session, next).catch(() => {})
}

/** Keep a live voice session aware when the person moves to another board or Home Desk. */
export function notifyVoiceBoardChanged(nextSurfaceId, nextCanvasId) {
  return notifyVoiceLocationChanged({
    surfaceId: nextSurfaceId || '',
    canvasId: nextCanvasId || '',
    pathname: nextSurfaceId ? '' : '/',
  })
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopEmVoice({ skipSummary: true })
  })
}
