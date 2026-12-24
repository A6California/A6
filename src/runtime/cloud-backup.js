import { isConnected, readCloudAuth } from '../sync/cloud-auth.js'
import { isNightlyDue } from '../sync/cloud-push.js'
import { readSyncState } from '../sync/cloud-sync.js'
import { syncOnce } from './cloud-http.js'

/**
 * The job runner's nightly hook: after 03:30 local, once a day, back up the
 * vault's changed boards to A6 Beta. A Mac that was asleep or closed catches
 * up on the next scan after launch. Does nothing until the person connects.
 */
export function createNightlyBackup(vaultRoot, ctx = {}, log = console) {
  return async function backupIfDue(now = new Date()) {
    if (!isConnected(await readCloudAuth(vaultRoot, ctx))) return null
    const state = await readSyncState(vaultRoot, ctx.env, ctx.platform)
    if (!isNightlyDue(state, now)) return null
    const result = await syncOnce(vaultRoot, { fetchImpl: ctx.cloudFetch || globalThis.fetch, reason: 'nightly', now: () => now }, ctx)
    const run = result.lastRun
    log.info?.(`[a6 backup] ${run.created + run.updated} board(s) up, ${run.sideCopies} side cop${run.sideCopies === 1 ? 'y' : 'ies'}, ${run.errors} error(s)`)
    return result
  }
}
