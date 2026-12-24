/**
 * A6 Canvas Engine — Persistence & Sync Controller
 *
 * Manages vault + IndexedDB snapshot load/save, optimistic CAS revisions,
 * hidden-window sendBeacon tracking, runtime health polling, conflict pull,
 * Mac app quit saving, and debounced runtime camera-view persistence.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useCanvasStore } from './store'
import { history } from './history'
import { saveSnapshot, loadSnapshotRecord } from './persistence'
import { casBaseUpdatedAt, chooseInitialSnapshot, isRemoteNewer, keepLiveShapesOverEmptyLoad } from './snapshotFreshness'
import {
  RUNTIME_HEALTH_POLL_MS,
  isVaultUnreachable,
  nextRuntimeDownState,
  probeRuntimeHealth,
} from './runtimeHealth'
import {
  CLOUD_SAVE_MAX_BYTES,
  keepUnsavedShapesOnPull,
  reduceSnapshotForCloudSave,
} from './cloudSavePayload'
import { defaultNativeGridMode, readCachedBoardGridMode, writeCachedGridMode } from '../utils/nativeGridMode'
import { fetchBoardView, postBoardView, useBoardBackground } from './boardView'
import { beaconRecord, isOwnBeacon, mayBeOwnBeacon, rememberBeacon } from './beaconSaves'
import {
  createCoalescedFlush,
  dismissUndoFeedback,
  dispatchUndoFeedback,
  UNDO_FLUSH_COALESCE_MS,
} from '../utils/undoFeedback'
import { resolveBackgroundPattern } from '../../lib/canvas-view.js'
import { todayDateKey } from '../../utils/dateUtils.js'
import { registerBoardSaver } from '../../services/saveBeforeQuit'
import { drawDiagramsLeftToDraw } from '../computed/drawWhenShown.js'
import { leafDueOnOpen } from './dailyLeafSeed'
import { fetchDailyStart } from './canvasDefaults'
import { isDrawingStroke } from '../utils/drawStroke'

export const SAVE_DEBOUNCE_MS = 1500
export const CLOUD_SAVE_DEBOUNCE_MS = 2000
export const CAMERA_SAVE_DEBOUNCE_MS = 500
export const SENDBEACON_MAX_BYTES = 60_000
const DRAW_DEFER_MS = 500

function scheduleWhenNotDrawing(timerRef, delayMs, fn) {
  if (timerRef.current) clearTimeout(timerRef.current)
  const run = () => {
    if (isDrawingStroke()) {
      timerRef.current = setTimeout(run, DRAW_DEFER_MS)
      return
    }
    fn()
  }
  timerRef.current = setTimeout(run, delayMs)
}

const CANCELLED = Symbol('cancelled')

const pendingCloudSavesById = new Map()

function trackPendingCloudSave(cloudId, promise) {
  if (!cloudId || !promise) return promise
  const settled = promise.catch(() => {})
  pendingCloudSavesById.set(cloudId, settled)
  settled.finally(() => {
    if (pendingCloudSavesById.get(cloudId) === settled) {
      pendingCloudSavesById.delete(cloudId)
    }
  })
  return promise
}

function startPrimaryCloudLoad(cloudId, isCancelled) {
  const pending = pendingCloudSavesById.get(cloudId)
  if (!pending) return cloudLoadCanvas(cloudId)
  return pending.then(() => (
    isCancelled()
      ? { status: 'not-found', snapshot: null, updatedAt: null }
      : cloudLoadCanvas(cloudId)
  ))
}

export async function cloudLoadCanvas(canvasId) {
  try {
    const res = await fetch(`/api/canvas/load?canvasId=${encodeURIComponent(canvasId)}`, {
      credentials: 'include',
    })
    if (!res.ok) return { status: 'error', snapshot: null, updatedAt: null }
    const data = await res.json()
    const updatedAt = data.rev != null ? String(data.rev) : (data.updatedAt ?? null)
    return data.found
      ? { status: 'found', snapshot: data.snapshot, updatedAt }
      : { status: 'not-found', snapshot: null, updatedAt }
  } catch (e) {
    console.warn('[CanvasRoot] Cloud load failed:', e.message)
    return { status: 'error', snapshot: null, updatedAt: null }
  }
}

export async function cloudGetUpdatedAt(canvasId) {
  try {
    const res = await fetch(`/api/canvas/updatedAt?canvasId=${encodeURIComponent(canvasId)}`, {
      credentials: 'include',
    })
    if (!res.ok) return { status: 'error', updatedAt: null }
    const data = await res.json()
    const updatedAt = data.rev != null ? String(data.rev) : (data.updatedAt ?? null)
    return data.found
      ? { status: 'found', updatedAt }
      : { status: 'not-found', updatedAt: null }
  } catch (e) {
    console.warn('[CanvasRoot] Cloud version check failed:', e.message)
    return { status: 'error', updatedAt: null }
  }
}

/** Builds the /api/canvas/save body for one board and base revision. */
function cloudSaveBody(canvasId, baseUpdatedAt) {
  return (snap) => {
    const body = { canvasId, snapshot: snap }
    if (baseUpdatedAt != null && baseUpdatedAt !== '') {
      body.baseUpdatedAt = String(baseUpdatedAt)
    }
    return body
  }
}

/** The vault's answer to a save: ok with its new revision, a conflict, or an HTTP error. */
async function readCloudSaveResponse(res, canvasId, reduced) {
  if (res.status === 409) {
    console.warn(`[CanvasRoot] Cloud save rejected — stale relative to remote (${canvasId})`)
    const err = await res.json().catch(() => ({}))
    return { ok: false, reason: 'conflict', updatedAt: err.updatedAt ?? null }
  }
  if (res.ok) {
    const result = await res.json().catch(() => ({}))
    const stripped = reduced.strippedImages || reduced.strippedComputed
    console.log(`[CanvasRoot] Cloud save OK (${canvasId}${stripped ? ', stripped' : ''})`)
    return { ok: true, updatedAt: result.rev != null ? String(result.rev) : (result.updatedAt ?? null) }
  }
  const error = await res.json().catch(() => ({}))
  console.warn(`[CanvasRoot] Cloud save ${res.status}`)
  return {
    ok: false,
    reason: res.status === 409 ? 'conflict' : `http-${res.status}`,
    updatedAt: error.updatedAt ?? null,
  }
}

