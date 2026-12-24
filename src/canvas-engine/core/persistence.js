/**
 * A6 Canvas Engine — IndexedDB Persistence
 *
 * Stores canvas snapshots in IndexedDB as write-behind while the local
 * runtime is the source of truth on disk. Keys look like `a6-home`.
 * Uses a simple put/get pattern, no migration complexity.
 */

import { createSnapshotRecord, unwrapSnapshotRecord } from './snapshotFreshness'

const DB_NAME = 'a6-canvas-engine'
const STORE_NAME = 'snapshots'
const DB_VERSION = 1

let _db = null

function openDB() {
  if (_db) return Promise.resolve(_db)
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (e) => {
      e.target.result.createObjectStore(STORE_NAME)
    }
    req.onsuccess = (e) => {
      _db = e.target.result
      resolve(_db)
    }
    req.onerror = (e) => reject(e.target.error)
  })
}

export async function saveSnapshot(persistenceKey, snapshot, options = {}) {
  try {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(JSON.stringify(createSnapshotRecord(snapshot, options.savedAt, options)), persistenceKey)
      tx.oncomplete = () => resolve()
      tx.onerror = (e) => reject(e.target.error)
    })
  } catch (e) {
    console.warn('[canvas-engine] IndexedDB save failed:', e)
  }
}

export async function loadSnapshot(persistenceKey) {
  const record = await loadSnapshotRecord(persistenceKey)
  return record.snapshot
}

export async function loadSnapshotRecord(persistenceKey) {
  try {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(persistenceKey)
      req.onsuccess = (e) => {
        const raw = e.target.result
        if (!raw) { resolve({ snapshot: null, savedAt: null, cloudUpdatedAt: null }); return }
        try { resolve(unwrapSnapshotRecord(JSON.parse(raw))) } catch { resolve({ snapshot: null, savedAt: null, cloudUpdatedAt: null }) }
      }
      req.onerror = (e) => reject(e.target.error)
    })
  } catch (e) {
    console.warn('[canvas-engine] IndexedDB load failed:', e)
    return { snapshot: null, savedAt: null, cloudUpdatedAt: null }
  }
}

export async function deleteSnapshot(persistenceKey) {
  try {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(persistenceKey)
      tx.oncomplete = () => resolve()
      tx.onerror = (e) => reject(e.target.error)
    })
  } catch (e) {
    console.warn('[canvas-engine] IndexedDB delete failed:', e)
  }
}
