/**
 * Thin Em v2 SSE client for A6-local.
 * Executes canvas actions through the native executor — no tldraw canvasActions.js.
 */

import { executeEmCanvasAction } from './museCanvasActionExecutor.js'
import { getEmEndpoint } from './museEngine.js'
import { describeBoardAction } from './museBoardAction.js'
import { asIdList, buildStoreState } from '../runtime/store-state.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { isBlankMessage } from '../../shared/museMessage.js'
import { getVisibleCanvasPageBounds } from './museVisibleViewport.js'
import { startTurnHandoff } from './emTurnHandoff.js'
import { drawGlanceForRuntime, setGlanceBaseline } from './glancePrerender.js'
import { isBoardOpen, whenBoardOpen } from './emTurnBoard.js'
import { history } from '../canvas-engine/core/history.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { sampleColorsInBrowser } from '../canvas-engine/utils/sampleShapeColors.js'
import { measureTextAnchors } from '../canvas-engine/utils/measureTextAnchors.js'
import {
  BOARD_STATE_ACTION,
  BRIDGE_ACTION_NAMES,
  MEASURE_TEXT_ANCHORS_ACTION,
  isDirectClientReadAction,
  isNoopAckBridgeAction,
  isOffBoardBridgeAction,
  shouldSettleBeforeAction,
} from '../../shared/boardBridgeManifest.js'

export { BOARD_STATE_ACTION, MEASURE_TEXT_ANCHORS_ACTION, describeBoardAction }

// With `settle`, two frames first: the layout controller re-solves on the
// first, text that grew measures itself and re-solves on the second. A hidden
// tab draws no frames, so each wait also ends on a short timer; the runtime
// solves the rest (server/agent-v2/scene/editResult.js).
const SETTLE_FRAMES = 2
const FRAME_WAIT_MS = 50

function nextFrame() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, FRAME_WAIT_MS)
    if (typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => { clearTimeout(timer); resolve() })
  })
}

function editorFromWindow() {
  if (typeof window === 'undefined') return null
  return window.__NCE_EDITOR__ || null
}

function collectViewport(editor, state) {
  try {
    const page = getVisibleCanvasPageBounds(editor)
    if (page && page.w > 0 && page.h > 0) {
      return {
        x: Math.round(page.x),
        y: Math.round(page.y),
        width: Math.round(page.w),
        height: Math.round(page.h),
      }
    }
  } catch { /* ignore */ }
  if (typeof state?.getViewport === 'function') {
    try {
      const page = state.getViewport()
      if (page && page.w > 0 && page.h > 0) {
        return {
          x: Math.round(page.x),
          y: Math.round(page.y),
          width: Math.round(page.w),
          height: Math.round(page.h),
        }
      }
    } catch { /* ignore */ }
  }
  return null
}

/** The board state to read from: window hook, editor store, or live native canvas store. */
function readCanvasState(editor) {
  const hasWindow = typeof window !== 'undefined'
  const store = hasWindow ? window.__canvasStore?.() : null
  if (store) return store
  if (editor?.store?.getState) return editor.store.getState()
  if (hasWindow && (!editor || editor._isNativeEngine)) return useCanvasStore.getState()
  return null
}

/** Every shape on the board: from the state when it has shapes, else from the editor's page. */
function listBoardShapes(editor, state) {
  return state?.shapes
    ? Object.values(state.shapes)
    : (editor?.getCurrentPageShapes?.() || [])
}

/** The selected shapes for these ids: from the state first, else from the editor. */
function pickSelectedShapes(editor, state, selectedIds) {
  return selectedIds.map((id) => (state?.shapes?.[id] || editor?.getShape?.(id))).filter(Boolean)
}

/** Each image shape's source by shape id. */
function collectImageSources(shapes) {
  return Object.fromEntries(
    shapes
      .filter((s) => s?.type === 'image' && typeof s.props?.src === 'string')
      .map((s) => [s.id, s.props.src]),
  )
}

export function collectCanvasContext(editor = editorFromWindow()) {
  const state = readCanvasState(editor)
  const shapes = listBoardShapes(editor, state)
  const selectedIds = asIdList(state?.selectedIds || editor?.getSelectedShapeIds?.())
  return {
    shapes,
    allShapes: shapes,
    selectedIds,
    selectedShapes: pickSelectedShapes(editor, state, selectedIds),
    camera: state?.camera || editor?.getCamera?.() || { x: 0, y: 0, z: 1 },
    currentPageId: state?.currentPageId || 'page-1',
    pages: state?.pages || { 'page-1': { name: 'Page 1' } },
    viewport: collectViewport(editor, state),
    imageSources: collectImageSources(shapes),
  }
}

