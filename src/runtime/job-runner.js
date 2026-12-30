import { JOB_KEY_PREFIX, PENDING_QUEUE_KEY, ackEmJobCanvasOps, getEmJob, newJobId, saveEmJob } from '../../server/agent-v2/jobs/museJobStore.js'
import { parseQueueRef, processNextEmJobTick, releaseBoardActive } from '../../server/agent-v2/jobs/museJobWorker.js'
import { createSurfaceStore } from '../../server/agent-v2/memory/surfaceStore.js'
import { recordSearchResults } from '../vault/research-record.js'
import { surfaceHref } from '../../shared/surfaceRoute.js'
import { displayInboxTitle } from '../lib/home-board.js'
import { appDataPaths } from '../lib/paths.js'
import { listVaultBoards } from '../storage/store.js'
import { relabelOps } from './em-labels.js'
import { createJobLease, LEASE_TTL_MS } from './job-lease.js'
import { createNightlyBackup } from './cloud-backup.js'
import { sendDiagnostics } from '../sync/diagnostics.js'
import { retryPendingBugReports } from '../sync/bug-reports.js'
import { holdFailedRun, SCAN_INTERVAL_MS, scanSchedules } from './local-schedules.js'
import { executeLocalEditionJob, scanDueEditions } from './local-editions.js'
import { checkInCardOps, checkInEventFields, takeDueCheckIns } from './check-ins.js'
import { loadModelKeys } from './keys.js'
import { cancelJobTask, noteJobPlaced, settleJobStep } from './muse-task.js'
import { formatCancelConfirmation } from './background-cancel.js'
import { readEdition, saveEdition } from '../vault/editions.js'
import { createVaultKv } from './vault-kv.js'
import { createDreamer } from './dreaming.js'
import { dreamingEnabled, editionsEnabledForVault } from './experimental-settings.js'

/**
 * Local background job runner. Runs only while A6 is open.
 *
 * `startServer` starts it and `close()` stops it, so `a6 serve` and the Mac
 * app share one runner. It drains the shared job queue (`muse-jobs-pending`)
 * with the shared worker (`processNextEmJobTick`), one tick at a time, so
 * only one job step runs at once. Enqueue pokes it, so work starts at once.
 *
 * - Lease: only the process holding `jobs.lease` in app-data runs jobs.
 * - Launch: sweep expired kv keys, then resume jobs a previous session left
 *   queued or running (once), and note results nobody placed yet (one
 *   reminder, served to the first window that asks).
 * - Schedules: scan once after launch catch-up, then every minute. A due
 *   schedule becomes a normal queued job (see local-schedules.js).
 * - Dreaming: with the same scan, write the quiet daily and weekly memory
 *   notes that are due (see dreaming.js). It runs beside the job ticks, one
 *   pass at a time, so a model call never holds up a report.
 * - Progress and arrivals go out on the runtime event stream, not the chat.
 *
 * Job state is app-data; the report itself becomes a vault file when the
 * open window places it on the board.
 */

export const IDLE_POLL_MS = 5_000
const LOCAL_USER = 'local'

export function hasPendingOps(job) {
  return (job?.canvasQueue || []).some((op) => op && !op.appliedAt)
}

export function isTerminal(job) {
  return job?.status === 'done' || job?.status === 'failed'
}

function isDiscarded(job) {
  return Boolean(job?.delivery?.discardedAt)
}

function isReadyJob(job) {
  return !isDiscarded(job) && job?.status === 'done' && hasPendingOps(job)
}

function isWaitingReminder(job) {
  return isReadyJob(job) && !job.delivery?.remindedAt
}

export { surfaceHref }

