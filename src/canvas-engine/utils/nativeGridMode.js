import { loadCanvasPrefs, saveCanvasPrefs } from '../../utils/storage.js'
import { BACKGROUND_PATTERNS, isBackgroundPattern } from '../../lib/canvas-view.js'

/**
 * Browser cache of the background pattern, for first paint only.
 *
 * The runtime owns the real choice (`/api/canvas/view`, see
 * `src/lib/canvas-view.js`); `useBoardBackground` adopts it once loaded.
 * Reads here never write: a read that "repairs" storage is how a default
 * used to overwrite a saved choice.
 */

/** Pattern last picked on any board, cached for boards with no choice yet. */
export const NATIVE_GRID_MODE_STORAGE_KEY = 'a6:native-grid-mode'

/** Must match `DEMO_USER_ID` in storage.js — prefs written when userId was omitted. */
const ORPHAN_DEMO_USER_ID = 'demo-user'

/** @typedef {import('../../lib/canvas-view.js').BackgroundPattern} NativeGridMode */

export const NATIVE_GRID_MODES = BACKGROUND_PATTERNS
export const isNativeGridMode = isBackgroundPattern

/**
 * @param {NativeGridMode} mode
 * @returns {NativeGridMode}
 */
export function nextNativeGridMode(mode) {
  const i = NATIVE_GRID_MODES.indexOf(mode)
  const idx = i === -1 ? 0 : (i + 1) % NATIVE_GRID_MODES.length
  return NATIVE_GRID_MODES[idx]
}

export function defaultNativeGridMode(gridVisibleDefault = true) {
  return gridVisibleDefault ? 'cells' : 'off'
}

function normalizeScope(scope = {}) {
  const canvasId = typeof scope.canvasId === 'string' && scope.canvasId.trim()
    ? scope.canvasId.trim()
    : null
  const userId = typeof scope.userId === 'string' && scope.userId.trim()
    ? scope.userId.trim()
    : undefined
  return { canvasId, userId }
}

function readLastGridMode() {
  try {
    const raw = typeof localStorage !== 'undefined'
      ? localStorage.getItem(NATIVE_GRID_MODE_STORAGE_KEY)
      : null
    if (isNativeGridMode(raw)) return raw
  } catch {
    /* private mode / quota */
  }
  return null
}

/**
 * This board's own cached choice, or null.
 * @param {{ canvasId?: string, userId?: string }} [scope]
 * @returns {NativeGridMode | null}
 */
export function readCachedBoardGridMode(scope = {}) {
  const { canvasId, userId } = normalizeScope(scope)
  if (!canvasId) return null
  const prefs = loadCanvasPrefs(canvasId, userId)
  if (isNativeGridMode(prefs?.nativeGridMode)) return prefs.nativeGridMode
  if (userId && userId !== ORPHAN_DEMO_USER_ID) {
    const orphan = loadCanvasPrefs(canvasId, ORPHAN_DEMO_USER_ID)
    if (isNativeGridMode(orphan?.nativeGridMode)) return orphan.nativeGridMode
  }
  return null
}

/**
 * Best guess before the runtime answers: this board's cached choice, else the
 * last pattern picked here (when `useLast`), else the built-in default.
 * @param {boolean} gridVisibleDefault
 * @param {{ canvasId?: string, userId?: string }} [scope]
 * @param {{ useLast?: boolean }} [options]
 * @returns {NativeGridMode}
 */
export function readCachedGridMode(gridVisibleDefault, scope = {}, { useLast = true } = {}) {
  const own = readCachedBoardGridMode(scope)
  if (own) return own
  const last = useLast || !normalizeScope(scope).canvasId ? readLastGridMode() : null
  return last || defaultNativeGridMode(gridVisibleDefault)
}

/**
 * Cache a pattern the person chose (or the runtime confirmed) for this board.
 * @param {NativeGridMode} mode
 * @param {{ canvasId?: string, userId?: string }} [scope]
 * @param {{ remember?: boolean }} [options] remember = also the last-picked pattern
 */
export function writeCachedGridMode(mode, scope = {}, { remember = true } = {}) {
  if (!isNativeGridMode(mode)) return
  try {
    const { canvasId, userId } = normalizeScope(scope)
    if (canvasId) {
      const prefs = loadCanvasPrefs(canvasId, userId)
      if (prefs?.nativeGridMode !== mode) {
        saveCanvasPrefs(canvasId, { ...(prefs || {}), nativeGridMode: mode }, userId)
      }
    }
    if ((remember || !canvasId) && typeof localStorage !== 'undefined') {
      localStorage.setItem(NATIVE_GRID_MODE_STORAGE_KEY, mode)
    }
  } catch {
    /* ignore */
  }
}
