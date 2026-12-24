import { hydrateIncomingCloudSnapshot, mergeLocalOnlyShapes } from './cloudSavePayload.js'

const LOCAL_RECORD_VERSION = 1
export const CLOUD_FRESHNESS_SKEW_MS = 2000

function adoptCloudSnapshot(cloudSnapshot, localSnapshot, extras) {
  const { snapshot, restored, merged } = hydrateIncomingCloudSnapshot(cloudSnapshot, localSnapshot)
  return {
    source: 'cloud',
    snapshot,
    saveLocal: true,
    // Backfill unsynced local-only shapes so a second device receives sources
    // without waiting for another edit on this machine.
    initialCloudSave: merged > 0,
    cloudWritesEnabled: true,
    restoredComputed: restored,
    mergedLocalShapes: merged,
    ...extras,
  }
}

function adoptNewerLocalSnapshot(localSnapshot, cloudSnapshot, extras) {
  // Local is the newer board. Keep edits to shared ids, then add shapes that
  // exist only in cloud so a same-device reload does not drop another device's
  // new cards.
  const { snapshot, merged } = mergeLocalOnlyShapes(localSnapshot, cloudSnapshot)
  return {
    source: 'local',
    snapshot,
    saveLocal: false,
    initialCloudSave: true,
    cloudWritesEnabled: true,
    mergedCloudShapes: merged,
    ...extras,
  }
}

export function createSnapshotRecord(snapshot, savedAt = new Date().toISOString(), options = {}) {
  return {
    __a6NativeSnapshotRecord: LOCAL_RECORD_VERSION,
    savedAt,
    cloudUpdatedAt: typeof options.cloudUpdatedAt === 'string' ? options.cloudUpdatedAt : null,
    snapshot,
  }
}

export function unwrapSnapshotRecord(value) {
  if (value?.__a6NativeSnapshotRecord === LOCAL_RECORD_VERSION) {
    return {
      snapshot: value.snapshot ?? null,
      savedAt: typeof value.savedAt === 'string' ? value.savedAt : null,
      cloudUpdatedAt: typeof value.cloudUpdatedAt === 'string' ? value.cloudUpdatedAt : null,
    }
  }

  return {
    snapshot: value ?? null,
    savedAt: null,
    cloudUpdatedAt: null,
  }
}

export function parseClock(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { kind: 'rev', n: value }
  }
  const s = String(value).trim()
  if (/^\d+$/.test(s)) return { kind: 'rev', n: Number(s) }
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? { kind: 'iso', n: ms } : null
}

export function timestampMs(value) {
  return parseClock(value)?.n ?? null
}

/** Vault revs are integers; hosted A6 used ISO timestamps. */
export function isRemoteNewer(remote, known, skew = CLOUD_FRESHNESS_SKEW_MS) {
  const r = parseClock(remote)
  if (!r) return false
  const k = parseClock(known)
  if (!k) return true
  if (r.kind === 'rev' && k.kind === 'rev') return r.n > k.n
  if (r.kind === 'iso' && k.kind === 'iso') return r.n > k.n + skew
  return false
}

function snapshotShapeCount(snapshot) {
  return snapshot ? Object.keys(snapshot.shapes || {}).length : 0
}

/**
 * True when the live board already has shapes and the snapshot a load is
 * about to apply is an empty native document. That load started before those
 * shapes existed (a reference hunt places its tray while the vault read is
 * still in flight). Applying the empty file would replace them.
 * A populated board, a TLDraw store, and a missing snapshot are not this case.
 */
export function keepLiveShapesOverEmptyLoad(liveShapeCount, snapshot) {
  if (!Number.isFinite(liveShapeCount) || liveShapeCount <= 0) return false
  if (!snapshot || typeof snapshot !== 'object') return false
  if (snapshot.version == null) return false
  const shapes = snapshot.shapes
  if (!shapes || typeof shapes !== 'object' || Array.isArray(shapes)) return false
  return Object.keys(shapes).length === 0
}

function vaultLooksPopulated(snapshot) {
  if (snapshotShapeCount(snapshot) > 0) return true
  const store = snapshot?.store
  return !!(store && typeof store === 'object' && Object.keys(store).length > 0)
}

/** CAS base for the next vault write. Disk rev wins whenever the file was found. */
export function casBaseUpdatedAt({ localRecord, cloudResult }) {
  const vaultReady = cloudResult?.status === 'found' && cloudResult.snapshot
  if (vaultReady && cloudResult.updatedAt != null && cloudResult.updatedAt !== '') {
    return String(cloudResult.updatedAt)
  }
  if (localRecord?.cloudUpdatedAt != null && localRecord.cloudUpdatedAt !== '') {
    return String(localRecord.cloudUpdatedAt)
  }
  return null
}

/** Keeps the local copy as it is; it is clearly newer and nothing needs merging. */
function keepLocalSnapshot(localSnapshot, initialCloudSave, reason) {
  return {
    source: 'local',
    snapshot: localSnapshot,
    saveLocal: false,
    initialCloudSave,
    cloudWritesEnabled: true,
    reason,
  }
}

