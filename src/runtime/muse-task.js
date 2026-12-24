import {
  USER_SKIPPED_NOTE,
  USER_STOPPED_NOTE,
  createActiveTask,
  getActiveTask,
  shortTaskTitle,
  saveActiveTask,
} from '../../server/agent-v2/tasks/activeTaskStore.js'
import { setBoardAway } from './action-registry.js'
import { createVaultKv } from './vault-kv.js'
import { readBoardTitle } from './board-title.js'
import { surfaceHref } from '../../shared/surfaceRoute.js'
import { activeStepIndex, SETTLED_STEP } from '../services/museTaskPlan.js'
import { isBareCancelMessage } from './background-cancel.js'
import { readJsonBody } from './request.js'

/**
 * Em's active task, as the person sees and steers it.
 *
 * The task is working state: it lives in app-data kv (`task:local:*`), written
 * by `manage_task` and by the person's Skip / Stop. Vault files stay the truth
 * for the board and the conversation.
 */

export const SKIPPED_NOTE = USER_SKIPPED_NOTE
export const STOPPED_NOTE = USER_STOPPED_NOTE

export function publicTask(task) {
  if (!task) return null
  return {
    taskId: task.taskId,
    goal: task.goal,
    title: shortTaskTitle(task.title, task.goal),
    status: task.status,
    phase: task.phase || null,
    steps: (task.steps || []).map((step) => ({
      description: step.description,
      status: step.status,
      note: step.note || null,
      jobId: step.dependencyJobId || null,
    })),
    updatedAt: task.updatedAt || null,
  }
}

/** The person's Skip and Stop write one at a time per board. */
const taskLocks = new Map()
function withTaskLock(surfaceId, fn) {
  const previous = taskLocks.get(surfaceId) || Promise.resolve()
  const run = previous.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  taskLocks.set(surfaceId, tail)
  tail.then(() => { if (taskLocks.get(surfaceId) === tail) taskLocks.delete(surfaceId) })
  return run
}

export function skipTaskStep(kv, { userId, surfaceId, stepIndex }) {
  return withTaskLock(surfaceId, () => skipTaskStepNow(kv, { userId, surfaceId, stepIndex }))
}

async function skipTaskStepNow(kv, { userId, surfaceId, stepIndex }) {
  const task = await getActiveTask(kv, userId, surfaceId)
  if (!task) return { error: 'No active task on this board.' }
  const index = Math.trunc(Number(stepIndex))
  if (!Number.isInteger(index) || index < 0 || index >= task.steps.length) {
    return { error: 'That step is not in the active task.' }
  }
  const steps = task.steps.map((step, i) => (i === index
    ? { ...step, status: 'skipped', note: SKIPPED_NOTE }
    : { ...step }))
  if (!steps.some((step) => step.status === 'in_progress')) {
    const next = steps.findIndex((step) => step.status === 'pending')
    if (next >= 0) steps[next] = { ...steps[next], status: 'in_progress' }
  }
  const allSettled = steps.every((step) => SETTLED_STEP.has(step.status))
  const saved = await saveActiveTask(kv, allSettled
    ? { ...task, steps, status: 'done', phase: 'done', completionEvidence: 'Every step was done or skipped by the person.' }
    : { ...task, steps, phase: steps.some((step) => step.status === 'blocked') ? 'blocked' : 'working' })
  return { task: publicTask(saved) }
}

/** After Stop: the step Em was on is marked stopped so asking again resumes it. */
export function markTaskStopped(kv, { userId, surfaceId }) {
  return withTaskLock(surfaceId, () => markTaskStoppedNow(kv, { userId, surfaceId }))
}

async function markTaskStoppedNow(kv, { userId, surfaceId }) {
  const task = await getActiveTask(kv, userId, surfaceId)
  if (!task) return null
  const index = activeStepIndex(task.steps)
  if (index < 0) return publicTask(task)
  // Stop can arrive twice (the button and the closed stream); mark once.
  if (task.steps[index].status === 'blocked' && task.steps[index].note === STOPPED_NOTE) return publicTask(task)
  const steps = task.steps.map((step, i) => (i === index
    ? { ...step, status: 'blocked', note: STOPPED_NOTE }
    : { ...step }))
  return publicTask(await saveActiveTask(kv, { ...task, steps, phase: 'blocked' }))
}

/** Step notes for background research, as the checklist and Em's prompt read them. */
export const RESEARCH_RUNNING_NOTE = 'Researching in the background.'
export const RESEARCH_QUEUED_NOTE = 'Up next in the background.'
export const RESEARCH_READY_NOTE = 'Report ready.'
export const RESEARCH_PLACED_NOTE = 'Report is on the board.'