function runMeasureTextAnchors(editor, params) {
  const state = readCanvasState(editor)
  const shape = state?.shapes?.[params?.shapeId] || editor?.getShape?.(params?.shapeId)
  if (!shape) return { error: `Shape not found: ${params?.shapeId}`, anchors: [], missing: [] }
  return measureTextAnchors(shape, params?.queries || params?.phrases || [])
}

async function waitForSettleFrames() {
  for (let i = 0; i < SETTLE_FRAMES; i += 1) await nextFrame()
}

const DIRECT_READ_ACTIONS = {
  [BOARD_STATE_ACTION]: (editor) => collectCanvasContext(editor),
  [BRIDGE_ACTION_NAMES.SAMPLE_COLORS]: sampleColorsInBrowser,
  [MEASURE_TEXT_ANCHORS_ACTION]: runMeasureTextAnchors,
  [BRIDGE_ACTION_NAMES.BOARD_GLANCE]: (_editor, params) => drawGlanceForRuntime(params?.plan),
}

async function runSaveCustomSkill(params) {
  const res = await fetch('/api/skills', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: params.name,
      description: params.description,
      instructions: params.instructions,
      ...(params.extends ? { extends: params.extends } : {}),
      ...(params.update ? { overwrite: true } : {}),
    }),
  })
  const data = await res.json().catch(() => ({}))
  return {
    action: BRIDGE_ACTION_NAMES.SAVE_CUSTOM_SKILL,
    success: res.ok,
    name: data.skill?.name || params.name,
    ...(data.relpath ? { relpath: data.relpath } : {}),
    ...(data.error ? { error: data.error } : {}),
  }
}

/** Run one Em canvas action in this window (Em's turns and outside agents over MCP). */
export async function executeLocalAction(editor, actionType, params) {
  // Board-state and review-capture reads wait for layout settlement so the
  // answer matches what the board settled into (A6-586 / A6-589).
  if (params?.settle && shouldSettleBeforeAction(actionType)) {
    await waitForSettleFrames()
  }
  if (isDirectClientReadAction(actionType) && DIRECT_READ_ACTIONS[actionType]) {
    return DIRECT_READ_ACTIONS[actionType](editor, params)
  }
  if (actionType === BRIDGE_ACTION_NAMES.SAVE_CUSTOM_SKILL) {
    return runSaveCustomSkill(params)
  }
  if (isNoopAckBridgeAction(actionType)) {
    return { action: actionType, success: true, acknowledged: true }
  }
  if (!editor) {
    return { action: actionType, success: false, error: 'Canvas editor is not ready' }
  }
  return executeEmCanvasAction(editor, actionType, params)
}

export async function sendActionResult(actionId, result, error = null) {
  await fetch('/api/muse/action-result', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actionId, result, error }),
  }).catch(() => {})
}

/**
 * Mark the board as Em's turn ends, after every action has run, so the next
 * turn can say what the user changed in between. Best effort.
 */
export async function markBoardAfterTurn(surfaceId, editor = editorFromWindow()) {
  if (!surfaceId) return
  // Another board is open: mark this one when it is back, as Em left it.
  if (!isBoardOpen(surfaceId)) {
    whenBoardOpen(surfaceId).then(() => markBoardAfterTurn(surfaceId)).catch(() => {})
    return
  }
  try {
    const index = buildBoardIndex(buildStoreState(collectCanvasContext(editor)))
    setGlanceBaseline(surfaceId, index)
    await fetch('/api/muse/board-mark', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ surfaceId, index }),
    })
  } catch { /* next turn simply gets no note */ }
}

const BOARD_LIVE_POLL_MS = 600

function boardLiveKey() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function liveState(editor) {
  return readCanvasState(editor)
}

/**
 * While Em works, send the board index whenever the user changes the board,
 * so the next round can see it (POST /api/muse/board-live). Index only, never
 * the shapes again. Skips work when the store has not changed. Returns stop().
 */
