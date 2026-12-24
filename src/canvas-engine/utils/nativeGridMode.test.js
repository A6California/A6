import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  NATIVE_GRID_MODE_STORAGE_KEY,
  readCachedBoardGridMode,
  readCachedGridMode,
  writeCachedGridMode,
} from './nativeGridMode.js'

function prefsKey(userId, canvasId) {
  return `a6:canvas-prefs:${userId}:${canvasId}`
}

describe('nativeGridMode cache', () => {
  /** @type {Map<string, string>} */
  let store

  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) },
    })
    vi.stubGlobal('window', { dispatchEvent: () => true })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults to cells when nothing is cached', () => {
    expect(readCachedGridMode(true, { canvasId: 'home', userId: 'local' })).toBe('cells')
    expect(readCachedGridMode(false, { canvasId: 'home', userId: 'local' })).toBe('off')
  })

  it('caches per board and remembers the last pick for boards with none', () => {
    writeCachedGridMode('dots', { canvasId: 'home', userId: 'local' })
    expect(readCachedGridMode(true, { canvasId: 'home', userId: 'local' })).toBe('dots')
    expect(readCachedBoardGridMode({ canvasId: 'daily-2031-01-01', userId: 'local' })).toBe(null)
    expect(readCachedGridMode(true, { canvasId: 'daily-2031-01-01', userId: 'local' })).toBe('dots')
    expect(readCachedGridMode(true, { canvasId: 'daily-2031-01-01', userId: 'local' }, { useLast: false })).toBe('cells')
  })

  it('remember:false caches the board only', () => {
    writeCachedGridMode('pages', { canvasId: 'grid-a', userId: 'local' }, { remember: false })
    expect(store.has(NATIVE_GRID_MODE_STORAGE_KEY)).toBe(false)
    expect(JSON.parse(store.get(prefsKey('local', 'grid-a'))).nativeGridMode).toBe('pages')
  })

  it('reads never write, so a read cannot seed a default over a choice', () => {
    store.set(NATIVE_GRID_MODE_STORAGE_KEY, 'dots')
    store.set(prefsKey('demo-user', 'home'), JSON.stringify({ nativeGridMode: 'page' }))
    const before = new Map(store)
    expect(readCachedGridMode(true, { canvasId: 'home', userId: 'local' })).toBe('page')
    expect(readCachedGridMode(true, { canvasId: 'project-x', userId: 'local' })).toBe('dots')
    expect(store).toEqual(before)
  })
})
