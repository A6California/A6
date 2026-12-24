import { isBlankMessage } from '../../shared/museMessage.js'
import { shortTaskTitle } from '../../shared/taskTitle.js'

/**
 * Em's active task as the panel shows it. Pure helpers: the server's task
 * store (`GET /api/muse/task`) is the truth; stream events patch it live.
 */

export const SETTLED_STEP = new Set(['done', 'skipped'])

/** Index of the step Em is on: in progress, else stopped/waiting, else next pending. */
export function activeStepIndex(steps = []) {
  for (const statuses of [['in_progress'], ['blocked', 'waiting'], ['pending']]) {
    const index = steps.findIndex((step) => statuses.includes(step.status))
    if (index >= 0) return index
  }
  return -1
}

function normalizeSteps(steps) {
  return (Array.isArray(steps) ? steps : []).map((step) => ({
    description: String(step?.description || step || ''),
    status: step?.status || 'pending',
    note: step?.note || null,
    jobId: step?.jobId || null,
  }))
}

export function normalizeTask(task) {
  if (!task || !task.taskId) return null
  return {
    taskId: task.taskId,
    goal: String(task.goal || ''),
    title: shortTaskTitle(task.title, task.goal),
    status: task.status || 'running',
    steps: normalizeSteps(task.steps),
  }
}

/** Fold one stream event into the task the panel shows. */
export function applyPlanEvent(task, event) {
  if (!event?.type) return task
  if (event.type === 'task') return normalizeTask(event.task)
  if (event.type === 'plan_created') {
    return normalizeTask({ taskId: event.taskId, goal: event.goal, title: event.title, steps: event.steps, status: 'running' })
  }
  if (!task || (event.taskId && event.taskId !== task.taskId)) return task
  if (event.type === 'plan_updated') {
    const index = Number(event.stepIndex)
    if (!Number.isInteger(index) || index < 0 || index >= task.steps.length) return task
    const steps = task.steps.map((step, i) => (i === index
      ? { ...step, status: event.status || step.status, note: event.note ?? step.note }
      : step))
    return { ...task, steps }
  }
  if (event.type === 'plan_done') return { ...task, status: 'done' }
  return task
}

function joinPhrases(parts) {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

const items = (n) => `${n} item${n === 1 ? '' : 's'}`

/**
 * One plain sentence for the inline approval, e.g.
 * "This moves 10 items and adds 3 new ones, including “Now” and “Plan Q4”."
 * Counts are per step; `alreadyApplied` changes landed before this call.
 */
export function describeApproval(approval = {}) {
  const counts = approval.counts || {}
  const already = Number(approval.alreadyApplied) || 0
  const labels = (approval.labels || []).slice(0, 3).map((label) => `“${label}”`)
  const including = labels.length ? `, including ${joinPhrases(labels)}` : ''
  if (already > 0) {
    return `I've changed ${items(already)} in this step, and the next edit would make ${approval.total}.`
  }
  const parts = []
  if (counts.move) parts.push(`moves ${items(counts.move)}`)
  if (counts.update) parts.push(`changes ${items(counts.update)}`)
  if (counts.delete) parts.push(`deletes ${items(counts.delete)}`)
  if (counts.create) parts.push(`adds ${counts.create} new one${counts.create === 1 ? '' : 's'}`)
  if (!parts.length) return `This changes ${items(approval.total || 0)}${including}.`
  return `This ${joinPhrases(parts)}${including}.`
}

// Em's instant line when a message is queued, so it never sits in silence.
// Rotated so back-to-back queued messages get different words. No question,
// no board promise: the real answer comes when the turn runs.
export const QUEUED_NOD_LINES = Object.freeze([
  "Heard you. I'll get to this as soon as I finish.",
  "Got it — I'll pick this up right after.",
  "Noted. I'll come to this once I'm done here.",
  "With you. I'll turn to this when I wrap up.",
  "Heard. This is in line, and I'll get there.",
])
let queuedNodIndex = 0

/** The next queued-message line, in rotation. */
export function nextQueuedNod() {
  const line = QUEUED_NOD_LINES[queuedNodIndex % QUEUED_NOD_LINES.length]
  queuedNodIndex += 1
  return line
}

/** Tests only: start the rotation from the first line again. */
export function resetQueuedNods() {
  queuedNodIndex = 0
}

// Ids stay unique for two sends in the same millisecond (the turn inbox keys on them).
let queuedMessageSeq = 0

/** Messages typed while Em works wait here and send one at a time. */
export function enqueueMessage(queue, text, nod = nextQueuedNod) {
  const trimmed = String(text || '').trim()
  if (isBlankMessage(trimmed)) return queue
  queuedMessageSeq += 1
  return [...queue, { id: `q-${Date.now()}-${queuedMessageSeq}`, text: trimmed, nod: nod() }]
}

/** The line under a queued message once Em has it mid-turn. */
export const HANDED_OVER_NOD = "Got it. I'll read this at my next step."

/**
 * Mark a queued message as handed to the running turn (`sent`), or as on its
 * way (`sending`). A message the turn never read stays queued for the next turn.
 */
export function markQueuedMessage(queue, id, state) {
  return queue.map((item) => {
    if (item.id !== id) return item
    const { sending: _sending, sent: _sent, ...rest } = item
    if (state === 'sending') return { ...rest, sending: true }
    if (state === 'sent') return { ...rest, sent: true, nod: HANDED_OVER_NOD }
    return rest
  })
}

/** Drop the queued messages Em read mid-turn (the `turn_messages` event). */
export function dropFoldedMessages(queue, ids) {
  const read = new Set(ids || [])
  return read.size ? queue.filter((item) => !read.has(item.id)) : queue
}

export function takeNextMessage(queue, { busy, ready }) {
  // Wait while the first message is still on its way to the turn that just
  // ended, so it cannot reach both that turn and the next one.
  if (busy || !ready || !queue.length || queue[0].sending) return { next: null, queue }
  const [next, ...rest] = queue
  return { next, queue: rest }
}