export function watchBoardDuringTurn({ surfaceId, key, editor, intervalMs = BOARD_LIVE_POLL_MS }) {
  let seen = liveState(editor)
  let sent = JSON.stringify(buildBoardIndex(buildStoreState(collectCanvasContext(editor))))
  let busy = false
  const timer = setInterval(async () => {
    // Another board is open: its changes are not this board's.
    if (!isBoardOpen(surfaceId)) return
    const state = liveState(editor)
    if (busy || (state && seen && state.shapes === seen.shapes && state.selectedIds === seen.selectedIds)) return
    seen = state
    busy = true
    try {
      const index = JSON.stringify(buildBoardIndex(buildStoreState(collectCanvasContext(editor))))
      if (index === sent) return
      sent = index
      await fetch('/api/muse/board-live', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: `{"surfaceId":${JSON.stringify(surfaceId)},"key":${JSON.stringify(key)},"index":${index}}`,
      })
    } catch { /* the next round simply sees nothing new */ } finally {
      busy = false
    }
  }, intervalMs)
  return () => clearInterval(timer)
}

export async function streamEm(options) {
  // Every client send goes through here: a blank message is never a turn.
  if (!options.meetGreet && isBlankMessage(options.message)) return { content: '', skipped: 'blank' }
  const surfaceId = options.surfaceId || options.canvasId || 'home'
  const isChatLane = options.lane === 'chat'
  try {
    return await streamEmTurn(options)
  } finally {
    if (!isChatLane) await markBoardAfterTurn(surfaceId, options.editor ?? editorFromWindow())
  }
}

function finishTurnHandoff(handoff, activeSurfaceId) {
  if (!handoff || !isBoardOpen(activeSurfaceId)) return
  try { handoff.finish() } catch { /* a courtesy: the turn is done either way */ }
}

function assignTruthy(target, fields) {
  for (const [key, value] of Object.entries(fields)) {
    if (value) target[key] = value
  }
  return target
}

function buildEmTurnPayload(
  { message, chatHistory, activeSurfaceId, canvasId, meetGreet, profile, threadId, comment, notes, lane, editor, landing, voiceWork, voiceWorkKind, voiceContext },
  liveKey,
) {
  const payload = {
    userMessage: message,
    chatHistory,
    surfaceId: activeSurfaceId,
    canvasId,
    userId: 'local',
    meetGreet,
    profile,
    canvasContext: collectCanvasContext(editor),
  }
  // Optional fields: comment pin thread (shared/commentPins.js), Notes pane (notesPane.js), landing turn (landing-turn.js), voiceWork/voiceWorkKind/voiceContext.
  return assignTruthy(payload, { boardLiveKey: liveKey, lane, threadId, comment, notes, landing, voiceWork, voiceWorkKind, voiceContext })
}

async function openEmTurnStream(payload, signal) {
  const response = await fetch(getEmEndpoint(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    const err = await response.json().catch(() => ({}))
    throw new Error(err.error?.message || err.error || `HTTP ${response.status}`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Em stream is not readable')
  return reader
}

function streamTurnWatcher({ meetGreet, isChatLane, surfaceId, liveKey, editor }) {
  if (meetGreet || isChatLane) return { stopWatching: () => {}, handoff: null }
  return {
    stopWatching: watchBoardDuringTurn({ surfaceId, key: liveKey, editor }),
    handoff: startTurnHandoff(editor),
  }
}

async function streamEmTurn({
  message,
  chatHistory = [],
  surfaceId,
  canvasId,
  meetGreet = false,
  profile = null,
  threadId = null,
  comment = null,
  notes = null,
  lane = null,
  landing,
  voiceWork = false,
  voiceWorkKind = '',
  voiceContext = null,
  editor = editorFromWindow(),
  onEvent,
  signal,
}) {
  const activeSurfaceId = surfaceId || canvasId || 'home'
  const isChatLane = lane === 'chat'
  const liveKey = isChatLane ? null : boardLiveKey()
  const payload = buildEmTurnPayload(
    { message, chatHistory, activeSurfaceId, canvasId, meetGreet, profile, threadId, comment, notes, lane, editor, landing, voiceWork, voiceWorkKind, voiceContext },
    liveKey,
  )
  const reader = await openEmTurnStream(payload, signal)
  const { stopWatching, handoff } = streamTurnWatcher({ meetGreet, isChatLane, surfaceId: activeSurfaceId, liveKey, editor })
  try {
    return await readTurnStream(reader, editor, onEvent, { surfaceId: activeSurfaceId, signal, handoff })
  } finally {
    stopWatching()
    // Work that landed out of sight (off to the side, under the Em panel) is brought into view —
    // only while this turn's own board is still open, so we never pan another board.
    finishTurnHandoff(handoff, activeSurfaceId)
  }
}

/**
 * How long a turn's board edit waits for you to come back to its board.
 * Null holds while the window stays open (aborts cleanly on Stop or pagehide).
 */
export const BOARD_WAIT_MS = null
export const BOARD_CLOSED_ERROR = 'The board this turn is for was closed before this change could land.'

function postBoardAway(surfaceId, away) {
  return fetch('/api/muse/board-away', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ surfaceId, away }),
  }).catch(() => {})
}