export async function cloudSaveCanvas(canvasId, snapshot, options = {}) {
  const baseUpdatedAt = options.baseUpdatedAt ?? null
  // Safety guard: never overwrite cloud data with an empty snapshot.
  // shapes=0 after a failed restore or mid-navigation reset must never reach KV.
  // If the user intentionally cleared a canvas they can always save from a clean reload.
  const shapeCount = snapshot ? Object.keys(snapshot.shapes || {}).length : 0
  // An empty board before load is a failed restore. After load, an empty
  // board is the user deleting the last card, and that has to reach the vault.
  if (shapeCount === 0 && options.allowEmpty !== true) {
    console.warn(`[CanvasRoot] Cloud save skipped — empty snapshot (${canvasId})`)
    return { ok: false, reason: 'empty' }
  }

  const buildBody = cloudSaveBody(canvasId, baseUpdatedAt)

  try {
    const reduced = reduceSnapshotForCloudSave(snapshot, {
      maxBytes: CLOUD_SAVE_MAX_BYTES,
      wrap: buildBody,
    })
    if (reduced.stillTooLarge) {
      console.warn(`[CanvasRoot] Cloud save skipped — payload too large (${(reduced.payloadLength / 1024 / 1024).toFixed(1)}MB) even after stripping images and computed output`)
      return { ok: false, reason: 'too-large' }
    }
    if (reduced.strippedImages || reduced.strippedComputed) {
      console.warn(`[CanvasRoot] Cloud save using stripped snapshot (${(reduced.payloadLength / 1024).toFixed(0)}KB; images=${reduced.strippedImages}, computed=${reduced.strippedComputed})`)
    }
    const res = await fetch('/api/canvas/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: reduced.payload,
    })
    return await readCloudSaveResponse(res, canvasId, reduced)
  } catch (e) {
    console.warn('[CanvasRoot] Cloud save failed:', e.message)
    return { ok: false, reason: 'error' }
  }
}

/**
 * The vault rev when it is this window's own hidden-window beacon save (A6-629),
 * else null. A beacon gets no answer, so the window checks the vault holds
 * exactly what it sent before it carries on from that rev.
 */
export async function ownBeaconRev(canvasId, remoteRev, knownRev, sentBeacons) {
  if (!mayBeOwnBeacon(sentBeacons, remoteRev, knownRev)) return null
  const loaded = await cloudLoadCanvas(canvasId)
  if (loaded.status !== 'found') return null
  return isOwnBeacon(sentBeacons, loaded.updatedAt, knownRev, loaded.snapshot) ? loaded.updatedAt : null
}

/**
 * cloudSaveCanvas, plus one retry when the vault turned down the save only
 * because this window's own beacon landed in between (A6-629): a beacon sent
 * while hidden can still be on its way when the next ordinary save starts.
 */
export async function saveAfterOwnBeacon(canvasId, snapshot, options, sentBeacons) {
  const result = await cloudSaveCanvas(canvasId, snapshot, options)
  if (result.reason !== 'conflict') return result
  const ownRev = await ownBeaconRev(canvasId, result.updatedAt, options.baseUpdatedAt, sentBeacons)
  if (!ownRev) return result
  return cloudSaveCanvas(canvasId, snapshot, { ...options, baseUpdatedAt: ownRev })
}

function isCloudNewerThanKnown(cloudUpdatedAt, knownCloudUpdatedAt) {
  return isRemoteNewer(cloudUpdatedAt, knownCloudUpdatedAt)
}

function isNativeSnapshot(snapshot) {
  return snapshot.version != null && snapshot.shapes != null
}

/**
 * A debounced save that finished its version check after the person moved to
 * another board: the snapshot still belongs to cloudId, so save it unless the
 * check failed or the vault holds something newer.
 */
async function saveForBoardLeft(cloudId, snapshot, version, options) {
  if (version.status === 'error') return
  if (version.status === 'found' && isCloudNewerThanKnown(version.updatedAt, options.baseUpdatedAt)) return
  await cloudSaveCanvas(cloudId, snapshot, options)
}

/**
 * The three steps every vault save shares, for one save path. label names the
 * path in console warnings ('Cloud save', 'History flush'). ctx holds the
 * component's refs and state setters.
 */
export function vaultSaveSteps(label, ctx) {
  const {
    cloudWritesEnabledRef, saveStatusTimer, lastKnownCloudUpdatedAtRef, localSaveSeqRef,
    setSaveStatus, raiseSyncConflict, markRuntimeDown,
  } = ctx

  // Another window saved this board: stop writing and show the banner.
  const stopForConflict = (statusMs) => {
    cloudWritesEnabledRef.current = false
    if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current)
    raiseSyncConflict()
    setSaveStatus('conflict')
    if (statusMs) saveStatusTimer.current = setTimeout(() => setSaveStatus(null), statusMs)
  }

  // True when the vault's version check says not to save now.
  const blockedByVaultVersion = (version, capturedRev) => {
    if (version.status === 'error') {
      console.warn(`[CanvasRoot] ${label} blocked — could not verify remote freshness`)
      if (isVaultUnreachable({ versionStatus: version.status })) markRuntimeDown()
      if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current)
      setSaveStatus('error')
      saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 4000)
      return true
    }
    if (version.status === 'found' && isCloudNewerThanKnown(version.updatedAt, capturedRev)) {
      console.warn(`[CanvasRoot] ${label} blocked — newer remote snapshot exists`, {
        cloudUpdatedAt: version.updatedAt,
        lastKnownCloudUpdatedAt: capturedRev,
      })
      stopForConflict(0)
      return true
    }
    return false
  }

  // The vault's answer to a save made while this board is still open.
  const finishVaultSave = (result, { capturedKey, capturedSnapshot, capturedLocalSaveSeq }) => {
    if (result.reason === 'conflict') {
      console.warn(`[CanvasRoot] ${label} blocked — server rejected stale write`)
      stopForConflict(8000)
      return
    }
    if (result.ok && result.updatedAt) {
      lastKnownCloudUpdatedAtRef.current = result.updatedAt
      // Skip the IndexedDB restamp if a newer debounced local save landed while
      // this continuation was in flight — writing capturedSnapshot now would
      // roll local persistence back to pre-edit shapes. The newer edit's own
      // cloud save will refresh the record when it completes.
      if (localSaveSeqRef.current === capturedLocalSaveSeq) {
        saveSnapshot(capturedKey, capturedSnapshot, { cloudUpdatedAt: result.updatedAt })
      }
    }
    if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current)
    if (result.ok) {
      setSaveStatus((prev) => (prev === 'error' ? null : prev))
      return
    }
    if (isVaultUnreachable({ saveReason: result.reason })) markRuntimeDown()
    setSaveStatus('error')
    saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 4000)
  }

  return { stopForConflict, blockedByVaultVersion, finishVaultSave }
}

/**
 * Shared CAS freshness check + own-beacon resolution + save + status update
 * used by both debounced autosave and coalesced history undo/redo flush.
 */
