import { useEffect, useSyncExternalStore } from 'react'
import { applyCalendarDotsFromCanvases } from '../utils/storage.js'
import { subscribeEmEvents } from './museRuntimeEvents.js'

const LOCAL_USER = 'local'
const INITIAL_STATE = Object.freeze({
  boards: [],
  canvases: [],
  loaded: false,
  updatedAt: 0,
})

let state = INITIAL_STATE
let inFlight = null
let dirty = false
let generation = 0
const listeners = new Set()
let detachGlobals = null

function notify() {
  for (const listener of [...listeners]) listener()
}

function syncDotsSafely(canvases, boards) {
  try {
    const source = canvases.length ? canvases : boards
    applyCalendarDotsFromCanvases(LOCAL_USER, source)
  } catch {
    // ignore storage write errors
  }
}

function applyListResponse(data, gen) {
  if (gen !== generation || !Array.isArray(data?.boards)) return
  const canvases = Array.isArray(data.canvases) ? data.canvases : []
  syncDotsSafely(canvases, data.boards)
  state = {
    boards: data.boards,
    canvases,
    loaded: true,
    updatedAt: Math.max(Date.now(), state.updatedAt + 1),
  }
  notify()
}

function attachGlobalListeners() {
  if (detachGlobals) return
  const onRefresh = () => { refreshBoardsList() }
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') refreshBoardsList()
  }
  const onRuntimeEvent = (event) => {
    if (event?.type === 'board_saved') dirty = true
  }
  if (typeof window !== 'undefined') window.addEventListener('projects-refresh', onRefresh)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
  const unsubscribeEm = subscribeEmEvents(onRuntimeEvent)
  detachGlobals = () => {
    if (typeof window !== 'undefined') window.removeEventListener('projects-refresh', onRefresh)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    unsubscribeEm()
    detachGlobals = null
  }
}

/** Subscribe to shared `/api/canvas/list` updates. */
export function subscribeBoardsList(listener) {
  listeners.add(listener)
  if (listeners.size === 1) attachGlobalListeners()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) detachGlobals?.()
  }
}

/** Current shared board list snapshot. */
export function getBoardsListSnapshot() {
  return state
}

/** Fetch `/api/canvas/list` once across all concurrent callers and sync calendar dots. */
export function refreshBoardsList() {
  if (inFlight) return inFlight
  dirty = false
  const gen = generation
  const request = (async () => {
    try {
      const res = await fetch('/api/canvas/list')
      const data = await res.json().catch(() => null)
      // A failed list keeps the boards already shown.
      if (res.ok) applyListResponse(data, gen)
    } catch {
      // Keep the last good list while the runtime reconnects.
    } finally {
      if (inFlight === request) inFlight = null
    }
    return state
  })()
  inFlight = request
  return request
}

/** Refresh only when a board save happened since the last fetch. */
export function refreshBoardsListIfStale() {
  if (!dirty) return null
  return refreshBoardsList()
}

/** React hook sharing one `/api/canvas/list` store across AppChrome and PersistentSidebar. */
export function useBoardsList() {
  const snapshot = useSyncExternalStore(subscribeBoardsList, getBoardsListSnapshot, getBoardsListSnapshot)
  useEffect(() => {
    if (!snapshot.loaded && !inFlight) refreshBoardsList()
  }, [snapshot.loaded])
  return snapshot
}

/** Reset module state and global listeners (for unit tests). */
export function __resetBoardsListStoreForTests() {
  generation += 1
  detachGlobals?.()
  listeners.clear()
  inFlight = null
  dirty = false
  state = INITIAL_STATE
}