/** "Research: solar sail propulsion" — a checklist headline of at most five words. */
export function researchTaskTitle(job) {
  // Articles go first so "Origin of the Oxford Comma" keeps its last word.
  const subject = String(job?.title || job?.searchSubject || job?.topic || 'the topic')
    .replace(/^research:\s*/i, '')
    .split(/\s+/)
    .filter((word) => word && !/^(the|a|an)$/i.test(word))
    .slice(0, 4)
    .join(' ')
    .replace(/[\s,;:.—–-]+$/, '')
  return `Research: ${subject}`
}

function researchStepIndex(steps) {
  const open = (step) => !['done', 'skipped'].includes(step.status) && !step.dependencyJobId
  let index = steps.findIndex((step) => open(step) && /\b(research|report|sources?|look (?:up|into)|investigat)/i.test(step.description || ''))
  if (index < 0) index = steps.findIndex((step) => open(step) && step.status === 'in_progress')
  if (index < 0) index = steps.findIndex((step) => open(step) && step.status === 'pending')
  return index
}

function hasWaitingJobStep(task) {
  return Boolean(task?.status !== 'done' && task?.status !== 'cancelled' && task?.steps?.some((step) => step.status === 'waiting' && step.dependencyJobId))
}

function nextWaitingFor(steps, finishedJobId, current) {
  if (current?.jobId && current.jobId !== finishedJobId) return current
  const next = steps.find((step) => step.status === 'waiting' && step.dependencyJobId)
  return next ? { jobId: next.dependencyJobId, nextAction: '' } : null
}

/**
 * A research job Em just started shows as a checklist step. With an active
 * task, the step it belongs to waits on the job. When another research job is
 * already waiting on the board, the new one queues as the next step instead of
 * replacing the running job's checklist.
 */
export function linkJobToTask(kv, { userId, surfaceId, job }) {
  return withTaskLock(surfaceId, async () => {
    const waiting = (step, queued = false) => ({
      ...step,
      status: 'waiting',
      note: queued ? RESEARCH_QUEUED_NOTE : RESEARCH_RUNNING_NOTE,
      dependencyJobId: job.jobId,
    })
    let task = await getActiveTask(kv, userId, surfaceId)
    if (task?.steps?.some((step) => step.dependencyJobId === job.jobId)) return publicTask(task)
    const index = task ? researchStepIndex(task.steps || []) : -1
    if (task && index < 0 && hasWaitingJobStep(task)) {
      const steps = [
        ...task.steps.map((step) => ({ ...step })),
        waiting({ description: `Find sources and write “${job.title}”` }, true),
      ]
      const waitingFor = task.waitingFor || nextWaitingFor(steps, null, null)
      return publicTask(await saveActiveTask(kv, { ...task, steps, phase: 'waiting_for_dependency', waitingFor }))
    }
    if (!task || index < 0) {
      task = await createActiveTask(kv, {
        userId,
        surfaceId,
        goal: `Research ${job.topic || job.title}`,
        title: researchTaskTitle(job),
        steps: [`Find sources and write “${job.title}”`],
      })
      const steps = [waiting(task.steps[0])]
      return publicTask(await saveActiveTask(kv, { ...task, steps, phase: 'waiting_for_dependency', waitingFor: { jobId: job.jobId, nextAction: '' }, origin: 'research_job' }))
    }
    const steps = task.steps.map((step, i) => (i === index ? waiting(step, hasWaitingJobStep(task)) : { ...step }))
    const waitingFor = hasWaitingJobStep(task) ? (task.waitingFor || nextWaitingFor(steps, null, null)) : { jobId: job.jobId, nextAction: '' }
    return publicTask(await saveActiveTask(kv, { ...task, steps, phase: 'waiting_for_dependency', waitingFor }))
  })
}

/**
 * The job finished: its step ticks (or shows why it could not finish). When
 * every step is settled the task is done. Returns the task as the panel shows
 * it, or null when no task step waited on this job.
 */
