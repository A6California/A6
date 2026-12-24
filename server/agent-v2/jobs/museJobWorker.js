/**
 * One durable step per invocation — designed for cron / manual tick.
 * Advances research → synthesis → canvasQueue population.
 */

import { getEmJob, saveEmJob, PENDING_QUEUE_KEY, JOB_TTL_SECONDS } from './museJobStore.js'
import { advanceEmJobOneStep } from './museJobStepLogic.js'
import { resolveOpenRouterApiKeyForUser } from '../../account/openRouterKeyHelpers.js'
import { jobNeedsOpenRouterKey } from './museJobOpenRouterPolicy.js'

const BOARD_ACTIVE_PREFIX = 'em-board-active:'

export function boardActiveKey(userId, surfaceId) {
  return `${BOARD_ACTIVE_PREFIX}${userId}:${surfaceId}`
}

/**
 * Pop one pending ref, run a single step, re-queue if more work remains.
 * @param {import('@vercel/kv').VercelKV} kv
 * @returns {Promise<{ didWork: boolean, jobId?: string, phase?: string, error?: string }>}
 */
/** @internal exported for tests — Upstash may return objects or JSON strings from lists */
export function parseQueueRef(raw) {
  if (raw == null || raw === '') return null
  if (typeof raw === 'object') return raw
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  return null
}

function serializeQueueRef(raw) {
  return typeof raw === 'string' ? raw : JSON.stringify(raw)
}

function isJobStopped(job) {
  return job.status === 'done' || job.status === 'failed' || Boolean(job.delivery?.discardedAt)
}

async function isJobDiscarded(kv, userId, jobId) {
  const latest = await getEmJob(kv, userId, jobId).catch(() => null)
  return Boolean(latest?.delivery?.discardedAt)
}

async function getActiveBoardJobId(kv, userId, surfaceId) {
  if (!surfaceId) return null
  const activeId = await kv.get(boardActiveKey(userId, surfaceId)).catch(() => null)
  if (!activeId || typeof activeId !== 'string') return null
  const activeJob = await getEmJob(kv, userId, activeId)
  if (!activeJob || isJobStopped(activeJob)) {
    await kv.del(boardActiveKey(userId, surfaceId)).catch(() => {})
    return null
  }
  return activeId
}

async function claimBoardActive(kv, userId, surfaceId, jobId) {
  if (!surfaceId || !jobId) return
  await kv.set(boardActiveKey(userId, surfaceId), jobId, { ex: JOB_TTL_SECONDS }).catch(() => {})
}

export async function releaseBoardActive(kv, userId, surfaceId, jobId) {
  if (!surfaceId || !jobId) return
  const current = await kv.get(boardActiveKey(userId, surfaceId)).catch(() => null)
  if (current === jobId) {
    await kv.del(boardActiveKey(userId, surfaceId)).catch(() => {})
  }
}

async function hasRunningSiblingInQueue(kv, userId, surfaceId, skipJobId) {
  if (!surfaceId || typeof kv.lrange !== 'function') return false
  const rawRefs = await kv.lrange(PENDING_QUEUE_KEY, 0, -1).catch(() => [])
  for (const raw of rawRefs || []) {
    const parsed = parseQueueRef(raw)
    if (!parsed || parsed.userId !== userId || parsed.jobId === skipJobId) continue
    const other = await getEmJob(kv, parsed.userId, parsed.jobId)
    if (other && other.surfaceId === surfaceId && !isJobStopped(other) && other.status === 'running') {
      await claimBoardActive(kv, userId, surfaceId, other.jobId)
      return true
    }
  }
  return false
}

async function isBlockedByBoard(kv, job, deferredBoards) {
  if (!job?.surfaceId) return false
  const boardKey = `${job.userId}:${job.surfaceId}`
  if (job.status === 'queued' && deferredBoards.has(boardKey)) return true
  const activeId = await getActiveBoardJobId(kv, job.userId, job.surfaceId)
  if (activeId && activeId !== job.jobId) return true
  if (job.status === 'queued') {
    return hasRunningSiblingInQueue(kv, job.userId, job.surfaceId, job.jobId)
  }
  return false
}

async function restoreDeferred(kv, deferred) {
  for (let i = deferred.length - 1; i >= 0; i -= 1) {
    if (typeof kv.lpush === 'function') {
      await kv.lpush(PENDING_QUEUE_KEY, deferred[i])
    } else {
      await kv.rpush(PENDING_QUEUE_KEY, deferred[i])
    }
  }
}