export async function runQueuedVaultSave({
  label,
  cloudId,
  capturedKey,
  capturedSnapshot,
  capturedLocalSaveSeq,
  saveIfLeft,
  stillCurrent,
  refs,
  saveCtx,
  steps,
}) {
  if (!refs.cloudWritesEnabledRef.current) return
  const saveSteps = steps || vaultSaveSteps(label, saveCtx)
  let capturedRev = refs.lastKnownCloudUpdatedAtRef.current
  const version = await cloudGetUpdatedAt(cloudId)
  if (!saveIfLeft && !stillCurrent()) return
  const ownRev = version.status === 'found'
    ? await ownBeaconRev(cloudId, version.updatedAt, capturedRev, refs.sentBeaconsRef.current)
    : null
  if (ownRev) {
    capturedRev = ownRev
    if (stillCurrent()) refs.lastKnownCloudUpdatedAtRef.current = ownRev
  }
  if (!stillCurrent()) {
    if (saveIfLeft) {
      await saveForBoardLeft(cloudId, capturedSnapshot, version, {
        baseUpdatedAt: capturedRev,
        allowEmpty: refs.cloudSaveUnlockedRef.current,
      })
    }
    return
  }
  if (saveSteps.blockedByVaultVersion(version, capturedRev)) return

  // Do not assign lastKnownCloudUpdatedAtRef from cloudGetUpdatedAt here. That timestamp
  // reflects the latest remote revision but this tab has not merged it into the editor;
  // using it as baseUpdatedAt would satisfy KV CAS while still posting stale canvas state.
  const result = await saveAfterOwnBeacon(cloudId, capturedSnapshot, {
    baseUpdatedAt: capturedRev,
    allowEmpty: refs.cloudSaveUnlockedRef.current,
  }, refs.sentBeaconsRef.current)
  // Guard after the save round-trip: past this point the refs and the
  // IndexedDB record belong to whatever canvas is now loaded, not to cloudId.
  if (!stillCurrent()) return
  saveSteps.finishVaultSave(result, { capturedKey, capturedSnapshot, capturedLocalSaveSeq })
}

/**
 * A pulled board saved in the old drawing-app format, converted. Null when it
 * cannot be read; CANCELLED when the person left the board meanwhile.
 */
async function importOldPulledSnapshot(snapshot, stillOnThisCanvas) {
  let converted = snapshot
  try {
    const { importTldrawSnapshot } = await import('../adapters/snapshotAdapter')
    if (!stillOnThisCanvas()) return CANCELLED
    converted = importTldrawSnapshot(converted)
  } catch (error) {
    console.warn('[CanvasRoot] Tldraw snapshots are not supported:', error.message)
    converted = null
  }
  if (!stillOnThisCanvas()) return CANCELLED
  return converted
}

/**
 * The vault copy to weigh against the browser copy, or null when the board
 * was left meanwhile. Always checks the vault before trusting IndexedDB: a
 * returning device can hold an older native snapshot than another device's
 * save. Accepts an optional pre-started primary load promise for parallel I/O.
 */
export async function findVaultCopy(load, localRecord, primaryResultPromise = null) {
  const { persistenceKey, cloudCanvasId, tldrawCanvasId, isCancelled } = load
  const primaryCloudKey = cloudCanvasId || persistenceKey
  let cloudResultKey = primaryCloudKey
  let cloudResult = await (primaryResultPromise || cloudLoadCanvas(primaryCloudKey))
  if (isCancelled()) return null

  // Only use legacy cloud keys when there is no local native snapshot.
  // Existing local native data wins over older TLDraw migration fallbacks
  // unless the logical cloud key already has a fresher native snapshot.
  if (!localRecord.snapshot && cloudResult.status === 'not-found') {
    const fallbackKeys = [persistenceKey, tldrawCanvasId]
      .filter(key => key && key !== primaryCloudKey)
    for (const key of fallbackKeys) {
      cloudResult = await cloudLoadCanvas(key)
      cloudResultKey = key
      if (isCancelled()) return null
      if (cloudResult.status !== 'not-found') break
    }
  }
  return { cloudResult, cloudResultKey }
}

/** After a vault save the load started: remember its rev, and stamp the browser copy while still on this board. */
function rememberVaultSave(load, result) {
  const { persistenceKey, gs, isCancelled, refs } = load
  if (result.ok && result.updatedAt) {
    refs.lastKnownCloudUpdatedAtRef.current = result.updatedAt
    if (!isCancelled() && refs.loadedKeyRef.current === persistenceKey) {
      saveSnapshot(persistenceKey, gs().getSnapshot(), { cloudUpdatedAt: result.updatedAt })
    }
  }
}

/**
 * Put the chosen snapshot, if any, on the board. Returns a promise only for the old
 * drawing-app format, which resolves to CANCELLED when the board was left
 * meanwhile; the other paths finish at once, as before the split.
 */
function applyChosenSnapshot(load, { selection, localRecord, cloudResult, cloudResultKey }) {
  const { gs, refs } = load
  if (!selection.snapshot) return undefined
  if (selection.source !== 'cloud') {
    // The store update below triggers the persistence effect; skip that
    // first pass so initial load never re-saves local data to cloud.
    refs.suppressNextSaveRef.current = true
    gs().loadSnapshot(selection.snapshot)
    console.log(`[CanvasRoot] Loaded native snapshot from IndexedDB (${selection.reason})`)
    return undefined
  }
  // Detect format: native snapshots have `version`+`shapes`; TLDraw has `store`.
  const isNativeFormat = selection.snapshot.version != null && selection.snapshot.shapes != null
  if (!isNativeFormat) return migrateOldDrawing(load, { selection, localRecord, cloudResult, cloudResultKey })
  // The store update below triggers the persistence effect; skip that
  // first pass so initial load never re-saves restored cloud data.
  refs.suppressNextSaveRef.current = true
  gs().loadSnapshot(selection.snapshot)
  if (selection.saveLocal) saveSnapshot(load.persistenceKey, selection.snapshot, { cloudUpdatedAt: cloudResult.updatedAt ?? null })
  console.log(`[CanvasRoot] Restored native snapshot from cloud (${cloudResultKey}, ${selection.reason})`)
  return undefined
}

/** A vault copy in the old drawing-app format: convert it, else keep the browser copy. */
async function migrateOldDrawing(load, { selection, localRecord, cloudResult, cloudResultKey }) {
  const { persistenceKey, cloudCanvasId, isDemo, gs, isCancelled, refs } = load
  let nativeSnap = null
  try {
    const { importTldrawSnapshot } = await import('../adapters/snapshotAdapter')
    if (isCancelled()) return CANCELLED
    nativeSnap = importTldrawSnapshot(selection.snapshot)
  } catch (error) {
    console.warn('[CanvasRoot] Tldraw snapshots are not supported:', error.message)
  }
  if (nativeSnap) {
    // The store update below triggers the persistence effect; skip that
    // first pass so initial load never re-saves migrated data to cloud.
    refs.suppressNextSaveRef.current = true
    gs().loadSnapshot(nativeSnap)
    saveSnapshot(persistenceKey, nativeSnap, { cloudUpdatedAt: cloudResult.updatedAt ?? null })
    if (!isDemo) {
      const cloudId = cloudCanvasId || persistenceKey
      trackPendingCloudSave(
        cloudId,
        cloudSaveCanvas(cloudId, nativeSnap, {
          baseUpdatedAt: cloudResult.updatedAt ?? refs.lastKnownCloudUpdatedAtRef.current,
        }).then(result => rememberVaultSave(load, result)),
      )
    }
    console.log(`[CanvasRoot] Auto-migrated TLDraw cloud snapshot → native (${cloudResultKey})`)
  } else if (localRecord.snapshot) {
    refs.suppressNextSaveRef.current = true
    gs().loadSnapshot(localRecord.snapshot)
    console.warn(`[CanvasRoot] Vault snapshot was not native; kept IndexedDB (${cloudResultKey})`)
  }
  return undefined
}