export function settleJobStep(kv, { userId, surfaceId, job }) {
  return withTaskLock(surfaceId, async () => {
    const task = await getActiveTask(kv, userId, surfaceId)
    const index = task?.steps?.findIndex((step) => step.dependencyJobId === job.jobId) ?? -1
    if (index < 0) return null
    const ok = job.status === 'done'
    const error = String(job.error || 'it did not finish').replace(/\s+/g, ' ').slice(0, 160)
    const steps = task.steps.map((step, i) => (i === index
      ? { ...step, status: ok ? 'done' : 'blocked', note: ok ? RESEARCH_READY_NOTE : `Research failed: ${error}` }
      : { ...step }))
    const waitingFor = nextWaitingFor(steps, job.jobId, task.waitingFor || null)
    const allSettled = steps.every((step) => SETTLED_STEP.has(step.status))
    const phase = steps.some((step) => step.status === 'blocked')
      ? 'blocked'
      : waitingFor
        ? 'waiting_for_dependency'
        : 'working'
    const next = allSettled
      ? { ...task, steps, waitingFor, status: 'done', phase: 'done', completionEvidence: 'The research report finished.' }
      : { ...task, steps, waitingFor, phase }
    return publicTask(await saveActiveTask(kv, next))
  })
}

/** The open window placed the report: say so on the step, quietly. */
export function noteJobPlaced(kv, { userId, surfaceId, jobId }) {
  return withTaskLock(surfaceId, async () => {
    const task = await getActiveTask(kv, userId, surfaceId)
    const index = task?.steps?.findIndex((step) => step.dependencyJobId === jobId) ?? -1
    if (index < 0 || task.steps[index].status !== 'done') return null
    const steps = task.steps.map((step, i) => (i === index ? { ...step, note: RESEARCH_PLACED_NOTE } : { ...step }))
    return publicTask(await saveActiveTask(kv, { ...task, steps }))
  })
}

/** The person cancelled a running background job: clear or skip its task step. */
export function cancelJobTask(kv, { userId, surfaceId, jobId }) {
  return withTaskLock(surfaceId, async () => {
    const task = await getActiveTask(kv, userId, surfaceId)
    const index = task?.steps?.findIndex((step) => step.dependencyJobId === jobId) ?? -1
    if (index < 0) return null
    const waitingFor = task.waitingFor?.jobId === jobId ? null : task.waitingFor || null
    if (task.origin === 'research_job' && task.steps.length === 1) {
      await saveActiveTask(kv, {
        ...task,
        waitingFor,
        status: 'cancelled',
        phase: 'cancelled',
        completionEvidence: 'Cancelled by user.',
      })
      return { cleared: true, task: null }
    }
    const steps = task.steps.map((step, i) => (i === index
      ? { ...step, status: 'skipped', note: 'Cancelled by user.' }
      : { ...step }))
    const allSettled = steps.every((step) => SETTLED_STEP.has(step.status))
    const next = allSettled
      ? { ...task, steps, waitingFor, status: 'done', phase: 'done', completionEvidence: 'Every step was done or cancelled.' }
      : { ...task, steps, waitingFor, phase: steps.some((step) => step.status === 'blocked') ? 'blocked' : 'working' }
    return { cleared: false, task: publicTask(await saveActiveTask(kv, next)) }
  })
}

/**
 * Tell Em, between rounds of a running turn, about steps the person skipped
 * since the turn started. Informs; does not instruct.
 */
export function createTaskSkipWatcher(kv, { userId, surfaceId, initialTask }) {
  const reported = new Set((initialTask?.steps || [])
    .map((step, index) => (step.status === 'skipped' ? index : -1))
    .filter((index) => index >= 0))
  return async function noteForRound() {
    const task = await getActiveTask(kv, userId, surfaceId).catch(() => null)
    if (!task) return null
    const fresh = task.steps
      .map((step, index) => ({ step, index }))
      .filter(({ step, index }) => step.status === 'skipped' && step.note === SKIPPED_NOTE && !reported.has(index))
    if (!fresh.length) return null
    for (const { index } of fresh) reported.add(index)
    const list = fresh.map(({ step, index }) => `step ${index + 1} ("${step.description}")`).join(', ')
    return `Task update from the person: they skipped ${list} while you were working. The active task now reads as saved.`
  }
}

/**
 * One running turn per board; Stop aborts it.
 *
 * Each turn also has an inbox: a message the person sends while Em works
 * waits here, and Em reads it at the next step (after the tool calls in
 * flight finish), so Em can change course without stopping. A message that
 * arrives after Em's last step stays with the panel and runs as the next turn.
 */
const runningTurns = new Map()

/** Most messages one turn's inbox holds; the panel keeps the rest queued. */
export const TURN_INBOX_LIMIT = 5