/** Both copies exist and the saved copy carries an integer vault rev. */
function chooseByVaultRev(cloudClock, localBaseClock, localSnapshot, cloudSnapshot) {
  const localShapes = snapshotShapeCount(localSnapshot)
  const vaultNewerThanLocalBase = localBaseClock?.kind === 'rev' && cloudClock.n > localBaseClock.n
  // IndexedDB is write-behind. A same-rev empty native file used to lose
  // to a stale cache. A newer empty vault is an intentional clear — do
  // not write the cache back. A TLDraw `store` (no `shapes`) is populated.
  if (!vaultLooksPopulated(cloudSnapshot) && localShapes > 0 && !vaultNewerThanLocalBase) {
    return keepLocalSnapshot(localSnapshot, true, 'vault-empty-keep-local')
  }
  if (localBaseClock?.kind === 'rev' && cloudClock.n > localBaseClock.n) {
    return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
      reason: 'cloud-newer-than-local-base',
    })
  }
  if (localBaseClock?.kind === 'rev' && cloudClock.n === localBaseClock.n) {
    return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
      reason: 'rev-equivalent-vault',
    })
  }
  return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
    reason: 'vault-rev',
  })
}

/** The saved copy has a time but the local copy does not say which saved version it started from. */
function chooseWhenLocalBaseUnknown(localMs, cloudMs, localSnapshot, cloudSnapshot) {
  if (localMs != null && localMs > cloudMs + CLOUD_FRESHNESS_SKEW_MS) {
    return adoptNewerLocalSnapshot(localSnapshot, cloudSnapshot, {
      reason: 'local-newer-base-unknown',
    })
  }
  return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
    reason: 'local-cloud-base-unknown',
  })
}

/** Last timestamp checks: saved copy moved past the local base, local is newer, or the two cannot be told apart. */
function chooseByKnownBaseTimestamps(localMs, cloudMs, localBaseCloudMs, localSnapshot, cloudSnapshot) {
  if (cloudMs != null && localBaseCloudMs != null && cloudMs > localBaseCloudMs + CLOUD_FRESHNESS_SKEW_MS) {
    return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
      reason: 'cloud-newer-than-local-base',
    })
  }

  if (localMs != null && cloudMs != null && localMs > cloudMs + CLOUD_FRESHNESS_SKEW_MS) {
    return keepLocalSnapshot(localSnapshot, true, 'local-newer')
  }

  if (localMs == null || cloudMs == null) {
    return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
      reason: 'freshness-uncomparable',
    })
  }

  return keepLocalSnapshot(localSnapshot, false, 'timestamps-equivalent')
}

/** Both copies exist and the saved copy has no vault rev: compare save times. */
function chooseByTimestamps(localRecord, cloudResult, localSnapshot, cloudSnapshot) {
  const localMs = timestampMs(localRecord.savedAt)
  const cloudMs = timestampMs(cloudResult.updatedAt)
  const localBaseCloudMs = timestampMs(localRecord.cloudUpdatedAt)

  if (cloudMs != null && (localMs == null || cloudMs > localMs + CLOUD_FRESHNESS_SKEW_MS)) {
    return adoptCloudSnapshot(cloudSnapshot, localSnapshot, {
      reason: localMs == null ? 'local-timestamp-unknown' : 'cloud-newer',
    })
  }

  if (cloudMs != null && localBaseCloudMs == null) {
    return chooseWhenLocalBaseUnknown(localMs, cloudMs, localSnapshot, cloudSnapshot)
  }

  return chooseByKnownBaseTimestamps(localMs, cloudMs, localBaseCloudMs, localSnapshot, cloudSnapshot)
}

/** Both a local copy and a saved copy exist: pick by vault rev, else by save times. */
function chooseBetweenLocalAndCloud(localRecord, cloudResult, localSnapshot, cloudSnapshot) {
  const cloudClock = parseClock(cloudResult.updatedAt)
  const localBaseClock = parseClock(localRecord.cloudUpdatedAt)
  if (cloudClock?.kind === 'rev') {
    return chooseByVaultRev(cloudClock, localBaseClock, localSnapshot, cloudSnapshot)
  }
  return chooseByTimestamps(localRecord, cloudResult, localSnapshot, cloudSnapshot)
}

/** No saved copy was found: open the local copy or an empty board, and allow saving only when the folder was readable. */
function chooseWithoutCloudSnapshot(localSnapshot, cloudKnown) {
  if (localSnapshot) {
    return {
      source: 'local',
      snapshot: localSnapshot,
      saveLocal: false,
      initialCloudSave: cloudKnown,
      cloudWritesEnabled: cloudKnown,
      reason: cloudKnown ? 'local-only' : 'cloud-freshness-unknown',
    }
  }

  return {
    source: 'empty',
    snapshot: null,
    saveLocal: false,
    initialCloudSave: false,
    cloudWritesEnabled: cloudKnown,
    reason: cloudKnown ? 'empty' : 'cloud-freshness-unknown',
  }
}

export function chooseInitialSnapshot({ localRecord, cloudResult }) {
  const localSnapshot = localRecord?.snapshot ?? null
  const cloudSnapshot = cloudResult?.snapshot ?? null
  const cloudFound = cloudResult?.status === 'found' && !!cloudSnapshot
  const cloudKnown = cloudFound || cloudResult?.status === 'not-found'

  if (cloudFound && localSnapshot) {
    return chooseBetweenLocalAndCloud(localRecord, cloudResult, localSnapshot, cloudSnapshot)
  }

  if (cloudFound) {
    return {
      source: 'cloud',
      snapshot: cloudSnapshot,
      saveLocal: true,
      initialCloudSave: false,
      cloudWritesEnabled: true,
      reason: 'cloud-only',
    }
  }

  return chooseWithoutCloudSnapshot(localSnapshot, cloudKnown)
}
