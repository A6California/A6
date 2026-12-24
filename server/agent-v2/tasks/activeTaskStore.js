import { randomUUID } from 'node:crypto'
import { shortTaskTitle } from '../../../shared/taskTitle.js'

export { shortTaskTitle }

export const ACTIVE_TASK_TTL_SECONDS = 60 * 60 * 24 * 7

export function activeTaskPointerKey(userId, surfaceId) {
  return `muse-active-task:${userId}:${surfaceId}`
}

export function emTaskKey(userId, taskId) {
  return `task:${userId}:${taskId}`
}

function cleanStrings(values, max = 8) {
  return (Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .slice(0, max)
}

function normalizeSteps(steps) {
  return cleanStrings(steps).map((description, index) => ({ description,
    status: index === 0 ? 'in_progress' : 'pending', note: null, dependencyJobId: null }))
}

export async function createActiveTask(kv, {
  userId,
  surfaceId,
  goal,
  title = '',
  successCriteria = [],
  steps = [],
  taskId = `mt_${randomUUID()}`,
}) {
  if (!kv || !userId || !surfaceId) throw new Error('KV, userId, and surfaceId are required')
  const now = new Date().toISOString()
  const task = {
    version: 1,
    taskId,
    userId,
    surfaceId,
    goal: String(goal || '').trim().slice(0, 800),
    title: shortTaskTitle(title, goal),
    successCriteria: cleanStrings(successCriteria, 6),
    steps: normalizeSteps(steps),
    status: 'running', phase: 'working', diagnosis: null, createdAt: now, updatedAt: now,
  }
  await kv.set(emTaskKey(userId, taskId), task, { ex: ACTIVE_TASK_TTL_SECONDS })
  await kv.set(activeTaskPointerKey(userId, surfaceId), taskId, { ex: ACTIVE_TASK_TTL_SECONDS })
  return task
}

export async function getActiveTask(kv, userId, surfaceId) {
  if (!kv || !userId || !surfaceId) return null
  const taskId = await kv.get(activeTaskPointerKey(userId, surfaceId)).catch(() => null)
  if (!taskId) return null
  const task = await kv.get(emTaskKey(userId, taskId)).catch(() => null)
  if (!task || ['done', 'cancelled'].includes(task.status)) return null
  return task
}

export async function saveActiveTask(kv, task) {
  if (!kv || !task?.userId || !task?.surfaceId || !task?.taskId) {
    throw new Error('Complete task identity is required')
  }
  const next = { ...task, updatedAt: new Date().toISOString() }
  await kv.set(emTaskKey(next.userId, next.taskId), next, { ex: ACTIVE_TASK_TTL_SECONDS })
  if (!['done', 'cancelled'].includes(next.status)) {
    await kv.set(activeTaskPointerKey(next.userId, next.surfaceId), next.taskId, { ex: ACTIVE_TASK_TTL_SECONDS })
  } else {
    await kv.del(activeTaskPointerKey(next.userId, next.surfaceId)).catch(() => {})
  }
  return next
}

export async function linkTaskDependency(kv, task, { jobId, nextAction }) {
  if (!task) return null
  const steps = (task.steps || []).map((step) => ({ ...step }))
  // Prefer the explicit image-generation step over whichever earlier task step
  // happens to be in progress when Em queues the dependency.
  let stepIndex = steps.findIndex((step) => (
    !['done', 'skipped'].includes(step.status)
    && /\b(generate|image|photo|illustration|render)\b/i.test(step.description || '')
  ))
  if (stepIndex < 0) stepIndex = steps.findIndex((step) => step.status === 'in_progress')
  if (stepIndex < 0) stepIndex = steps.findIndex((step) => step.status === 'pending')
  if (stepIndex >= 0) {
    steps[stepIndex] = { ...steps[stepIndex], status: 'waiting',
      note: 'Waiting for the generated image to land on the canvas.', dependencyJobId: jobId }
  }
  return saveActiveTask(kv, {
    ...task,
    steps,
    phase: 'waiting_for_dependency',
    waitingFor: { jobId, nextAction: String(nextAction || '').trim().slice(0, 1000) },
  })
}

/** Build the post-dependency task state without persisting it. */
export function applyTaskDependencyResolution(task, jobId) {
  if (!task || task.waitingFor?.jobId !== jobId) return task
  const steps = (task.steps || []).map((step) => ({ ...step }))
  const waitingIndex = steps.findIndex((step) => step.dependencyJobId === jobId)
  if (waitingIndex >= 0) {
    steps[waitingIndex] = { ...steps[waitingIndex], status: 'done', note: 'Dependency landed on the canvas.' }
    if (!steps.some((step) => step.status === 'in_progress')) {
      const nextIndex = steps.findIndex((step) => step.status === 'pending')
      if (nextIndex >= 0) steps[nextIndex] = { ...steps[nextIndex], status: 'in_progress' }
    }
  }
  return { ...task, steps, phase: 'working', waitingFor: null }
}

export async function resolveTaskDependency(kv, task, jobId) {
  const next = applyTaskDependencyResolution(task, jobId)
  if (next === task) return task
  return saveActiveTask(kv, next)
}

/** Step notes the person's own Skip / Stop write, so the prompt can say who did it. */
export const USER_SKIPPED_NOTE = 'Skipped by the user.'
export const USER_STOPPED_NOTE = 'Stopped by the user.'

/** The step the task is on: in progress, else stopped/waiting, else next pending. */
export function currentTaskStepIndex(steps = []) {
  for (const statuses of [['in_progress'], ['blocked', 'waiting'], ['pending']]) {
    const index = steps.findIndex((step) => statuses.includes(step.status))
    if (index >= 0) return index
  }
  return -1
}

/**
 * The active task as facts: goal, criteria, each step with its state, which
 * step is current, and what the user skipped or stopped. It informs; it does
 * not tell Em what to do.
 */
export function formatActiveTaskForPrompt(task) {
  if (!task) return ''
  const steps = task.steps || []
  const criteria = (task.successCriteria || []).map((item) => `- ${item}`).join('\n')
  const stepLines = steps.map((step, index) => {
    const dependency = step.dependencyJobId ? `; dependency ${step.dependencyJobId}` : ''
    const note = step.note ? `; ${step.note}` : ''
    return `${index + 1}. [${step.status}] ${step.description}${dependency}${note}`
  }).join('\n')
  const current = currentTaskStepIndex(steps)
  const byUser = (note) => steps
    .map((step, index) => (step.note === note ? index + 1 : null))
    .filter(Boolean)
  const skipped = byUser(USER_SKIPPED_NOTE)
  const stopped = byUser(USER_STOPPED_NOTE)
  const lines = [
    '## Active task',
    'Saved on this board; it outlasts the chat window. The user sees it as a checklist.',
    `Goal: ${task.goal}`,
    ...(criteria ? ['Success criteria:', criteria] : []),
    'Steps:',
    stepLines || '(no steps recorded)',
    current >= 0 ? `Current step: ${current + 1}` : 'Current step: none open',
    ...(skipped.length ? [`Skipped by the user: step ${skipped.join(', ')}`] : []),
    ...(stopped.length ? [`Stopped by the user: step ${stopped.join(', ')}`] : []),
    ...(task.waitingFor?.jobId ? [`Waiting for: ${task.waitingFor.jobId}`] : []),
    ...(task.diagnosis ? [`Latest diagnosis: ${task.diagnosis}`] : []),
  ]
  return lines.join('\n')
}
