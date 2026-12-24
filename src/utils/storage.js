/**
 * Browser preference and calendar-dot helpers.
 * Canvas documents live in the vault; these keys are view-only.
 */

import { formatDateKey, parseDateKey } from './dateUtils.js'

const DEMO_USER_ID = 'demo-user'

const CANVAS_PREFS_PREFIX = 'a6:canvas-prefs'
const TLDRAW_CONTENT_KEY_PREFIXES = [
  'TLDRAW_DOCUMENT_v2_',
  'TLDRAW_DOCUMENT_',
  'tldraw:',
  'TLDRAW_',
]

function isKnownCanvasContentKey(storageKey, persistenceKey) {
  if (!storageKey || !persistenceKey) return false
  if (storageKey === persistenceKey) return true
  return TLDRAW_CONTENT_KEY_PREFIXES.some(prefix => storageKey === `${prefix}${persistenceKey}`)
}

/**
 * Generate storage key for a specific date
 * @param {string} dateKey - Date in YYYY-MM-DD format
 * @param {string} userId - User ID (defaults to demo user)
 * @returns {string} Storage key
 */
export function getStorageKey(dateKey, userId = DEMO_USER_ID) {
  return `a6:user:${userId}:day:${dateKey}`
}

/**
 * Get the persistence key for tldraw for a specific date
 * This key is used by tldraw's built-in persistence
 * @param {string} dateKey - Date in YYYY-MM-DD format
 * @param {string} userId - User ID (defaults to demo user)
 * @returns {string} Persistence key for tldraw
 */
export function getTldrawPersistenceKey(dateKey, userId = DEMO_USER_ID) {
  return `a6-${userId}-${dateKey}`
}

/**
 * Check if data exists for a specific date
 * @param {string} dateKey - Date in YYYY-MM-DD format
 * @param {string} userId - User ID (defaults to demo user)
 * @returns {boolean} True if data exists
 */
export function hasDataForDate(dateKey, userId = DEMO_USER_ID) {
  // Check explicit flag first (set by CanvasView)
  if (localStorage.getItem(`a6:has-content:${userId}:${dateKey}`) === 'true') {
    return true
  }

  const key = getTldrawPersistenceKey(dateKey, userId)

  // Only recognized document keys count as content. Metadata keys such as
  // `a6:engine:${key}` are written just by visiting an empty canvas.
  if (localStorage.getItem(key) !== null) {
    return true
  }

  return TLDRAW_CONTENT_KEY_PREFIXES.some((prefix) => localStorage.getItem(`${prefix}${key}`) !== null)
}

/**
 * True if any day in the Monday–Sunday week has canvas data.
 * @param {string} weekStartMondayDateKey - YYYY-MM-DD for that week's Monday
 */
export function hasDataForWeek(weekStartMondayDateKey, userId = DEMO_USER_ID) {
  const { year, month, day } = parseDateKey(weekStartMondayDateKey)
  const d = new Date(year, month, day)
  for (let i = 0; i < 7; i++) {
    const dk = formatDateKey(d.getFullYear(), d.getMonth(), d.getDate())
    if (hasDataForDate(dk, userId)) return true
    d.setDate(d.getDate() + 1)
  }
  return false
}

/**
 * Get all dates that have saved data for a user
 * @param {string} userId - User ID (defaults to demo user)
 * @returns {string[]} Array of date keys with saved data
 */
export function getDatesWithData(userId = DEMO_USER_ID) {
  const dates = new Set()
  const explicitPrefix = `a6:has-content:${userId}:`
  
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key) continue

    // Check explicit flags
    if (key.startsWith(explicitPrefix) && localStorage.getItem(key) === 'true') {
      dates.add(key.replace(explicitPrefix, ''))
      continue
    }

    // Check recognized tldraw document keys.
    // Example: TLDRAW_DOCUMENT_v2_a6-user_123-2025-12-12
    const persistencePrefix = `a6-${userId}-`
    const persistenceStart = key.indexOf(persistencePrefix)
    const persistenceKey = persistenceStart >= 0 ? key.slice(persistenceStart) : ''
    if (isKnownCanvasContentKey(key, persistenceKey)) {
      const match = key.match(/(\d{4}-\d{2}-\d{2})/)
      if (match) {
        dates.add(match[1])
      }
    }
  }
  
  return Array.from(dates)
}