export function beginTurn(surfaceId, meta = {}) {
  const controller = new AbortController()
  const entry = {
    controller,
    inbox: [],
    closed: false,
    startedAt: Number(meta.startedAt) || Date.now(),
    userMessage: String(meta.userMessage || '').trim().slice(0, 300),
    latestTrace: '',
    waitingForBoard: false,
    approvalPending: false,
    voiceWork: Boolean(meta.voiceWork),
  }
  runningTurns.set(surfaceId, entry)
  setBoardAway(surfaceId, false)
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    /** Take every waiting message, oldest first. */
    takeMessages: () => entry.inbox.splice(0),
    /** Record lightweight progress so a concurrent chat turn knows what is running. */
    updateActivity: (patch = {}) => {
      if (entry.closed) return
      if (typeof patch.latestTrace === 'string' && patch.latestTrace.trim()) {
        entry.latestTrace = patch.latestTrace.trim().slice(0, 160)
      }
      if (typeof patch.waitingForBoard === 'boolean') entry.waitingForBoard = patch.waitingForBoard
      if (typeof patch.approvalPending === 'boolean') entry.approvalPending = patch.approvalPending
    },
    end: () => {
      entry.closed = true
      entry.inbox.length = 0
      if (runningTurns.get(surfaceId) !== entry) return
      runningTurns.delete(surfaceId)
      // A hold ends with its turn: the next turn starts with live deadlines.
      setBoardAway(surfaceId, false)
    },
  }
}

/** Snapshot of the active work turn on `surfaceId`, or null when idle. */
export function getRunningWorkSnapshot(surfaceId) {
  const entry = runningTurns.get(surfaceId)
  if (!entry || entry.closed || entry.controller.signal.aborted) return null
  return {
    startedAt: entry.startedAt,
    elapsedSec: Math.max(0, Math.round((Date.now() - entry.startedAt) / 1000)),
    userMessage: entry.userMessage,
    latestTrace: entry.latestTrace,
    waitingForBoard: entry.waitingForBoard,
    approvalPending: entry.approvalPending,
    voiceWork: Boolean(entry.voiceWork),
  }
}

export function stopTurn(surfaceId) {
  const entry = runningTurns.get(surfaceId)
  if (!entry) return false
  entry.controller.abort()
  return true
}

/**
 * Hand a message to the running turn. False when no turn is running, it was
 * stopped, or the inbox is full: the panel then keeps it for the next turn.
 */
export function addTurnMessage(surfaceId, { id, text, internal = false } = {}) {
  const entry = runningTurns.get(surfaceId)
  const clean = String(text || '').trim()
  const key = String(id || '').trim()
  if (!entry || entry.closed || entry.controller.signal.aborted || !clean || !key) return false
  if (entry.inbox.some((item) => item.id === key)) return true
  if (entry.inbox.length >= TURN_INBOX_LIMIT) return false
  entry.inbox.push({ id: key, text: clean, at: Date.now(), ...(internal ? { internal: true } : {}) })
  return true
}

/**
 * The window left the board a running turn is for, or opened it again
 * (src/services/emTurnBoard.js). Away holds the deadlines of the turn's board
 * actions until the board is back. False when no turn runs there.
 */
export function noteBoardAway(surfaceId, isAway) {
  const entry = runningTurns.get(surfaceId)
  if (isAway && !entry) return false
  if (entry && !entry.closed) entry.waitingForBoard = isAway === true
  setBoardAway(surfaceId, isAway === true)
  return true
}

/** Take a message back before Em reads it. False once Em has read it. */
export function removeTurnMessage(surfaceId, id) {
  const entry = runningTurns.get(surfaceId)
  if (!entry) return false
  const index = entry.inbox.findIndex((item) => item.id === String(id || ''))
  if (index < 0) return false
  entry.inbox.splice(index, 1)
  return true
}

