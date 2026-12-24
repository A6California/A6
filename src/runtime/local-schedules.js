import { scanDueRecipes } from '../../server/agent-v2/recipes/recipeScheduler.js'
import { acquireRecipeRunLock } from '../../server/agent-v2/recipes/recipeStore.js'

/**
 * Local schedules (recipes such as the morning briefing).
 *
 * - What the person asked for lives in the vault (`.a6/schedules.json`, via
 *   the vault-kv adapter); run history, locks and jobs stay in app-data.
 * - The local job runner calls `scanSchedules` once when it takes the lease
 *   (launch) and then every minute. A due run becomes a normal queued job.
 * - The shared rule is "today, once, if the time has passed and it has not
 *   run": a schedule missed while A6 was closed runs once on the next launch
 *   that day, and earlier days are not backfilled.
 * - Schedules run only while A6 is open. There is no login item.
 */

export const SCAN_INTERVAL_MS = 60_000
const LOCAL_USER = 'local'

/** Enqueue every schedule that is due now. Never throws; returns the shared scan results. */
export async function scanSchedules(kv, now = new Date(), { log = console } = {}) {
  try {
    return await scanDueRecipes(kv, now)
  } catch (error) {
    log.warn?.(`[a6 schedules] scan: ${error.message}`)
    return []
  }
}

/**
 * A scheduled run that failed is not retried the same day. The shared step
 * frees the day's lock so hosted can retry; locally that would mean a paid
 * retry every minute until midnight. The failure still shows as a line.
 */
export async function holdFailedRun(kv, job) {
  if (job?.jobType !== 'recipe' || job.preview || job.status !== 'failed') return false
  const recipeId = job.userRecipeId || job.recipeId
  if (!recipeId || !job.targetDate) return false
  await acquireRecipeRunLock(kv, job.userId || LOCAL_USER, recipeId, job.targetDate)
  return true
}