/** The runtime's saved camera and background pattern for this board. */
function applyRuntimeView(gs, view, { gridScope, gridVisible, backgroundId, viewCloudId }) {
  if (view.camera) gs().setCamera(view.camera)
  const olderChoice = view.background ? null : readCachedBoardGridMode(gridScope)
  const mode = resolveBackgroundPattern(
    { background: view.background ?? olderChoice, lastBackground: view.lastBackground },
    defaultNativeGridMode(gridVisible),
  )
  if (useBoardBackground.getState().adopt(backgroundId, mode)) {
    if (view.background) writeCachedGridMode(view.background, gridScope, { remember: false })
    if (olderChoice) postBoardView(viewCloudId, { background: olderChoice, remember: false })
  }
  if (view.lastBackground) writeCachedGridMode(view.lastBackground)
}

/**
 * Shapes can land after reset() and before the load's awaits finish. The file
 * just read is then still the empty board from before they existed: leave the
 * store alone, and do not write that empty file back. True when it kept them.
 */
function keepShapesThatLandedWhileLoading(load, selection, cloudResultKey) {
  const { persistenceKey, gs, refs } = load
  const liveShapeCount = Object.keys(gs().getSnapshot()?.shapes || {}).length
  if (!keepLiveShapesOverEmptyLoad(liveShapeCount, selection.snapshot)) return false
  const live = gs().getSnapshot()
  saveSnapshot(persistenceKey, live, { cloudUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current })
  console.log(`[CanvasRoot] Kept ${liveShapeCount} live shapes; in-flight load was empty (${cloudResultKey}, ${selection.reason})`)
  return true
}

/** Save a loaded board with shapes to the vault under its logical id. */
function registerBoardInVault(load) {
  const { persistenceKey, cloudCanvasId, gs, refs } = load
  const cloudId = cloudCanvasId || persistenceKey
  const snap = gs().getSnapshot()
  const hasContent = snap && Object.keys(snap.shapes || {}).length > 0
  if (!hasContent) return
  trackPendingCloudSave(
    cloudId,
    cloudSaveCanvas(cloudId, snap, {
      baseUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current,
    }).then(result => rememberVaultSave(load, result)),
  )
}

/**
 * Another window changed the board between this load and its leaf save: show
 * what the vault holds now. Not when this window has work of its own on the
 * board; the ordinary conflict banner covers that.
 */
async function takeNewerVaultCopy(load, cloudId, before) {
  const { persistenceKey, gs, isCancelled, refs } = load
  const latest = await cloudLoadCanvas(cloudId)
  if (isCancelled() || latest.status !== 'found' || !isNativeSnapshot(latest.snapshot)) return
  if (gs().getSnapshot().shapes !== before.shapes) return
  refs.suppressNextSaveRef.current = true
  gs().loadSnapshot(latest.snapshot)
  refs.lastKnownCloudUpdatedAtRef.current = latest.updatedAt
  saveSnapshot(persistenceKey, latest.snapshot, { cloudUpdatedAt: latest.updatedAt })
}

/**
 * Give a daily board its calendar leaf when it is due (dailyLeafSeed.js),
 * outside undo history: the person did not make it, so Cmd+Z should not take
 * it away. The vault takes the leaf and its mark first, checked against the
 * rev just loaded, and only then does the window show it. So two windows
 * opening the board give it one leaf, and every leaf on show has its mark.
 *
 * Returns whether the opened board still has something to save to the vault.
 */
async function giveDailyLeaf(load, { date, dailyStart, vaultCopy, needsVaultSave }) {
  const { persistenceKey, cloudCanvasId, gs, isCancelled, refs } = load
  const before = gs().getSnapshot()
  const leaf = leafDueOnOpen({ date, today: todayDateKey(), dailyStart, vaultCopy, board: before })
  if (!leaf.length) return needsVaultSave

  const cloudId = cloudCanvasId || persistenceKey
  const shapes = { ...before.shapes, ...Object.fromEntries(leaf.map((shape) => [shape.id, shape])) }
  const result = await trackPendingCloudSave(cloudId, cloudSaveCanvas(cloudId, { ...before, shapes, dailyLeaf: true }, {
    baseUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current,
  }))
  if (isCancelled()) return needsVaultSave
  if (!result.ok) {
    if (result.reason === 'conflict' && !needsVaultSave) await takeNewerVaultCopy(load, cloudId, before)
    return needsVaultSave
  }
  // Something can land on the board while the save is on its way.
  const landedMeanwhile = gs().getSnapshot().shapes !== before.shapes
  refs.lastKnownCloudUpdatedAtRef.current = result.updatedAt
  refs.suppressNextSaveRef.current = true
  gs().restoreShapes(leaf)
  saveSnapshot(persistenceKey, gs().getSnapshot(), { cloudUpdatedAt: result.updatedAt })
  return landedMeanwhile
}

/** Background work once a (non-demo) board is open and still current. */
function afterBoardOpened(load, needsVaultSave) {
  const { gs, refs } = load
  // Migrate any existing base64 images → Blob URLs in the background.
  // This retroactively fixes images that were added before Blob upload existed.
  // Then backfill visual summaries for images with stale/missing captions.
  import('../utils/imageUpload')
    .then((m) => {
      m.migrateExistingBase64Images(gs)
      m.backfillVisualSummaries(gs)
    })
    .catch((e) => console.warn('[ImageUpload] Migration import failed:', e.message))

  // Diagrams made while this board was not open are drawn now.
  drawDiagramsLeftToDraw(gs)

  // Ensure the canvas is registered in cloud KV with the correct logical ID.
  // This handles canvases that have local data but were never cloud-saved, or
  // were saved under the old persistenceKey format.
  if (needsVaultSave && refs.cloudWritesEnabledRef.current) registerBoardInVault(load)
}

async function runBoardLoadSequence({
  load,
  localRecordPromise,
  primaryCloudPromise,
  viewPromise,
  gridScope,
  gridVisible,
  backgroundId,
  viewCloudId,
  dailyLeafDateRef,
  dailyStartPromise,
  setIsReady,
  onReadyChangeRef,
}) {
  const { persistenceKey, cloudCanvasId, isDemo, gs, isCancelled, refs } = load
  const [localRecord, dailyStart] = await Promise.all([localRecordPromise, dailyStartPromise])
  if (isCancelled()) return

  let found = {
    cloudResult: { status: 'not-found', snapshot: null, updatedAt: null },
    cloudResultKey: cloudCanvasId || persistenceKey,
  }
  if (!isDemo) {
    found = await findVaultCopy(load, localRecord, primaryCloudPromise)
    if (!found) return
  }
  const { cloudResult, cloudResultKey } = found

  const selection = chooseInitialSnapshot({ localRecord, cloudResult })
  refs.cloudWritesEnabledRef.current = selection.cloudWritesEnabled
  refs.lastKnownCloudUpdatedAtRef.current = casBaseUpdatedAt({ localRecord, cloudResult })

  const keptLiveShapes = keepShapesThatLandedWhileLoading(load, selection, cloudResultKey)
  // Only the old drawing-app migration waits (for its converter).
  const migrating = keptLiveShapes ? null : applyChosenSnapshot(load, { selection, localRecord, cloudResult, cloudResultKey })
  if (migrating && (await migrating) === CANCELLED) return

  // The runtime's view wins over whatever camera the snapshot carried and
  // over the cached pattern. A board it has no pattern for yet takes this
  // browser's older per-board choice once (moved to the runtime), else the
  // last pattern picked anywhere.
  if (viewPromise) {
    const view = await viewPromise
    if (isCancelled()) return
    if (view.status === 'ok') applyRuntimeView(gs, view, { gridScope, gridVisible, backgroundId, viewCloudId })
  }

  const needsVaultSave = await vaultSaveAfterLeaf(load, {
    date: dailyLeafDateRef.current,
    dailyStart,
    vaultCopy: cloudResult.snapshot,
    needsVaultSave: selection.initialCloudSave || keptLiveShapes,
  })
  if (!isCancelled()) showOpenedBoard(load, { setIsReady, onReadyChangeRef, needsVaultSave })
}

