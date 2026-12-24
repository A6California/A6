/**
 * Standalone Em turn runner for comment pin threads.
 *
 * Lives outside React components so a turn started from the on-board reply card
 * keeps running cleanly if the user closes the card, clicks another pin, or
 * promotes the thread to the Em sidebar ("Open in sidebar"). Both views read
 * the same live state from emTurnThreads.js.
 */

import { pinPosition, pinThreadId, pinThreadSurfaceId } from '../../shared/commentPins.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { useCommentPins } from '../canvas-engine/comments/commentPinsStore.js'
import { formatEmError } from '../pages/settingsKeys.js'
import { createTurnEventHandler } from './emTurnEvents.js'
import {
  beginThreadTurn,
  endThreadTurn,
  setThreadTurnApproval,
  threadRows,
  threadTurn,
  updateThreadTurnRows,
} from './emTurnThreads.js'
import { appendTrace } from './museBoardAction.js'
import { modelChatHistory } from './museConversationSession.js'
import { answerApproval, stopEmTurn, streamEm } from './museLocalClient.js'
import { notesForEm } from './notesPane.js'
import { createTextPacer } from './textPacer.js'

const STOP_STREAM_GRACE_MS = 2500

/** The pin's current board position and live shape anchor for Em's context line. */
export function commentContextForPin(pinId, firstInThread = false) {
  const pin = useCommentPins.getState().pins.find((p) => p.id === pinId)
  if (!pin) return { pinId }
  const at = pinPosition(pin, useCanvasStore.getState().shapes)
  return {
    pinId,
    x: at.x,
    y: at.y,
    shapeId: at.live ? pin.shapeId : null,
    glance: firstInThread === true,
  }
}

function buildPinTurnUi(turnThread, pinId) {
  return {
    setTask: () => {},
    setQueue: () => {},
    setApproval: (event) => setThreadTurnApproval(turnThread, event),
    clearApproval: (approvalId) => {
      if (threadTurn(turnThread)?.approval?.approvalId === approvalId) {
        setThreadTurnApproval(turnThread, null)
      }
    },
    onDone: (event) => {
      if (!pinId || !event.conversationPersisted) return
      const pins = useCommentPins.getState()
      const viewing = pins.activePinId === pinId && document.visibilityState !== 'hidden'
      pins.noteReply(pinId, { read: viewing })
    },
  }
}

function createAssistantPatcher(turnThread, getEventsText, pacer) {
  const rows = (updater) => updateThreadTurnRows(turnThread, updater)
  const patchAssistant = (updater) => {
    rows((prev) => {
      const next = [...prev]
      const last = next[next.length - 1] || { role: 'assistant', content: getEventsText() }
      next[next.length - 1] = updater({
        ...last,
        role: 'assistant',
        content: last.content || pacer.shownText(),
      })
      return next
    })
  }
  return { rows, patchAssistant }
}

/**
 * Run one Em turn on a comment pin's thread.
 * Writes live rows into emTurnThreads.js and persists to local cache on end.
 */
export async function runPinTurn({
  boardId,
  pinId,
  text,
  baseRows = null,
  firstInThread = false,
  hasShell = false,
}) {
  const turnThread = pinThreadSurfaceId(boardId, pinId)
  const base = Array.isArray(baseRows) ? baseRows : threadRows(turnThread)
  const history = firstInThread ? [] : modelChatHistory(base)
  const firstPinTurn = firstInThread || !history.length
  const startedAt = Date.now()
  const controller = new AbortController()
  const userRow = { role: 'user', content: text, at: startedAt }
  const turn = beginThreadTurn(turnThread, {
    controller,
    startedAt,
    rows: [...base, userRow, { role: 'assistant', content: '' }],
  })
  let eventsRef = null
  const pacer = createTextPacer({
    onText: (shown) => patchAssistant((last) => ({ ...last, content: shown })),
  })
  const { rows, patchAssistant } = createAssistantPatcher(
    turnThread,
    () => eventsRef?.text() || '',
    pacer,
  )
  const showStopped = (stopped) => {
    if (!stopped) return
    pacer.flush()
    patchAssistant((last) => ({
      ...last,
      traces: appendTrace(last.traces || last.actions, 'Stopped'),
      activity: undefined,
    }))
  }
  controller.signal.addEventListener('abort', () => pacer.flush(), { once: true })
  const events = createTurnEventHandler({
    rows,
    patchAssistant,
    pacer,
    ui: buildPinTurnUi(turnThread, pinId),
    userRow,
  })
  eventsRef = events
  let endedAt = null
  try {
    await streamEm({
      message: text,
      chatHistory: history,
      surfaceId: boardId,
      canvasId: boardId,
      threadId: pinThreadId(pinId),
      comment: commentContextForPin(pinId, firstPinTurn),
      notes: hasShell ? notesForEm() : null,
      signal: controller.signal,
      onEvent: events.onEvent,
    })
    endedAt = Date.now()
    showStopped(turn.stopped)
    await pacer.drain()
  } catch (error) {
    pacer.flush()
    if (controller.signal.aborted) {
      showStopped(true)
    } else {
      patchAssistant((row) => ({
        ...row,
        role: 'assistant',
        content: formatEmError(error?.message),
        activity: undefined,
        at: Date.now(),
      }))
    }
  } finally {
    patchAssistant((last) => ({
      ...last,
      durationMs: (endedAt ?? Date.now()) - startedAt,
      at: last.at || Date.now(),
    }))
    endThreadTurn(turnThread, turn)
  }
  return turn.rows
}

/** Stop an in-flight Em turn on a comment pin's thread. */
export async function stopPinTurn({ boardId, pinId }) {
  const turnThread = pinThreadSurfaceId(boardId, pinId)
  const turn = threadTurn(turnThread)
  const controller = turn?.controller
  if (turn) turn.stopped = true
  const landed = await stopEmTurn(boardId).catch(() => false)
  if (controller) setTimeout(() => controller.abort(), landed ? STOP_STREAM_GRACE_MS : 0)
}

/** Answer a pending inline approval on a comment pin's thread. */
export function answerPinApproval({ boardId, pinId, approved }) {
  const turnThread = pinThreadSurfaceId(boardId, pinId)
  const current = threadTurn(turnThread)?.approval
  setThreadTurnApproval(turnThread, null)
  if (current) answerApproval(current.approvalId, approved).catch(() => {})
}