/**
 * `{ open, editor }`: the turn's own board, once it is open. While another
 * board is open the edit waits (and the runtime holds its deadline), so it
 * never lands on the board you switched to. `open` is false when the turn
 * ends or the wait runs out first.
 */
export async function waitForTurnBoard(surfaceId, { editor, signal, onEvent, waitMs = BOARD_WAIT_MS } = {}) {
  if (isBoardOpen(surfaceId)) return { open: true, editor: editorFromWindow() || editor }
  onEvent?.({ type: 'board_wait', surfaceId })
  await postBoardAway(surfaceId, true)
  const open = await whenBoardOpen(surfaceId, { signal, timeoutMs: waitMs })
  await postBoardAway(surfaceId, false)
  if (open) onEvent?.({ type: 'board_back', surfaceId })
  return { open, editor: editorFromWindow() || editor }
}

/**
 * One action_request from the turn: run it on the turn's board and answer the
 * runtime. The panel hears of it (its trail line) once it is about to run,
 * after any wait for the board.
 */
async function runTurnAction(event, { editor, surfaceId, signal, onEvent, undoStep, handoff }) {
  const { actionType, params, actionId } = event
  const board = isOffBoardBridgeAction(actionType)
    ? { open: true, editor }
    : await waitForTurnBoard(surfaceId, { editor, signal, onEvent })
  if (!board.open) {
    await sendActionResult(actionId, null, BOARD_CLOSED_ERROR)
    return
  }
  onEvent?.(event)
  try {
    const result = await history.runInGroup(undoStep, () => executeLocalAction(board.editor, actionType, params))
    handoff?.note(actionType, params, result)
    await sendActionResult(actionId, result, result?.error || null)
  } catch (error) {
    await sendActionResult(actionId, null, error.message)
  }
}

function parseSseDataLine(line) {
  if (!line.startsWith('data: ')) return { kind: 'skip' }
  const dataStr = line.slice(6)
  if (dataStr === '[DONE]') return { kind: 'done' }
  try {
    return { kind: 'event', data: JSON.parse(dataStr) }
  } catch {
    return { kind: 'skip' }
  }
}

async function handleTurnStreamEvent(data, acc, ctx) {
  if (data.type === 'content' && data.content) {
    acc.content += data.content
    ctx.onEvent?.(data)
    return
  }
  if (data.type === 'content_set') {
    acc.content = typeof data.content === 'string' ? data.content : ''
    ctx.onEvent?.(data)
    return
  }
  if (data.type === 'action_request') {
    const actionType = data.actionType || data.action
    const params = data.params || data.args || {}
    const actionId = data.actionId || data.requestId
    await runTurnAction({ ...data, actionType, params, actionId }, ctx)
    return
  }
  ctx.onEvent?.(data)
}

async function readTurnStream(reader, editor, onEvent, { surfaceId, signal, handoff = null } = {}) {
  // Everything Em changes in one reply is one undo step and one redo step.
  const ctx = { editor, surfaceId, signal, onEvent, undoStep: history.createGroup('Em turn'), handoff }
  const decoder = new TextDecoder()
  let buffer = ''
  const acc = { content: '' }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let lineEnd
    while ((lineEnd = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, lineEnd).trim()
      buffer = buffer.slice(lineEnd + 1)
      const parsed = parseSseDataLine(line)
      if (parsed.kind === 'done') return acc
      if (parsed.kind === 'event') await handleTurnStreamEvent(parsed.data, acc, ctx)
    }
  }
  return acc
}

export async function fetchSurfaceConversation(surfaceId, userId = 'local') {
  if (!surfaceId) return []
  const res = await fetch(`/api/muse/surface-conversation?${new URLSearchParams({ surfaceId, userId })}`)
  if (!res.ok) return []
  const data = await res.json().catch(() => ({}))
  return Array.isArray(data.messages) ? data.messages : []
}

/**
 * Em's reply as a card on the board, at the middle of the view, selected.
 * Undo removes it like any Em edit. Returns false when no board is open.
 */