/** Whether opening the board must also save it: as planned, or because the day's leaf landed beside newer work. */
function vaultSaveAfterLeaf(load, { date, dailyStart, vaultCopy, needsVaultSave }) {
  if (!date || load.isDemo || !load.refs.cloudWritesEnabledRef.current) return needsVaultSave
  return giveDailyLeaf(load, { date, dailyStart, vaultCopy, needsVaultSave })
}

/** The board is loaded: let saves through, say it is ready, and do what follows an open. */
function showOpenedBoard(load, { setIsReady, onReadyChangeRef, needsVaultSave }) {
  const { persistenceKey, isDemo, refs } = load
  refs.loadedKeyRef.current = persistenceKey
  refs.cloudSaveUnlockedRef.current = true
  setIsReady(true)
  onReadyChangeRef.current?.(true)
  if (!isDemo) afterBoardOpened(load, needsVaultSave)
}

function flushBoardOnLeave({ persistenceKey, cloudCanvasId, isDemo, gs, refs }) {
  if (refs.loadedKeyRef.current !== persistenceKey) return
  const snapshot = gs().getSnapshot()
  // Only persist if there is actual content — never overwrite good data
  // with an empty snapshot from a failed or in-progress load.
  const hasShapes = snapshot && Object.keys(snapshot.shapes || {}).length > 0
  if (!hasShapes) return

  refs.localSaveSeqRef.current += 1
  const capturedKey = persistenceKey
  const capturedCloudId = cloudCanvasId || persistenceKey
  const capturedSnapshot = snapshot
  const capturedRev = refs.lastKnownCloudUpdatedAtRef.current
  const capturedSeq = refs.localSaveSeqRef.current
  saveSnapshot(capturedKey, capturedSnapshot, { cloudUpdatedAt: capturedRev })
  if (isDemo || !refs.cloudWritesEnabledRef.current) return

  refs.cloudSaveQueueRef.current = trackPendingCloudSave(
    capturedCloudId,
    refs.cloudSaveQueueRef.current
      .then(async () => {
        const result = await cloudSaveCanvas(capturedCloudId, capturedSnapshot, {
          baseUpdatedAt: capturedRev,
          allowEmpty: refs.cloudSaveUnlockedRef.current,
        })
        if (!result.ok) {
          console.warn(`[CanvasRoot] Navigate vault flush skipped (${capturedCloudId}, ${result.reason || 'error'})`)
          return
        }
        if (result.updatedAt) {
          saveSnapshot(capturedKey, capturedSnapshot, { cloudUpdatedAt: result.updatedAt })
          if (refs.loadedKeyRef.current === capturedKey && refs.localSaveSeqRef.current === capturedSeq) {
            refs.lastKnownCloudUpdatedAtRef.current = result.updatedAt
          }
        }
      })
      .catch((error) => {
        console.warn('[CanvasRoot] Navigate vault flush failed:', error.message)
      }),
  )
}

function sendBeaconFlush({ persistenceKey, cloudCanvasId, snapshot, refs }) {
  refs.pendingUndoFlushRef.current.cancel()
  if (refs.cloudSaveTimer.current) clearTimeout(refs.cloudSaveTimer.current)
  const shapeCount = snapshot ? Object.keys(snapshot.shapes || {}).length : 0
  if (shapeCount === 0 && !refs.cloudSaveUnlockedRef.current) {
    console.warn(`[CanvasRoot] sendBeacon cloud flush skipped — empty snapshot (${cloudCanvasId || persistenceKey})`)
    return
  }
  try {
    const beaconReduced = reduceSnapshotForCloudSave(snapshot, {
      maxBytes: SENDBEACON_MAX_BYTES,
      // Never empty image src or drop last-good SVG to fit 60KB —
      // that overwrites a fuller KV snapshot and can wipe photos
      // on the next device (A6-430). Skip the beacon instead.
      allowImageStrip: false,
      allowComputedStrip: false,
      wrap: (snap) => {
        const beaconBody = {
          canvasId: cloudCanvasId || persistenceKey,
          snapshot: snap,
        }
        if (typeof refs.lastKnownCloudUpdatedAtRef.current === 'string' && refs.lastKnownCloudUpdatedAtRef.current.length > 0) {
          beaconBody.baseUpdatedAt = refs.lastKnownCloudUpdatedAtRef.current
        }
        return beaconBody
      },
    })
    if (beaconReduced.stillTooLarge) {
      console.warn(`[CanvasRoot] sendBeacon skipped — payload ${(beaconReduced.payloadLength / 1024).toFixed(0)}KB exceeds 60KB; leaving previous cloud snapshot intact`)
      return
    }
    const queued = navigator.sendBeacon('/api/canvas/save', new Blob([beaconReduced.payload], { type: 'application/json' }))
    if (queued) refs.sentBeaconsRef.current = rememberBeacon(refs.sentBeaconsRef.current, beaconRecord(snapshot, refs.lastKnownCloudUpdatedAtRef.current))
  } catch { /* best effort */ }
}