/** A rough, honest progress read from the shared job document. */
export function jobProgress(job, { queuePosition = 0 } = {}) {
  if (!job) return { phase: null, percent: 0, label: '' }
  if (job.status === 'failed') return { phase: 'failed', percent: 100, label: 'Could not finish' }
  if (job.status === 'done') return { phase: 'done', percent: 100, label: 'Ready' }
  if (queuePosition > 0 && (job.status === 'queued' || job.phase === 'queued')) {
    const label = queuePosition === 1 ? 'Up next' : `Up next (#${queuePosition})`
    return { phase: 'queued', percent: 0, label, queued: true, queuePosition }
  }
  if (job.phase === 'research') {
    const total = Math.max(1, (job.researchQueries || []).length)
    const done = Math.min(total, Number(job.researchIdx) || 0)
    return { phase: 'research', percent: Math.round(10 + (70 * done) / total), label: 'Reading sources' }
  }
  if (job.phase === 'synthesize') return { phase: 'synthesize', percent: 85, label: 'Writing the report' }
  return { phase: job.phase || 'queued', percent: 5, label: 'Starting' }
}

export function publicJob(job, progressOpts) {
  return {
    jobId: job.jobId,
    jobType: job.jobType || 'research',
    ...(job.preview ? { preview: true } : {}),
    ...(job.learnedNote ? { learnedNote: job.learnedNote } : {}),
    ...(job.webSearch ? { webSearch: job.webSearch } : {}),
    surfaceId: job.surfaceId,
    title: job.title,
    topic: job.searchSubject || job.topic || job.title,
    status: job.status,
    error: job.error || null,
    ...jobProgress(job, progressOpts),
  }
}

function compareBoardActiveJobs(a, b, queueOrder) {
  const rankA = a.status === 'running' ? 0 : 1
  const rankB = b.status === 'running' ? 0 : 1
  if (rankA !== rankB) return rankA - rankB
  const idxA = queueOrder.has(a.jobId) ? queueOrder.get(a.jobId) : Number.MAX_SAFE_INTEGER
  const idxB = queueOrder.has(b.jobId) ? queueOrder.get(b.jobId) : Number.MAX_SAFE_INTEGER
  if (idxA !== idxB) return idxA - idxB
  const timeCmp = String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  if (timeCmp !== 0) return timeCmp
  return String(a.jobId || '').localeCompare(String(b.jobId || ''))
}

function formatBoardActiveJobs(activeJobs, queueOrder) {
  const sorted = [...activeJobs].sort((a, b) => compareBoardActiveJobs(a, b, queueOrder))
  return sorted.map((job, index) => {
    const queuePosition = index > 0 && (job.status === 'queued' || job.phase === 'queued') ? index : 0
    return publicJob(job, { queuePosition })
  })
}

/** A research job's searches join its board's vault record, like an in-turn web_search. */
async function recordJobFindings(vaultRoot, job, log) {
  if (job.jobType !== 'research') return
  for (const f of job.findings || []) {
    if (!f?.sources?.length) continue
    await recordSearchResults(vaultRoot, job.surfaceId, {
      query: f.query,
      provider: f.provider,
      engine: f.engine,
      results: f.sources,
    }, { now: Date.parse(f.at) || Date.now() }).catch((error) => log.warn?.(`[research record] ${error.message}`))
  }
}

async function noteEditionDiscarded(vaultRoot, editionId) {
  if (!editionId) return
  const ed = await readEdition(vaultRoot, editionId).catch(() => null)
  if (!ed) return
  await saveEdition(vaultRoot, { ...ed, metrics: { ...ed.metrics, discarded: ed.metrics.discarded + 1 } }).catch(() => {})
}