/**
 * Clear data for a specific date
 * @param {string} dateKey - Date in YYYY-MM-DD format
 * @param {string} userId - User ID (defaults to demo user)
 */
export function clearDataForDate(dateKey, userId = DEMO_USER_ID) {
  const key = getTldrawPersistenceKey(dateKey, userId)
  // Remove all tldraw-related keys for this date
  const keysToRemove = []
  
  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i)
    if (storageKey && storageKey.includes(key)) {
      keysToRemove.push(storageKey)
    }
  }
  
  keysToRemove.forEach(k => localStorage.removeItem(k))
}

/**
 * Get current user ID
 * Uses authenticated user ID from session, falls back to demo user
 * @returns {string} User ID
 */
export function getCurrentUserId() {
  // Check for session in localStorage
  try {
    const sessionData = localStorage.getItem('a6:session')
    if (sessionData) {
      const session = JSON.parse(sessionData)
      // Support both session shapes: { user: { id } } and { userId }
      if (session.user?.id) {
        return session.user.id
      }
      if (session.userId) {
        return session.userId
      }
    }
  } catch (error) {
    // Session not available or invalid, fall back to demo
    console.warn('Session not available, using demo user:', error)
  }
  
  return DEMO_USER_ID
}

/**
 * Per-canvas preferences (stored separately from tldraw document persistence).
 * Keyed by (userId, canvasId).
 */
export function getCanvasPrefsKey(canvasId, userId = DEMO_USER_ID) {
  return `${CANVAS_PREFS_PREFIX}:${userId}:${canvasId}`
}

export function loadCanvasPrefs(canvasId, userId = DEMO_USER_ID) {
  try {
    const raw = localStorage.getItem(getCanvasPrefsKey(canvasId, userId))
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

export function saveCanvasPrefs(canvasId, prefs, userId = DEMO_USER_ID) {
  try {
    localStorage.setItem(getCanvasPrefsKey(canvasId, userId), JSON.stringify(prefs || {}))
    window.dispatchEvent(
      new CustomEvent('a6:canvas-prefs-changed', {
        detail: { canvasId, userId, prefs: prefs || {} },
      })
    )
  } catch {
    // ignore
  }
}

/**
 * Check if a canvas has been loaded into the local browser.
 * Uses an explicit flag set by CanvasSyncManager after a successful cloud load.
 * (Tldraw v4 uses IndexedDB, so we can't check localStorage for its data.)
 */
export function isCanvasLoadedLocally(canvasId, userId = DEMO_USER_ID) {
  return localStorage.getItem(`a6:canvas-loaded:${userId}:${canvasId}`) === 'true'
}

/**
 * Mark a canvas as loaded locally (called after successful cloud fetch).
 */
export function markCanvasLoadedLocally(canvasId, userId = DEMO_USER_ID) {
  localStorage.setItem(`a6:canvas-loaded:${userId}:${canvasId}`, 'true')
}

/**
 * Clear the "loaded locally" flag — forces the next mount to re-fetch from cloud.
 * Used when IndexedDB was cleared but localStorage survived (partial cache clear).
 */
export function clearCanvasLoadedLocally(canvasId, userId = DEMO_USER_ID) {
  localStorage.removeItem(`a6:canvas-loaded:${userId}:${canvasId}`)
  clearCanvasCloudUpdatedAt(canvasId, userId)
}

/**
 * Last known cloud `updatedAt` for a TLDraw canvas (CAS baseline across revisits).
 * Native canvas stores this in IndexedDB snapshot records; TLDraw uses localStorage.
 */
export function getCanvasCloudUpdatedAt(canvasId, userId = DEMO_USER_ID) {
  return localStorage.getItem(`a6:canvas-cloud-at:${userId}:${canvasId}`)
}

export function setCanvasCloudUpdatedAt(canvasId, userId, updatedAt) {
  if (typeof updatedAt === 'string' && updatedAt.length > 0) {
    localStorage.setItem(`a6:canvas-cloud-at:${userId}:${canvasId}`, updatedAt)
  }
}

export function clearCanvasCloudUpdatedAt(canvasId, userId = DEMO_USER_ID) {
  localStorage.removeItem(`a6:canvas-cloud-at:${userId}:${canvasId}`)
}

/**
 * Verify that TLDraw's IndexedDB actually has data for a given persistenceKey.
 * TLDraw v4 may store under several DB names — we check the same set
 * that TldrawErrorBoundary uses: 'TLDRAW_DB', 'MINISTORE_V2', and the
 * bare persistenceKey itself.
 * Returns true if any of those DBs exist and have at least one record.
 */
export async function verifyTldrawIndexedDBHasData(persistenceKey) {
  const candidates = ['TLDRAW_DB', 'MINISTORE_V2', persistenceKey]
  try {
    const dbs = await indexedDB.databases()
    const existingNames = new Set(dbs.map(db => db.name))

    for (const dbName of candidates) {
      if (!existingNames.has(dbName)) continue
      const hasData = await new Promise((resolve) => {
        const req = indexedDB.open(dbName)
        req.onsuccess = (e) => {
          const db = e.target.result
          const storeNames = db.objectStoreNames
          if (storeNames.length === 0) { db.close(); resolve(false); return }
          const tx = db.transaction(storeNames[0], 'readonly')
          const countReq = tx.objectStore(storeNames[0]).count()
          countReq.onsuccess = () => { db.close(); resolve(countReq.result > 0) }
          countReq.onerror = () => { db.close(); resolve(false) }
        }
        req.onerror = () => resolve(false)
      })
      if (hasData) return true
    }
    return false
  } catch {
    return false
  }
}

function extractDailyDateKey(entry) {
  const id = typeof entry === 'string' ? entry : entry?.canvasId
  if (!id || !id.startsWith('daily-')) return null
  const dateKey = id.slice(6)
  return /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : null
}

function removeStaleCalendarDots(prefix, activeDates) {
  if (typeof localStorage.key !== 'function' || typeof localStorage.length !== 'number') return 0
  const staleKeys = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(prefix)) continue
    const dateKey = key.slice(prefix.length)
    if (!activeDates.has(dateKey)) staleKeys.push(key)
  }
  for (const key of staleKeys) localStorage.removeItem(key)
  return staleKeys.length
}

