import { create } from 'zustand'
import { isBackgroundPattern, normalizeViewCamera } from '../../lib/canvas-view.js'
import { nextNativeGridMode } from '../utils/nativeGridMode.js'

/**
 * Board view state (camera + background pattern) lives in the runtime:
 * GET/POST `/api/canvas/view`. The canvas reads it once per board open and
 * writes it only when the person changes it.
 */

/** Reads wait for writes still in flight, so switching boards right after a pick sees it. */
let viewWrites = Promise.resolve()

/** @returns {Promise<{ status: 'ok', camera: object|null, background: string|null, lastBackground: string|null } | { status: 'error' }>} */
export async function fetchBoardView(canvasId) {
  try {
    await viewWrites
    const res = await fetch(`/api/canvas/view?canvasId=${encodeURIComponent(canvasId)}`, {
      credentials: 'include',
    })
    if (!res.ok) return { status: 'error' }
    const data = await res.json()
    return {
      status: 'ok',
      camera: normalizeViewCamera(data.camera),
      background: isBackgroundPattern(data.background) ? data.background : null,
      lastBackground: isBackgroundPattern(data.lastBackground) ? data.lastBackground : null,
    }
  } catch {
    return { status: 'error' }
  }
}

/**
 * @param {string} canvasId
 * @param {{ camera?: object, background?: string }} patch
 * @param {{ unloading?: boolean }} [options] unloading = page is closing; use a beacon
 */
export function postBoardView(canvasId, patch, { unloading = false } = {}) {
  const body = JSON.stringify({ canvasId, ...patch })
  if (unloading && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    if (navigator.sendBeacon('/api/canvas/view', new Blob([body], { type: 'application/json' }))) {
      return Promise.resolve(true)
    }
  }
  const runWrite = () => {
    try {
      return Promise.resolve(fetch('/api/canvas/view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        keepalive: true,
        body,
      })).then((res) => Boolean(res?.ok), () => false)
    } catch {
      return Promise.resolve(false)
    }
  }
  const write = viewWrites.then(runWrite, runWrite)
  viewWrites = write
  return write
}

/**
 * The one place the canvas reads the background pattern from. CanvasRoot
 * opens a board with its best cached guess, then `adopt`s the runtime's
 * answer. A choice the person makes (`choose` / `cycle`) always wins over a
 * late `adopt`, so no load can put a default back over it.
 */
export const useBoardBackground = create((set, get) => ({
  canvasId: null,
  mode: 'cells',
  chosen: false,
  persist: null,

  open(canvasId, mode, persist) {
    set({ canvasId, mode, chosen: false, persist: persist || null })
  },

  adopt(canvasId, mode) {
    const state = get()
    if (state.canvasId !== canvasId || state.chosen || !isBackgroundPattern(mode)) return false
    if (state.mode !== mode) set({ mode })
    return true
  },

  choose(mode) {
    const state = get()
    if (!state.canvasId || !isBackgroundPattern(mode)) return state.mode
    set({ mode, chosen: true })
    state.persist?.(mode)
    return mode
  },

  cycle() {
    return get().choose(nextNativeGridMode(get().mode))
  },

  close(canvasId) {
    if (get().canvasId === canvasId) set({ canvasId: null, persist: null, chosen: false })
  },
}))