function useRuntimeHealthPoll({ isDemo, persistenceKey, refs, setRuntimeDown }) {
  useEffect(() => {
    if (isDemo) return undefined
    let cancelled = false
    const tick = async () => {
      const healthOk = await probeRuntimeHealth()
      if (cancelled) return
      const next = nextRuntimeDownState(refs.runtimeDownRef.current, healthOk)
      refs.runtimeDownRef.current = next.runtimeDown
      setRuntimeDown(next.runtimeDown)
      if (next.shouldReplay) refs.replayVaultRef.current()
    }
    tick()
    const id = setInterval(tick, RUNTIME_HEALTH_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [isDemo, persistenceKey, refs, setRuntimeDown])
}

function useBoardLoadEffect({
  persistenceKey,
  tldrawCanvasId,
  cloudCanvasId,
  isDemo,
  gridScope,
  gridVisible,
  cachedGridMode,
  dailyLeafDateRef,
  onReadyChangeRef,
  gs,
  refs,
  setSyncConflict,
  setSaveStatus,
  setIsReady,
}) {
  useEffect(() => {
    if (!persistenceKey) return
    let cancelled = false
    refs.loadedKeyRef.current = null
    refs.cloudSaveUnlockedRef.current = false
    refs.suppressNextSaveRef.current = false
    refs.cloudWritesEnabledRef.current = !isDemo
    refs.lastKnownCloudUpdatedAtRef.current = null
    refs.sentBeaconsRef.current = []
    setSyncConflict(false)
    setSaveStatus(null)
    setIsReady(false)
    onReadyChangeRef.current?.(false)
    gs().reset()
    // The undo steps belong to the board that just left the store (A6-660).
    // Cleared here, not on the way out: its editors may still record a last
    // step while they unmount, and nothing has been done on this board yet.
    history.clear()

    const viewCloudId = cloudCanvasId || persistenceKey
    const backgroundId = gridScope.canvasId
    useBoardBackground.getState().open(backgroundId, cachedGridMode, (mode) => {
      writeCachedGridMode(mode, gridScope, { remember: !isDemo })
      if (!isDemo) postBoardView(viewCloudId, { background: mode })
    })

    // Start local IDB read, runtime view fetch, and primary vault fetch in parallel at t=0.
    const localRecordPromise = loadSnapshotRecord(persistenceKey)
    const viewPromise = isDemo ? null : fetchBoardView(viewCloudId)
    const primaryCloudPromise = isDemo ? null : startPrimaryCloudLoad(viewCloudId, () => cancelled)
    const dailyStartPromise = dailyLeafDateRef.current && !isDemo ? fetchDailyStart() : null

    const load = {
      persistenceKey,
      cloudCanvasId,
      tldrawCanvasId,
      isDemo,
      gs,
      isCancelled: () => cancelled,
      refs,
    }

    runBoardLoadSequence({
      load,
      localRecordPromise,
      primaryCloudPromise,
      viewPromise,
      gridScope,
      gridVisible,
      backgroundId,
      viewCloudId,
      dailyLeafDateRef,
      dailyStartPromise,
      setIsReady,
      onReadyChangeRef,
    })

    // On cleanup: persist current state (including camera). IndexedDB is
    // write-behind; the vault file is source of truth. SPA route changes do
    // not fire beforeunload, and the debounced vault timer is cleared here,
    // so a second browser (or a recycle of this one) would reload an empty
    // board unless we flush /api/canvas/save with the captured snapshot.
    return () => {
      cancelled = true
      onReadyChangeRef.current?.(false)
      dismissUndoFeedback()
      useBoardBackground.getState().close(backgroundId)
      flushBoardOnLeave({ persistenceKey, cloudCanvasId, isDemo, gs, refs })
    }
  }, [persistenceKey, tldrawCanvasId, cloudCanvasId, isDemo]) // eslint-disable-line react-hooks/exhaustive-deps
}

function useCameraViewSaveEffect({ isReady, isDemo, persistenceKey, cloudCanvasId, refs }) {
  useEffect(() => {
    if (!isReady || isDemo || !persistenceKey) return undefined
    const cloudId = cloudCanvasId || persistenceKey
    let pending = null
    let timer = null
    const flush = (options) => {
      clearTimeout(timer)
      if (!pending) return
      const camera = pending
      pending = null
      postBoardView(cloudId, { camera }, options)
    }
    const unsubscribe = useCanvasStore.subscribe(s => s.camera, (camera) => {
      if (refs.loadedKeyRef.current !== persistenceKey) return
      pending = camera
      clearTimeout(timer)
      timer = setTimeout(() => flush(), CAMERA_SAVE_DEBOUNCE_MS)
    })
    const onPageHide = () => flush({ unloading: true })
    window.addEventListener('pagehide', onPageHide)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', onPageHide)
      flush()
    }
  }, [isReady, isDemo, persistenceKey, cloudCanvasId, refs])
}

function useAutosaveEffect({
  persistenceKey,
  cloudCanvasId,
  isDemo,
  shapesMap,
  pages,
  currentPageId,
  gs,
  onShapesChange,
  refs,
  saveCtx,
}) {
  useEffect(() => {
    // The load's own store update lands before the board is marked loaded
    // (the view fetch sits in between). Spend the skip on it here, or it
    // swallows the person's first edit instead.
    if (refs.suppressNextSaveRef.current) {
      refs.suppressNextSaveRef.current = false
      return
    }
    if (!persistenceKey || refs.loadedKeyRef.current !== persistenceKey) return

    const steps = vaultSaveSteps('Cloud save', saveCtx)
    const { saveTimer, cloudSaveTimer, saveStatusTimer } = refs

    scheduleWhenNotDrawing(saveTimer, SAVE_DEBOUNCE_MS, () => {
      const snapshot = gs().getSnapshot()
      refs.localSaveSeqRef.current += 1
      saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current })
      onShapesChange?.(snapshot)
      if (!isDemo && refs.cloudWritesEnabledRef.current) {
        scheduleWhenNotDrawing(cloudSaveTimer, CLOUD_SAVE_DEBOUNCE_MS, () => {
          const cloudId = cloudCanvasId || persistenceKey
          const queuedSave = refs.cloudSaveQueueRef.current.then(async () => {
            // Capture before any await: if the user navigates while the version
            // check is in flight, a late gs().getSnapshot() would read the next
            // board's shapes and save them under this cloudId (A6-206).
            const capturedKey = persistenceKey
            const capturedSnapshot = gs().getSnapshot()
            const capturedLocalSaveSeq = refs.localSaveSeqRef.current
            const stillCurrent = () =>
              refs.persistenceKeyRef.current === capturedKey && refs.loadedKeyRef.current === capturedKey
            await runQueuedVaultSave({
              label: 'Cloud save',
              cloudId,
              capturedKey,
              capturedSnapshot,
              capturedLocalSaveSeq,
              saveIfLeft: true,
              stillCurrent,
              refs,
              saveCtx,
              steps,
            })
          })
          refs.cloudSaveQueueRef.current = trackPendingCloudSave(cloudId, queuedSave.catch(() => {}))
        })
      }
    })
    return () => {
      clearTimeout(saveTimer.current)
      clearTimeout(cloudSaveTimer.current)
      clearTimeout(saveStatusTimer.current)
    }
  // Camera is intentionally excluded from deps — pan/zoom-only changes are
  // persisted via the camera-view effect, leave flush, and unload flush.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistenceKey, shapesMap, pages, currentPageId, isDemo])
}

function useHistoryFlushEffect({ persistenceKey, cloudCanvasId, isDemo, gs, onShapesChange, refs, saveCtx }) {
  useEffect(() => {
    const unsub = history.subscribeMutations(({ type, label }) => {
      dispatchUndoFeedback({ type, label, history })
    })
    return () => {
      unsub()
      dismissUndoFeedback()
    }
  }, [])

  useEffect(() => {
    if (!persistenceKey || isDemo) return undefined

    const steps = vaultSaveSteps('History flush', saveCtx)
    const flushHistorySnapshot = () => {
      if (refs.loadedKeyRef.current !== persistenceKey || !refs.cloudWritesEnabledRef.current) return
      if (refs.saveTimer.current) clearTimeout(refs.saveTimer.current)
      if (refs.cloudSaveTimer.current) clearTimeout(refs.cloudSaveTimer.current)

      const snapshot = gs().getSnapshot()
      refs.localSaveSeqRef.current += 1
      const capturedLocalSaveSeq = refs.localSaveSeqRef.current
      saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current })
      onShapesChange?.(snapshot)

      const cloudId = cloudCanvasId || persistenceKey
      const capturedKey = persistenceKey
      const stillCurrent = () =>
        refs.persistenceKeyRef.current === capturedKey && refs.loadedKeyRef.current === capturedKey

      const queuedSave = refs.cloudSaveQueueRef.current.then(() => runQueuedVaultSave({
        label: 'History flush',
        cloudId,
        capturedKey,
        capturedSnapshot: snapshot,
        capturedLocalSaveSeq,
        saveIfLeft: false,
        stillCurrent,
        refs,
        saveCtx,
        steps,
      }))
      refs.cloudSaveQueueRef.current = trackPendingCloudSave(cloudId, queuedSave.catch(() => {}))
    }

    const coalesced = createCoalescedFlush(flushHistorySnapshot, UNDO_FLUSH_COALESCE_MS)
    refs.pendingUndoFlushRef.current = coalesced

    const unsub = history.subscribeMutations(({ type }) => {
      if (type !== 'undo' && type !== 'redo') return
      if (refs.loadedKeyRef.current !== persistenceKey || !refs.cloudWritesEnabledRef.current) return
      if (refs.saveTimer.current) clearTimeout(refs.saveTimer.current)
      if (refs.cloudSaveTimer.current) clearTimeout(refs.cloudSaveTimer.current)
      coalesced.schedule()
    })
    return () => {
      unsub()
      coalesced.cancel()
      refs.pendingUndoFlushRef.current = { cancel() {} }
    }
  }, [persistenceKey, cloudCanvasId, isDemo, gs, onShapesChange, refs, saveCtx])
}

