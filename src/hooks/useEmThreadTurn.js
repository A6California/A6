import { useSyncExternalStore } from 'react'
import {
  boardTask,
  subscribeThreadTurns,
  threadChatTurn,
  threadQueue,
  threadTurn,
  threadTurnsVersion,
} from '../services/emTurnThreads.js'

function collectLiveRowIds(work, chat) {
  const ids = new Set()
  if (work && !work.detached && work.assistantRowId) ids.add(work.assistantRowId)
  if (chat?.assistantRowId) ids.add(chat.assistantRowId)
  return ids
}

/**
 * The Em panel's view of `thread`: any running Work-Lane turn and concurrent
 * Chat-Lane turn (emTurnThreads.js), queued follow-ups, the board's active
 * task, and the rows to show (live timeline while either lane runs, else the
 * panel's settled rows).
 */
export function useEmThreadTurn(thread, settled, surface = thread) {
  useSyncExternalStore(subscribeThreadTurns, threadTurnsVersion)
  const work = threadTurn(thread)
  const chat = threadChatTurn(thread)
  const live = work || chat
  return {
    live,
    work,
    chat,
    busy: Boolean(work),
    chatBusy: Boolean(chat),
    anyBusy: Boolean(live),
    workDetached: Boolean(work?.detached),
    liveRowIds: collectLiveRowIds(work, chat),
    messages: live ? live.rows : settled,
    approval: work?.approval || chat?.approval || null,
    startedAt: work?.startedAt || 0,
    chatStartedAt: chat?.startedAt || 0,
    queue: threadQueue(thread),
    task: boardTask(surface),
  }
}