function dailyTitle(surfaceId) {
  const key = surfaceId.slice('daily-'.length)
  const date = new Date(`${key}T12:00:00`)
  if (Number.isNaN(date.getTime())) return key
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

async function boardTitles(vaultRoot, ctx) {
  const boards = await listVaultBoards(vaultRoot, ctx).catch(() => [])
  return new Map(boards.map((board) => [
    board.canvasId,
    board.kind === 'home' ? displayInboxTitle(board.title) : board.title,
  ]))
}

function boardTitleFrom(titles, surfaceId) {
  if (surfaceId === 'home') return displayInboxTitle(titles?.get(surfaceId))
  if (titles?.has(surfaceId)) return titles.get(surfaceId)
  if (String(surfaceId).startsWith('daily-')) return dailyTitle(surfaceId)
  return String(surfaceId).replace(/^project-/, '')
}

function joinWords(parts) {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

/** "1 result waiting on Inbox", "3 results waiting on Inbox and Q4 plan". */
export function describeReminder(jobs, titles) {
  if (!jobs.length) return null
  const boards = [...new Set(jobs.map((job) => job.surfaceId))]
  const names = boards.map((id) => boardTitleFrom(titles, id))
  const count = jobs.length
  return {
    count,
    text: `${count} result${count === 1 ? '' : 's'} waiting on ${joinWords(names)}`,
    surfaceId: boards[0],
    href: surfaceHref(boards[0]),
    jobIds: jobs.map((job) => job.jobId),
  }
}

/** Build the dreamer unless explicitly disabled with `dreamer: null`. */
function makeDreamer({ dreamer, vaultRoot, ctx, kv, timeZone, log }) {
  if (dreamer === null) return null
  if (dreamer) return dreamer
  return createDreamer({
    vaultRoot,
    ctx,
    kv,
    ...(timeZone ? { timeZone } : {}),
    fetchImpl: ctx.dreamFetch !== undefined ? ctx.dreamFetch : (typeof ctx.llm === 'function' ? null : fetch),
    log,
  })
}

function resolveCloudBackup(cloudBackup, vaultRoot, ctx, log) {
  if (cloudBackup === null) return null
  if (cloudBackup !== undefined) return cloudBackup
  if (String((ctx.env || process.env).A6_CLOUD_BACKUP ?? '0') !== '1') return null
  return createNightlyBackup(vaultRoot, ctx, log)
}

function resolveDiagnostics(diagnostics, vaultRoot, ctx) {
  if (diagnostics === null) return null
  if (diagnostics !== undefined) return diagnostics
  if (String((ctx.env || process.env).A6_DIAGNOSTICS ?? '0') !== '1') return null
  return (now) => sendDiagnostics(vaultRoot, { fetchImpl: ctx.diagnosticsFetch || globalThis.fetch, now }, ctx)
}

function resolveBugReportRetry(bugReports, vaultRoot, ctx) {
  if (bugReports === null) return null
  if (bugReports !== undefined) return bugReports
  if (String((ctx.env || process.env).A6_CLOUD_BACKUP ?? '0') !== '1') return null
  return (now) => retryPendingBugReports(vaultRoot, { fetchImpl: ctx.bugReportFetch || globalThis.fetch, now }, ctx)
}

export function createJobRunner({
  vaultRoot,
  ctx = {},
  events = null,
  idleMs = IDLE_POLL_MS,
  leaseTtlMs = LEASE_TTL_MS,
  tick = processNextEmJobTick,
  scan = scanSchedules,
  scanMs = SCAN_INTERVAL_MS,
  clock = () => new Date(),
  log = console,
  timeZone = ctx.timeZone,
  dreamer = undefined,
  cloudBackup = undefined,
  diagnostics = undefined,
  bugReports = undefined,
} = {}) {
  const kv = createVaultKv(vaultRoot, ctx)
  // The shared worker resolves the key with (kv, userId); locally it is in app-data.
  kv.resolveOpenRouterApiKey = async () => (await loadModelKeys(vaultRoot, ctx)).helper || null
  const lease = createJobLease({ root: appDataPaths(vaultRoot, ctx.env, ctx.platform).root, ttlMs: leaseTtlMs })

  let running = false
  let leased = false
  let looping = null
  let pokeAgain = false
  let timer = null
  let launchReminderJobs = []
  let reminderServed = false
  let lastScanAt = null
  const stats = { ticks: 0, resumed: [], swept: 0, scans: 0, scheduled: [], dreams: [] }
  // Off until Settings → Experimental → Background dreaming, A6_DREAMING=1, or explicit `dreamer` in tests.
  const dreams = makeDreamer({ dreamer, vaultRoot, ctx, kv, timeZone, log })
  let dreaming = null
  // Nightly backup to A6 Beta: off by default; opt in with A6_CLOUD_BACKUP=1 or an explicit option.
  const backup = resolveCloudBackup(cloudBackup, vaultRoot, ctx, log)
  let backingUp = null
  // Diagnostics sharing: off by default; opt in with A6_DIAGNOSTICS=1 or an explicit option.
  const share = resolveDiagnostics(diagnostics, vaultRoot, ctx)
  let sharing = null
  // Bug report retry to a-6.org: off by default; opt in with A6_CLOUD_BACKUP=1 or an explicit option.
  const retryReports = resolveBugReportRetry(bugReports, vaultRoot, ctx)
  let retryingReports = null
  let lastReportRetryAt = 0

  const emit = (event) => events?.emit(event)

  function schedule(ms) {
    if (!running) return
    clearTimeout(timer)
    timer = setTimeout(() => { loop() }, ms)
    timer.unref?.()
  }

  async function jobKeys() {
    return kv.keys(`${JOB_KEY_PREFIX}${LOCAL_USER}:*`)
  }

  async function listJobs() {
    const jobs = []
    for (const key of await jobKeys()) {
      const job = await kv.get(key).catch(() => null)
      if (job?.jobId && job.jobType !== 'watcher') jobs.push(job)
    }
    return jobs
  }

  async function queueIndexMap() {
    const raw = await kv.lrange(PENDING_QUEUE_KEY, 0, -1).catch(() => [])
    const map = new Map()
    raw.forEach((entry, index) => {
      const parsed = parseQueueRef(entry)
      if (parsed?.jobId && !map.has(parsed.jobId)) map.set(parsed.jobId, index)
    })
    return map
  }

  async function boardActiveJobs(surfaceId) {
    const active = (await listJobs()).filter((job) => job.surfaceId === surfaceId && !isDiscarded(job) && !isTerminal(job))
    if (!active.length) return []
    return formatBoardActiveJobs(active, await queueIndexMap())
  }

  async function announceBoardProgress(surfaceId, skipJobId = null) {
    if (!surfaceId) return
    const items = await boardActiveJobs(surfaceId)
    for (const item of items) {
      if (skipJobId && item.jobId === skipJobId) continue
      emit({ type: 'job_progress', ...item })
    }
  }

  /** Once per launch: put interrupted jobs back on the queue and note unplaced results. */
  async function catchUp() {
    const queueOrder = await queueIndexMap()
    const resumed = []
    const unannounced = []
    const waiting = []
    const activeToResume = []
    for (const job of await listJobs()) {
      if (!isTerminal(job)) {
        // The lock belonged to the process that died; we hold the lease now.
        if (job.lockUntil) {
          job.lockUntil = 0
          await saveEmJob(kv, job)
        }
        activeToResume.push(job)
      } else if (!job.delivery?.finishedAt) {
        unannounced.push(job.jobId)
      } else if (isWaitingReminder(job)) {
        waiting.push(job)
      }
    }
    activeToResume.sort((a, b) => compareBoardActiveJobs(a, b, queueOrder))
    for (const job of activeToResume) {
      if (!queueOrder.has(job.jobId)) {
        await kv.rpush(PENDING_QUEUE_KEY, JSON.stringify({ userId: job.userId || LOCAL_USER, jobId: job.jobId }))
      }
      resumed.push(job.jobId)
    }
    for (const jobId of unannounced) await afterTick(jobId)
    stats.resumed = resumed
    launchReminderJobs = waiting
    if (resumed.length) log.info?.(`[a6 jobs] resumed ${resumed.length} job(s) from the last session`)
  }

  async function acquire() {
    if (leased) return true
    leased = await lease.acquire().catch((error) => {
      log.warn?.(`[a6 jobs] lease: ${error.message}`)
      return false
    })
    if (!leased) return false
    stats.swept = await kv.sweepExpired().catch(() => 0)
    await catchUp().catch((error) => log.warn?.(`[a6 jobs] catch-up: ${error.message}`))
    // Catch-up for schedules: anything due today that has not run starts now, once.
    await scanNow()
    return true
  }

  /** Enqueue schedules that are due. Only the lease holder scans. */
  async function scanNow() {
    const now = clock()
    // The interval is real elapsed time; `clock` only says what time it is for the schedules.
    lastScanAt = Date.now()
    stats.scans += 1
    const results = await scan(kv, now, { log })
    const editionResults = (await editionsEnabledForVault(vaultRoot, ctx))
      ? await scanDueEditions({ vaultRoot, kv, now, env: ctx.env || process.env, ctx, log })
      : []
    const started = [...(results || []), ...(editionResults || [])].filter((result) => result?.jobId)
    for (const result of started) stats.scheduled.push(result.jobId)
    if (started.length) log.info?.(`[a6 schedules] started ${started.length} scheduled run(s)`)
    await fireCheckIns(now)
    dream(now)
    backUp(now)
    shareDiagnostics(now)
    retryBugReports(now)
    return results
  }

  /**
   * One-off check-ins that are due: each becomes a finished job holding one card
   * for its board, announced once with `job_ready`. No model runs. Waits while
   * nothing listens to the event stream (the Mac host and the window connect a
   * moment after launch), so a check-in missed while A6 was closed is not
   * announced to nobody.
   */
  async function fireCheckIns(now) {
    if (events?.listening && !events.listening()) return []
    const due = await takeDueCheckIns(vaultRoot, now).catch((error) => {
      log.warn?.(`[a6 check-ins] ${error.message}`)
      return []
    })
    const fired = []
    for (const entry of due) {
      const job = await readyJob({
        surfaceId: entry.surfaceId,
        title: entry.words,
        jobType: 'check-in',
        operations: checkInCardOps(entry, now),
        logs: [`Check-in due ${entry.dueAt}`],
      })
      emit({ type: 'job_ready', ...publicJob(job), ...checkInEventFields(entry, now) })
      stats.checkIns = [...(stats.checkIns || []), entry.id]
      fired.push(job.jobId)
    }
    if (fired.length) log.info?.(`[a6 check-ins] fired ${fired.length}`)
    return fired
  }

  /** A finished job whose only work is ops for the open window to place. */
  async function readyJob({ surfaceId, title, operations, jobType, logs }) {
    const now = new Date().toISOString()
    const job = {
      jobId: newJobId(),
      userId: LOCAL_USER,
      surfaceId,
      jobType,
      title,
      status: 'done',
      phase: 'done',
      logs,
      canvasQueue: (operations || []).map((op, index) => ({
        opId: op.opId || `${jobType}-${index}`,
        actionType: op.actionType,
        params: op.params,
      })),
      error: null,
      lockUntil: 0,
      // Announced by the caller, once; a later launch does not announce it again.
      delivery: { finishedAt: now },
      createdAt: now,
      updatedAt: now,
    }
    await saveEmJob(kv, job)
    return job
  }

  /** Start the nightly backup if it is due. Not awaited: jobs keep ticking. */
  function backUp(now) {
    if (!backup || backingUp || !running) return backingUp
    backingUp = backup(now)
      .catch((error) => log.warn?.(`[a6 backup] ${error.message}`))
      .finally(() => { backingUp = null })
    return backingUp
  }

  /** Retry saved bug reports that failed for a passing reason. Not awaited; at most once a minute. */
  function retryBugReports(now) {
    if (!retryReports || retryingReports || !running || Date.now() - lastReportRetryAt < 60_000) return retryingReports
    lastReportRetryAt = Date.now()
    retryingReports = Promise.resolve()
      .then(() => retryReports(now))
      .catch((error) => log.warn?.(`[a6 bug reports] ${error.message}`))
      .finally(() => { retryingReports = null })
    return retryingReports
  }

  /** Send new diagnostics if sharing is on and a send is due. Not awaited. */
  function shareDiagnostics(now) {
    if (!share || sharing || !running) return sharing
    sharing = Promise.resolve()
      .then(() => share(now))
      .catch((error) => log.warn?.(`[a6 diagnostics] ${error.message}`))
      .finally(() => { sharing = null })
    return sharing
  }

  async function runDreamPass(now) {
    if (!dreamer && !(await dreamingEnabled(vaultRoot, ctx))) return []
    const results = await dreams.runDue(now)
    for (const result of results || []) stats.dreams.push(result)
    const written = (results || []).filter((result) => result.status === 'ok').length
    if (written) log.info?.(`[a6 dream] wrote ${written} memory note(s)`)
    return results
  }

  /** Start a dreaming pass unless one is running. Not awaited: jobs keep ticking. */
  function dream(now) {
    if (!dreams || dreaming || !running) return dreaming
    dreaming = runDreamPass(now)
      .catch(() => [])
      .finally(() => { dreaming = null })
    return dreaming
  }

  function scanDue() {
    return lastScanAt == null || Date.now() - lastScanAt >= scanMs
  }

  /** After a worker tick: report progress; on finish, settle the step and announce once. */
  async function afterTick(jobId) {
    const job = await getEmJob(kv, LOCAL_USER, jobId)
    if (!job || job.delivery?.discardedAt) return
    emit({ type: 'job_progress', ...publicJob(job) })
    await announceBoardProgress(job.surfaceId, job.jobId).catch(() => {})
    if (!isTerminal(job) || job.delivery?.finishedAt) return
    job.delivery = { ...(job.delivery || {}), finishedAt: new Date().toISOString() }
    await saveEmJob(kv, job)
    await holdFailedRun(kv, job).catch(() => false)
    await recordJobFindings(vaultRoot, job, log)
    const task = await settleJobStep(kv, { userId: job.userId || LOCAL_USER, surfaceId: job.surfaceId, job }).catch(() => null)
    if (task) emit({ type: 'task', surfaceId: job.surfaceId, task })
    const titles = await boardTitles(vaultRoot, ctx)
    emit({
      type: job.status === 'done' ? 'job_ready' : 'job_failed',
      ...publicJob(job),
      boardTitle: boardTitleFrom(titles, job.surfaceId),
      href: surfaceHref(job.surfaceId),
    })
  }

  async function loop() {
    if (!running) return
    if (looping) {
      pokeAgain = true
      return
    }
    let next = idleMs
    looping = (async () => {
      if (!leased) {
        if (!(await acquire())) {
          next = leaseTtlMs
          return
        }
      } else if (!(await lease.renew().catch(() => false))) {
        leased = false
        next = leaseTtlMs
        return
      }
      if (scanDue()) await scanNow()
      const tickDeps = {
        runEditionJob: (job, apiKey) => executeLocalEditionJob(job, apiKey, {
          vaultRoot,
          ctx,
          surfaceStore: createSurfaceStore(kv),
        }),
      }
      for (;;) {
        if (!running) return
        const result = await tick(kv, tickDeps)
        stats.ticks += 1
        if (result?.jobId) await afterTick(result.jobId).catch((error) => log.warn?.(`[a6 jobs] ${error.message}`))
        if (!result?.didWork) return
        if (!(await lease.renew().catch(() => false))) {
          leased = false
          return
        }
      }
    })().catch((error) => log.warn?.(`[a6 jobs] tick: ${error.message}`))
    await looping
    looping = null
    if (pokeAgain) {
      pokeAgain = false
      next = 0
    }
    schedule(next)
  }

  async function discardJobOps(jobId) {
    const job = await getEmJob(kv, LOCAL_USER, jobId)
    if (!job) return { error: 'Job not found' }
    const waiting = (job.canvasQueue || []).filter((op) => op && !op.appliedAt).map((op) => op.opId)
    if (!waiting.length) return { ok: true, discarded: 0 }
    const acked = await ackEmJobCanvasOps(kv, LOCAL_USER, jobId, waiting)
    if (acked.error) return acked
    acked.job.delivery = { ...(acked.job.delivery || {}), discardedAt: new Date().toISOString() }
    await saveEmJob(kv, acked.job)
    await noteEditionDiscarded(vaultRoot, acked.job.editionId)
    emit({ type: 'job_discarded', ...publicJob(acked.job), href: surfaceHref(acked.job.surfaceId) })
    return { ok: true, discarded: waiting.length }
  }

  async function cancelRunningJob(job, iso) {
    job.status = 'failed'
    job.phase = 'done'
    job.error = 'Cancelled by user'
    job.lockUntil = 0
    job.canvasQueue = []
    job.delivery = { ...(job.delivery || {}), discardedAt: iso, finishedAt: iso }
    await saveEmJob(kv, job)
    await releaseBoardActive(kv, job.userId || LOCAL_USER, job.surfaceId, job.jobId).catch(() => {})
    await holdFailedRun(kv, job).catch(() => false)
    const settled = await cancelJobTask(kv, { userId: job.userId || LOCAL_USER, surfaceId: job.surfaceId, jobId: job.jobId }).catch(() => null)
    if (settled) emit({ type: 'task', surfaceId: job.surfaceId, task: settled.task })
    await noteEditionDiscarded(vaultRoot, job.editionId)
    emit({ type: 'job_discarded', ...publicJob(job), href: surfaceHref(job.surfaceId) })
    return { ok: true, cancelled: true, job: publicJob(job) }
  }

  async function cancelJob(jobId, { now = new Date() } = {}) {
    const job = await getEmJob(kv, LOCAL_USER, jobId)
    if (!job) return { ok: false, error: 'Job not found' }
    if (job.delivery?.discardedAt) return { ok: true, cancelled: false }
    const iso = (now instanceof Date ? now : new Date()).toISOString()
    if (!isTerminal(job)) return cancelRunningJob(job, iso)
    const res = await discardJobOps(jobId)
    if (res.error) return { ok: false, error: res.error }
    return res.discarded ? { ok: true, cancelled: true, job: publicJob(job) } : { ok: true, cancelled: false }
  }

  async function pendingJobIds(targetJobId) {
    if (targetJobId) return [String(targetJobId).trim()].filter(Boolean)
    const ids = []
    for (const job of await listJobs()) {
      if (isDiscarded(job)) continue
      if (!isTerminal(job) || isReadyJob(job)) ids.push(job.jobId)
    }
    return [...new Set(ids)]
  }

  async function cancelPending({ jobId = null, now = new Date() } = {}) {
    const ids = await pendingJobIds(jobId)
    const cancelled = []
    for (const id of ids) {
      const outcome = await cancelJob(id, { now })
      if (outcome.cancelled && outcome.job) cancelled.push(outcome.job)
    }
    return {
      ok: true,
      discarded: cancelled.length,
      jobs: cancelled,
      confirm: formatCancelConfirmation(cancelled),
    }
  }

  return {
    kv,
    stats,
    get leased() { return leased },

    /** Scan schedules now (tests and the live check; the loop does this every minute). */
    async scanSchedules() {
      if (!leased) return []
      const results = await scanNow()
      this.poke()
      return results
    },
    get running() { return running },

    /** The dreaming pass in flight, if any (tests wait on it). */
    dreamsSettled() {
      return dreaming || Promise.resolve([])
    },

    /** Take the lease (sweep + catch-up on success), then tick in the background. */
    async start() {
      if (running) return
      running = true
      await acquire()
      schedule(leased ? 0 : leaseTtlMs)
    },

    /** New work was enqueued: start now rather than on the next idle poll. */
    poke() {
      if (!running) return
      if (looping) pokeAgain = true
      else schedule(0)
    },

    /** Stop ticking and hand the lease back. A tick in flight finishes on its own. */
    async stop({ waitMs = 2_000 } = {}) {
      running = false
      clearTimeout(timer)
      dreams?.stop()
      if (dreaming) await Promise.race([dreaming, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())])
      if (looping) {
        await Promise.race([looping, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())])
      }
      if (leased) await lease.release().catch(() => {})
      leased = false
    },

    /** Finished reports not yet placed, grouped by board (for sidebar badges). */
    async readyBoards() {
      const titles = await boardTitles(vaultRoot, ctx)
      const byBoard = new Map()
      for (const job of await listJobs()) {
        if (!isReadyJob(job)) continue
        const entry = byBoard.get(job.surfaceId) || {
          surfaceId: job.surfaceId,
          title: boardTitleFrom(titles, job.surfaceId),
          href: surfaceHref(job.surfaceId),
          count: 0,
          jobs: [],
        }
        entry.count += 1
        entry.jobs.push({ jobId: job.jobId, title: job.title })
        byBoard.set(job.surfaceId, entry)
      }
      return [...byBoard.values()]
    },

    /**
     * The one launch reminder: results from an earlier session nobody placed.
     * Served once; the jobs are stamped so a later launch stays quiet.
     */
    async takeReminder() {
      if (reminderServed || !launchReminderJobs.length) return null
      reminderServed = true
      const fresh = []
      for (const stale of launchReminderJobs) {
        const job = await getEmJob(kv, LOCAL_USER, stale.jobId)
        if (!isReadyJob(job)) continue
        job.delivery = { ...(job.delivery || {}), remindedAt: new Date().toISOString() }
        await saveEmJob(kv, job)
        fresh.push(job)
      }
      return describeReminder(fresh, await boardTitles(vaultRoot, ctx))
    },

    /** Running and ready jobs for one board, as the open window needs them. */
    async boardJobs(surfaceId) {
      const active = []
      const ready = []
      for (const job of await listJobs()) {
        if (job.surfaceId !== surfaceId || isDiscarded(job)) continue
        if (!isTerminal(job)) active.push(job)
        else if (isReadyJob(job)) {
          ready.push({
            ...publicJob(job),
            ops: relabelOps(job.canvasQueue.filter((op) => !op.appliedAt).map(({ opId, actionType, params }) => ({ opId, actionType, params }))),
          })
        }
      }
      const running = active.length ? formatBoardActiveJobs(active, await queueIndexMap()) : []
      return { running, ready }
    },

    /** Broadcast current running/queued job progress for one board (e.g. right after enqueue). */
    announceBoardProgress,

    /** The window placed ops; when nothing is left, the result is delivered. */
    async ack(jobId, appliedOpIds = []) {
      const acked = await ackEmJobCanvasOps(kv, LOCAL_USER, jobId, appliedOpIds)
      if (acked.error) return acked
      const job = acked.job
      const remaining = (job.canvasQueue || []).filter((op) => !op.appliedAt).length
      if (!remaining && !job.delivery?.appliedAt) {
        job.delivery = { ...(job.delivery || {}), appliedAt: new Date().toISOString() }
        await saveEmJob(kv, job)
        const task = await noteJobPlaced(kv, { userId: LOCAL_USER, surfaceId: job.surfaceId, jobId }).catch(() => null)
        if (task) emit({ type: 'task', surfaceId: job.surfaceId, task })
        emit({ type: 'job_applied', ...publicJob(job), href: surfaceHref(job.surfaceId) })
      }
      return { ok: true, remaining }
    },

    /**
     * The person said no to a finished result before it was placed: settle
     * its waiting ops without placing them, so no window puts it on a board.
     */
    discard: discardJobOps,

    /** Cancel one running or waiting background job cleanly (A6-640). */
    cancelJob,

    /** Stop/discard every waiting or running background/scheduled job (or one jobId). */
    cancelPending,

    /**
     * A finished tray the open window should place. Used when `a6 capture`
     * finds A6 already running: the file is not written, so the window's
     * next save cannot drop the shapes.
     */
    async placeReady({ surfaceId, title, operations }) {
      const job = await readyJob({
        surfaceId,
        title: title || 'References',
        jobType: 'capture',
        operations,
        logs: ['Page captures ready for the open board'],
      })
      emit({ type: 'job_ready', ...publicJob(job), href: surfaceHref(job.surfaceId) })
      return { jobId: job.jobId, surfaceId }
    },
  }
}