/** The note Em reads at a step boundary for messages that arrived mid-turn. */
export function turnMessagesNote(messages) {
  if (!messages?.length) return null
  const lines = messages.map((item) => `"${item.text}"`).join('\n')
  if (messages.every((item) => item.internal)) {
    return [
      'Course-correction relayed from your concurrent chat while you were working:',
      lines,
      'Fold this adjustment into the work from here; keep board changes that already landed unless it asks you to undo them. Do not start over. Your chat reply already acknowledged the person, so continue cleanly and report the outcome when you finish.',
    ].join('\n')
  }
  return [
    `The person sent ${messages.length === 1 ? 'a new message' : `${messages.length} new messages`} while you were working:`,
    lines,
    'Read it now. If it changes what they want, change course from here; keep the board changes that already landed unless they ask you to undo them. If it adds something, fold it into the work. Do not start over.',
    'They are waiting to know you heard them. If you continue with tools, put one short sentence beside your next tool call that tells them how you are taking it in (what changes, or a short answer to their question), in your own words. If you are finishing now, answer it in your reply.',
  ].join('\n')
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Emit unified board-activity events when a running turn pauses or resumes for its board. */
async function emitBoardAwayEvent(ctx, vaultRoot, surfaceId, away) {
  if (!ctx?.events?.emit) return
  if (!away) {
    ctx.events.emit({ type: 'turn_attention_cleared', reason: 'board_wait', surfaceId })
    return
  }
  const boardTitle = (await readBoardTitle(vaultRoot, surfaceId).catch(() => null)) || ''
  ctx.events.emit({
    type: 'turn_attention',
    reason: 'board_wait',
    surfaceId,
    boardTitle,
    href: surfaceHref(surfaceId),
  })
}

/** POST /api/muse/board-away `{ surfaceId, away }`: see noteBoardAway. */
async function handleBoardAwayApi(req, res, vaultRoot, ctx) {
  if (req.method !== 'POST' || new URL(req.url, 'http://127.0.0.1').pathname !== '/api/muse/board-away') return false
  const body = await readJsonBody(req)
  const surfaceId = String(body.surfaceId || '').trim()
  if (!surfaceId) {
    sendJson(res, 400, { error: 'surfaceId required' })
    return true
  }
  const away = body.away === true
  const held = noteBoardAway(surfaceId, away)
  if (held || !away) await emitBoardAwayEvent(ctx, vaultRoot, surfaceId, away)
  sendJson(res, 200, { held })
  return true
}

export async function handleTaskApi(req, res, vaultRoot, ctx) {
  return (await handleBoardAwayApi(req, res, vaultRoot, ctx)) || handleTaskRoutes(req, res, vaultRoot, ctx)
}

async function handleTurnMessageRoute(req, res, ctx) {
  const body = await readJsonBody(req)
  const surfaceId = String(body.surfaceId || '').trim()
  if (!surfaceId) {
    sendJson(res, 400, { error: 'surfaceId required' })
    return true
  }
  const accepted = addTurnMessage(surfaceId, { id: body.id, text: body.text })
  if (accepted && isBareCancelMessage(body.text) && typeof ctx?.jobRunner?.cancelPending === 'function') {
    const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
    await ctx.jobRunner.cancelPending({ surfaceId, now }).catch(() => {})
  }
  sendJson(res, 200, { accepted })
  return true
}

async function handleTaskRoutes(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/muse/task') {
    const surfaceId = String(url.searchParams.get('surfaceId') || '').trim()
    if (!surfaceId) {
      sendJson(res, 400, { error: 'surfaceId required' })
      return true
    }
    const userId = String(url.searchParams.get('userId') || 'local').trim() || 'local'
    const task = await getActiveTask(createVaultKv(vaultRoot, ctx), userId, surfaceId).catch(() => null)
    sendJson(res, 200, { surfaceId, task: publicTask(task), running: runningTurns.has(surfaceId) })
    return true
  }

  if (req.method === 'POST' && path === '/api/muse/task/skip') {
    const body = await readJsonBody(req)
    const surfaceId = String(body.surfaceId || '').trim()
    if (!surfaceId) {
      sendJson(res, 400, { error: 'surfaceId required' })
      return true
    }
    const result = await skipTaskStep(createVaultKv(vaultRoot, ctx), {
      userId: String(body.userId || 'local'),
      surfaceId,
      stepIndex: body.stepIndex,
    })
    sendJson(res, result.error ? 409 : 200, result)
    return true
  }

  if (req.method === 'POST' && path === '/api/muse/stop') {
    const body = await readJsonBody(req)
    const surfaceId = String(body.surfaceId || '').trim()
    if (!surfaceId) {
      sendJson(res, 400, { error: 'surfaceId required' })
      return true
    }
    const userId = String(body.userId || 'local')
    const stopped = stopTurn(surfaceId)
    // Mark the step now so the panel's next read already shows it stopped.
    const task = stopped
      ? await markTaskStopped(createVaultKv(vaultRoot, ctx), { userId, surfaceId }).catch(() => null)
      : null
    sendJson(res, 200, { stopped, task })
    return true
  }

  // A message sent while Em works: Em reads it at the next step.
  if (req.method === 'POST' && path === '/api/muse/turn-message') {
    return handleTurnMessageRoute(req, res, ctx)
  }

  if (req.method === 'POST' && path === '/api/muse/turn-message/remove') {
    const body = await readJsonBody(req)
    const surfaceId = String(body.surfaceId || '').trim()
    if (!surfaceId) {
      sendJson(res, 400, { error: 'surfaceId required' })
      return true
    }
    sendJson(res, 200, { removed: removeTurnMessage(surfaceId, body.id) })
    return true
  }

  return false
}