export async function putReplyOnBoard(text, editor = editorFromWindow()) {
  const content = String(text || '').trim()
  if (!content || !editor) return false
  const result = await executeEmCanvasAction(editor, 'create', { type: 'note', variant: 'card', content }).catch(() => null)
  if (!result?.success || !result.id) return false
  try { editor.setSelectedShapes?.([result.id]) } catch { /* selection is a nicety */ }
  return true
}

/**
 * Put a reaction on Em's reply, or take it off. Saved on the vault row; 👍 / 👎
 * also go to the local feedback log as a rating. `note` rides with 👎.
 */
export async function sendMessageReaction({ surfaceId, message, reaction, on = true, note = '', userId = 'local' }) {
  const res = await fetch('/api/muse/reaction', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      surfaceId,
      userId,
      role: message?.role,
      content: message?.content,
      ...(message?.at ? { at: message.at } : {}),
      reaction,
      on,
      ...(note ? { note } : {}),
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

export async function fetchActiveTask(surfaceId, userId = 'local') {
  if (!surfaceId) return null
  const res = await fetch(`/api/muse/task?${new URLSearchParams({ surfaceId, userId })}`)
  if (!res.ok) return null
  const data = await res.json().catch(() => ({}))
  return data.task || null
}

async function postJson(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}

export async function skipTaskStep(surfaceId, stepIndex) {
  const data = await postJson('/api/muse/task/skip', { surfaceId, stepIndex })
  return data.task || null
}

export async function stopEmTurn(surfaceId) {
  const data = await postJson('/api/muse/stop', { surfaceId }).catch(() => ({}))
  return Boolean(data.stopped)
}

/** Hand a message to the running turn; Em reads it at its next step. */
export async function sendTurnMessage(surfaceId, { id, text }) {
  const data = await postJson('/api/muse/turn-message', { surfaceId, id, text }).catch(() => ({}))
  return Boolean(data.accepted)
}

/** Take a handed-over message back before Em reads it. */
export async function removeTurnMessage(surfaceId, id) {
  const data = await postJson('/api/muse/turn-message/remove', { surfaceId, id }).catch(() => ({}))
  return Boolean(data.removed)
}

export async function answerApproval(approvalId, approved) {
  const data = await postJson('/api/muse/approve', { approvalId, approved: approved === true })
  return Boolean(data.ok)
}

export async function fetchEmStatus() {
  const res = await fetch('/api/muse/status')
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    return { muse: 'needs-key', error: data.error || `Status failed (${res.status})` }
  }
  return data
}

/** Normalized Em readiness from `/api/muse/status`: `'ready'`, `'needs-key'`, `'other'`, or `'unknown'`. */
export function emStatusState(status) {
  if (!status?.muse) return 'unknown'
  if (status.muse === 'ready') return 'ready'
  if (status.muse === 'needs-key') return 'needs-key'
  return 'other'
}

/** Ask the runtime for the ChatGPT sign-in page. Resolves `{ url }` or `{ error }`. */
export async function startChatGptSignIn() {
  try {
    const res = await fetch('/api/muse/chatgpt/sign-in', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.url) return { error: data.error || `Sign-in could not start (${res.status})` }
    return data
  } catch (error) {
    return { error: error.message || 'Sign-in could not start' }
  }
}

/** Forget the ChatGPT sign-in on this Mac. Resolves the new Em status. */
export async function signOutChatGpt() {
  try {
    const res = await fetch('/api/muse/chatgpt/sign-out', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { error: data.error || `Sign-out failed (${res.status})` }
    return data
  } catch (error) {
    return { error: error.message || 'Sign-out failed' }
  }
}

export async function testEmModels() {
  try {
    const res = await fetch('/api/muse/test', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, checks: [], error: data.error || `Test failed (${res.status})` }
    return data
  } catch (error) {
    return { ok: false, checks: [], error: error.message || 'Test failed' }
  }
}

export async function saveEmKeys(patch) {
  try {
    const res = await fetch('/api/muse/keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      return { muse: 'needs-key', error: data.error || `Save failed (${res.status})` }
    }
    return data
  } catch (error) {
    return { muse: 'needs-key', error: error.message || 'Save failed' }
  }
}

export async function fetchMemory(kind) {
  const q = kind ? `?kind=${encodeURIComponent(kind)}` : ''
  const res = await fetch(`/api/memory${q}`)
  return res.json()
}

export async function deleteMemory(id) {
  const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' })
  return res.json()
}