async function inspectQueuedRef(kv, ref, now, seen, deferredBoards) {
  const parsed = parseQueueRef(ref)
  if (!parsed) return { kind: 'outcome', outcome: { didWork: true, error: 'bad_queue_ref' } }
  const { userId, jobId } = parsed
  if (!userId || !jobId) return { kind: 'outcome', outcome: { didWork: false, error: 'missing_ids' } }

  const key = `${userId}:${jobId}`
  if (seen.has(key)) return { kind: 'drop' }
  seen.add(key)

  const job = await getEmJob(kv, userId, jobId)
  if (!job) return { kind: 'outcome', outcome: { didWork: false, error: 'job_missing' } }
  if (isJobStopped(job)) {
    await releaseBoardActive(kv, userId, job.surfaceId, jobId)
    return { kind: 'outcome', outcome: { didWork: true, jobId, phase: job.phase, error: 'already_finished' } }
  }
  if (job.lockUntil && now < job.lockUntil) {
    if (job.surfaceId) deferredBoards.add(`${userId}:${job.surfaceId}`)
    return { kind: 'defer', raw: serializeQueueRef(ref), skipped: { didWork: false, jobId, phase: job.phase, error: 'locked' } }
  }
  if (await isBlockedByBoard(kv, job, deferredBoards)) {
    if (job.surfaceId) deferredBoards.add(`${userId}:${job.surfaceId}`)
    return { kind: 'defer', raw: serializeQueueRef(ref), skipped: { didWork: false, jobId, phase: job.phase, error: 'board_busy' } }
  }
  return { kind: 'run', entry: { userId, jobId, job } }
}

async function popRunnableEntry(kv, now) {
  const deferred = []
  const seen = new Set()
  const deferredBoards = new Set()
  let lastSkipped = null

  for (;;) {
    const ref = await kv.lpop(PENDING_QUEUE_KEY)
    if (ref == null || ref === '') break
    const checked = await inspectQueuedRef(kv, ref, now, seen, deferredBoards)
    if (checked.kind === 'drop') continue
    if (checked.kind === 'defer') {
      deferred.push(checked.raw)
      lastSkipped = lastSkipped || checked.skipped
      continue
    }
    await restoreDeferred(kv, deferred)
    return checked.kind === 'run' ? { entry: checked.entry } : { outcome: checked.outcome }
  }

  await restoreDeferred(kv, deferred)
  return { outcome: lastSkipped || { didWork: false } }
}

async function runAndSaveStep(kv, { userId, jobId, job, apiKey, deps }) {
  try {
    await advanceEmJobOneStep(job, apiKey, { kv, ...deps })
    if (await isJobDiscarded(kv, userId, jobId)) {
      await releaseBoardActive(kv, userId, job.surfaceId, jobId)
      return { didWork: true, jobId, phase: 'done', cancelled: true }
    }
    job.lockUntil = 0
    await saveEmJob(kv, job)

    if (job.status !== 'done' && job.status !== 'failed') {
      await kv.rpush(PENDING_QUEUE_KEY, JSON.stringify({ userId, jobId }))
    } else {
      await releaseBoardActive(kv, userId, job.surfaceId, jobId)
    }

    return { didWork: true, jobId, phase: job.phase }
  } catch (err) {
    if (await isJobDiscarded(kv, userId, jobId)) {
      await releaseBoardActive(kv, userId, job.surfaceId, jobId)
      return { didWork: true, jobId, phase: 'done', cancelled: true }
    }
    job.status = 'failed'
    job.phase = 'done'
    job.error = err.message || String(err)
    job.lockUntil = 0
    job.logs.push(`Error: ${job.error}`)
    await saveEmJob(kv, job)
    await releaseBoardActive(kv, userId, job.surfaceId, jobId)

    return { didWork: true, jobId, error: job.error }
  }
}

export async function processNextEmJobTick(kv, deps) {
  const now = Date.now()
  const popped = await popRunnableEntry(kv, now)
  if (!popped.entry) return popped.outcome

  const { userId, jobId, job } = popped.entry
  await claimBoardActive(kv, userId, job.surfaceId, jobId)
  job.lockUntil = now + 90_000
  await saveEmJob(kv, job)

  const apiKey = await resolveOpenRouterApiKeyForUser(kv, userId)
  if (!apiKey && jobNeedsOpenRouterKey(job)) {
    job.status = 'failed'
    job.phase = 'done'
    job.error = 'No OpenRouter API key (user Settings or OPENROUTER_API_KEY)'
    job.lockUntil = 0
    job.logs.push(`Failed: ${job.error}`)
    await saveEmJob(kv, job)
    await releaseBoardActive(kv, userId, job.surfaceId, jobId)
    return { didWork: true, jobId, error: job.error }
  }

  return runAndSaveStep(kv, { userId, jobId, job, apiKey, deps })
}

/**
 * Process up to N queue entries (each may re-queue itself).
 */
export async function processEmJobBatch(kv, maxTicks = 5) {
  const results = []
  for (let i = 0; i < maxTicks; i++) {
    const r = await processNextEmJobTick(kv)
    results.push(r)
    if (!r.didWork) break
  }
  return results
}