function useUnloadFlushEffect({ persistenceKey, cloudCanvasId, isDemo, gs, refs }) {
  useEffect(() => {
    if (!persistenceKey) return undefined
    const flushOnUnload = () => {
      if (refs.loadedKeyRef.current !== persistenceKey) return
      const snapshot = gs().getSnapshot()
      refs.localSaveSeqRef.current += 1
      saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current })
      if (!isDemo && refs.cloudWritesEnabledRef.current) {
        sendBeaconFlush({ persistenceKey, cloudCanvasId, snapshot, refs })
      }
    }
    const flushOnHide = () => {
      if (document.visibilityState !== 'hidden') return
      flushOnUnload()
    }
    document.addEventListener('visibilitychange', flushOnHide)
    window.addEventListener('pagehide', flushOnUnload)
    window.addEventListener('beforeunload', flushOnUnload)
    return () => {
      document.removeEventListener('visibilitychange', flushOnHide)
      window.removeEventListener('pagehide', flushOnUnload)
      window.removeEventListener('beforeunload', flushOnUnload)
    }
  }, [persistenceKey, cloudCanvasId, isDemo, gs, refs])
}

function useQuitSaverEffect({ persistenceKey, cloudCanvasId, isDemo, gs, refs }) {
  useEffect(() => {
    if (!persistenceKey || isDemo) return undefined
    return registerBoardSaver(() => {
      if (refs.loadedKeyRef.current !== persistenceKey || !refs.cloudWritesEnabledRef.current) return null
      refs.pendingUndoFlushRef.current.cancel()
      const snapshot = gs().getSnapshot()
      const isEmpty = !snapshot || Object.keys(snapshot.shapes || {}).length === 0
      if (isEmpty && !refs.cloudSaveUnlockedRef.current) return null
      const cloudId = cloudCanvasId || persistenceKey
      refs.localSaveSeqRef.current += 1
      const seq = refs.localSaveSeqRef.current
      saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current })
      // Queued behind any save already on its way, so it builds on that save's result.
      const saved = refs.cloudSaveQueueRef.current.then(async () => {
        const result = await cloudSaveCanvas(cloudId, snapshot, {
          baseUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current,
          allowEmpty: refs.cloudSaveUnlockedRef.current,
        })
        if (!result.ok || !result.updatedAt) return
        if (refs.loadedKeyRef.current !== persistenceKey || refs.localSaveSeqRef.current !== seq) return
        refs.lastKnownCloudUpdatedAtRef.current = result.updatedAt
        saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: result.updatedAt })
      })
      refs.cloudSaveQueueRef.current = trackPendingCloudSave(cloudId, saved.catch(() => {}))
      return saved
    })
  }, [persistenceKey, cloudCanvasId, isDemo, gs, refs])
}

function buildPullHelpers({ capturedKey, cloudId, stillOnThisCanvas, gs, refs, setSaveStatus, setSyncConflict }) {
  const showPullError = () => {
    setSaveStatus('error')
    refs.saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 4000)
  }

  // Send the kept shapes up too, so the vault holds them as well.
  const saveKeptShapes = (hydrated) => {
    trackPendingCloudSave(
      cloudId,
      cloudSaveCanvas(cloudId, hydrated, {
        baseUpdatedAt: refs.lastKnownCloudUpdatedAtRef.current,
      }).then((saveResult) => {
        if (!stillOnThisCanvas()) return
        if (saveResult.ok && saveResult.updatedAt) {
          refs.lastKnownCloudUpdatedAtRef.current = saveResult.updatedAt
          saveSnapshot(capturedKey, gs().getSnapshot(), { cloudUpdatedAt: saveResult.updatedAt })
        }
      }),
    )
  }

  const applyPulledSnapshot = (snapshot, result) => {
    // Keep this window's unsaved shapes: they exist only here, and the
    // vault copy alone would drop them (A6-420, A6-629).
    const localSnap = gs().getSnapshot()
    const { snapshot: hydrated, kept: merged } = keepUnsavedShapesOnPull(snapshot, localSnap)

    const pulledRev = result.updatedAt ?? null
    refs.suppressNextSaveRef.current = true
    gs().loadSnapshot(hydrated)
    refs.lastKnownCloudUpdatedAtRef.current = pulledRev
    refs.cloudWritesEnabledRef.current = true
    setSyncConflict(false)
    saveSnapshot(capturedKey, hydrated, { cloudUpdatedAt: pulledRev })
    if (merged > 0 && stillOnThisCanvas()) saveKeptShapes(hydrated)
    if (refs.saveStatusTimer.current) clearTimeout(refs.saveStatusTimer.current)
    setSaveStatus('pulled')
    refs.saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 2000)
  }

  return { showPullError, applyPulledSnapshot }
}