function reconcileCalendarDots(userId, canvases, { authoritative = false } = {}) {
  if (typeof localStorage === 'undefined' || !Array.isArray(canvases)) {
    return { added: 0, removed: 0 }
  }
  const prefix = `a6:has-content:${userId}:`
  const activeDates = new Set()
  let added = 0
  for (const entry of canvases) {
    const dateKey = extractDailyDateKey(entry)
    if (!dateKey) continue
    activeDates.add(dateKey)
    const key = `${prefix}${dateKey}`
    if (localStorage.getItem(key) === 'true') continue
    localStorage.setItem(key, 'true')
    added += 1
  }
  const removed = authoritative ? removeStaleCalendarDots(prefix, activeDates) : 0
  return { added, removed }
}

/**
 * Add calendar-dot flags for daily canvases from a board list (additive by default
 * so partial lists and seeded local flags are kept). Returns the number of newly
 * flagged dates without fetching or emitting events. Pass `{ authoritative: true }`
 * when supplying a complete list to prune stale keys.
 */
export function applyCalendarDotsFromCanvases(userId, canvases = [], options = {}) {
  return reconcileCalendarDots(userId, canvases, options).added
}

/**
 * Fetch the cloud canvas list and reconcile has-content flags for daily canvases.
 * This lets calendar dots appear before visiting each individual day and clears stale dots.
 */
export async function syncCalendarDots(userId) {
  try {
    const res = await fetch('/api/canvas/list', { method: 'GET', credentials: 'include' })
    if (!res.ok) return
    const data = await res.json()
    if (!Array.isArray(data?.canvases)) return
    const { added, removed } = reconcileCalendarDots(userId, data.canvases, { authoritative: true })
    if (added > 0 || removed > 0) {
      console.log('[Auth] Calendar dots synced:', { added, removed })
      window.dispatchEvent(new Event('projects-refresh'))
    }
  } catch (e) {
    console.warn('[Auth] Calendar dots sync error:', e?.message)
  }
}