function usePullLatestCallback({ persistenceKey, cloudCanvasId, isDemo, gs, refs, setSaveStatus, setSyncConflict }) {
  return useCallback(async () => {
    if (!persistenceKey || isDemo) return

    const capturedKey = persistenceKey
    const cloudId = cloudCanvasId || capturedKey
    const stillOnThisCanvas = () =>
      refs.persistenceKeyRef.current === capturedKey && refs.loadedKeyRef.current === capturedKey

    const { showPullError, applyPulledSnapshot } = buildPullHelpers({
      capturedKey, cloudId, stillOnThisCanvas, gs, refs, setSaveStatus, setSyncConflict,
    })

    if (!stillOnThisCanvas()) return
    if (refs.saveStatusTimer.current) clearTimeout(refs.saveStatusTimer.current)
    setSaveStatus('loading')
    try {
      const result = await cloudLoadCanvas(cloudId)
      if (!stillOnThisCanvas()) return

      if (result.status !== 'found' || !result.snapshot) {
        showPullError()
        return
      }

      let snapshot = result.snapshot
      if (!isNativeSnapshot(snapshot)) {
        snapshot = await importOldPulledSnapshot(snapshot, stillOnThisCanvas)
        if (snapshot === CANCELLED) return
      }

      if (!snapshot) {
        showPullError()
        return
      }

      if (!stillOnThisCanvas()) return
      applyPulledSnapshot(snapshot, result)
    } catch (e) {
      if (!stillOnThisCanvas()) return
      console.warn('[CanvasRoot] Pull latest failed:', e.message)
      showPullError()
    }
  }, [persistenceKey, cloudCanvasId, isDemo, gs, refs, setSaveStatus, setSyncConflict])
}

/**
 * Composes all canvas load, autosave, history-flush, beacon/quit flush,
 * health-poll, conflict-pull, and camera-view save effects for CanvasRoot.
 */
export function useCanvasPersistence({
  persistenceKey,
  tldrawCanvasId,
  cloudCanvasId,
  isDemo,
  gridScope,
  gridVisible,
  cachedGridMode,
  dailyLeafDateRef,
  onReadyChangeRef,
  onShapesChange,
  shapesMap,
  pages,
  currentPageId,
  gs,
}) {
  const [isReady, setIsReady] = useState(false)
  const [saveStatus, setSaveStatus] = useState(null)
  const [syncConflict, setSyncConflict] = useState(false)
  const [runtimeDown, setRuntimeDown] = useState(false)
  const [syncConflictDismissed, setSyncConflictDismissed] = useState(false)
  const [runtimeDownDismissed, setRuntimeDownDismissed] = useState(false)

  const saveStatusTimer = useRef(null)
  const pendingUndoFlushRef = useRef({ cancel() {} })
  const runtimeDownRef = useRef(false)
  const replayVaultRef = useRef(async () => {})
  const loadedKeyRef = useRef(null)
  const cloudSaveUnlockedRef = useRef(false)
  const persistenceKeyRef = useRef(persistenceKey)
  persistenceKeyRef.current = persistenceKey
  const suppressNextSaveRef = useRef(false)
  const cloudWritesEnabledRef = useRef(true)
  const lastKnownCloudUpdatedAtRef = useRef(null)
  const sentBeaconsRef = useRef([])
  const localSaveSeqRef = useRef(0)
  const cloudSaveQueueRef = useRef(Promise.resolve())
  const saveTimer = useRef(null)
  const cloudSaveTimer = useRef(null)

  const refs = useRef({
    saveStatusTimer, pendingUndoFlushRef, runtimeDownRef, replayVaultRef,
    loadedKeyRef, cloudSaveUnlockedRef, persistenceKeyRef, suppressNextSaveRef,
    cloudWritesEnabledRef, lastKnownCloudUpdatedAtRef, sentBeaconsRef,
    localSaveSeqRef, cloudSaveQueueRef, saveTimer, cloudSaveTimer,
  }).current

  const raiseSyncConflict = useCallback(() => {
    setSyncConflict(true)
    setSyncConflictDismissed(false)
  }, [])

  const markRuntimeDown = useCallback(() => {
    runtimeDownRef.current = true
    setRuntimeDown(true)
  }, [])

  const saveCtx = useRef({
    cloudWritesEnabledRef, saveStatusTimer, lastKnownCloudUpdatedAtRef, localSaveSeqRef,
    setSaveStatus, raiseSyncConflict, markRuntimeDown,
  }).current

  useEffect(() => {
    if (!runtimeDown) setRuntimeDownDismissed(false)
  }, [runtimeDown])

  useEffect(() => {
    if (!syncConflict) setSyncConflictDismissed(false)
  }, [syncConflict])

  replayVaultRef.current = async () => {
    if (!persistenceKey || isDemo || !cloudWritesEnabledRef.current) return
    const snapshot = gs().getSnapshot()
    const cloudId = cloudCanvasId || persistenceKey
    const result = await cloudSaveCanvas(cloudId, snapshot, {
      baseUpdatedAt: lastKnownCloudUpdatedAtRef.current,
      allowEmpty: cloudSaveUnlockedRef.current,
    })
    if (result.reason === 'conflict') {
      cloudWritesEnabledRef.current = false
      raiseSyncConflict()
      setSaveStatus('conflict')
      return
    }
    if (result.ok && result.updatedAt) {
      lastKnownCloudUpdatedAtRef.current = result.updatedAt
      saveSnapshot(persistenceKey, snapshot, { cloudUpdatedAt: result.updatedAt })
      setSaveStatus('saved')
    }
  }

  useEffect(() => {
    window.__setRuntimeDown = (down) => {
      runtimeDownRef.current = Boolean(down)
      setRuntimeDown(Boolean(down))
    }
    window.__raiseSyncConflict = () => {
      raiseSyncConflict()
      setSaveStatus('conflict')
    }
    return () => {
      delete window.__setRuntimeDown
      delete window.__raiseSyncConflict
    }
  }, [raiseSyncConflict])

  useRuntimeHealthPoll({ isDemo, persistenceKey, refs, setRuntimeDown })
  useBoardLoadEffect({
    persistenceKey, tldrawCanvasId, cloudCanvasId, isDemo, gridScope, gridVisible,
    cachedGridMode, dailyLeafDateRef, onReadyChangeRef, gs, refs, setSyncConflict,
    setSaveStatus, setIsReady,
  })
  useCameraViewSaveEffect({ isReady, isDemo, persistenceKey, cloudCanvasId, refs })
  useAutosaveEffect({
    persistenceKey, cloudCanvasId, isDemo, shapesMap, pages, currentPageId,
    gs, onShapesChange, refs, saveCtx,
  })
  useHistoryFlushEffect({ persistenceKey, cloudCanvasId, isDemo, gs, onShapesChange, refs, saveCtx })
  useUnloadFlushEffect({ persistenceKey, cloudCanvasId, isDemo, gs, refs })
  useQuitSaverEffect({ persistenceKey, cloudCanvasId, isDemo, gs, refs })
  const handlePullLatest = usePullLatestCallback({
    persistenceKey, cloudCanvasId, isDemo, gs, refs, setSaveStatus, setSyncConflict,
  })

  return {
    isReady,
    saveStatus,
    syncConflict,
    runtimeDown,
    syncConflictDismissed,
    setSyncConflictDismissed,
    runtimeDownDismissed,
    setRuntimeDownDismissed,
    handlePullLatest,
  }
}
