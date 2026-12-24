import {
  createActiveTask,
  getActiveTask,
  saveActiveTask,
} from '../tasks/activeTaskStore.js'

const STEP_STATUSES = ['pending', 'in_progress', 'waiting', 'done', 'blocked', 'skipped']

async function persistTask(ctx, task) {
  if (ctx.deferActiveTaskPersistence === true) {
    ctx.activeTask = task
    return task
  }
  return saveActiveTask(ctx.kv, task)
}

export const schema = {
  type: 'function',
  function: {
    name: 'manage_task',
    description:
      'Maintain Em’s durable active-task contract. Start it for work with multiple steps or an async dependency; update it after material progress or a tool gap; complete it only after the success criteria are visibly or structurally verified. This state survives chat trimming and refresh.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'update_step', 'checkpoint', 'diagnose', 'complete', 'cancel'] },
        goal: { type: 'string', description: 'Start: concise user outcome to preserve.' },
        title: { type: 'string', description: 'Start: short headline for the user\'s checklist, 5 words or fewer.' },
        successCriteria: { type: 'array', items: { type: 'string' }, description: 'Start: observable completion tests.' },
        steps: { type: 'array', items: { type: 'string' }, description: 'Start: 2–8 concrete steps.' },
        stepIndex: { type: 'number', description: 'Update: zero-based step index.' },
        status: { type: 'string', enum: STEP_STATUSES },
        note: { type: 'string', description: 'Evidence, blocker, or concise progress note.' },
        updates: {
          type: 'array', maxItems: 8,
          description: 'Checkpoint: update several task steps from one set of tool receipts.',
          items: {
            type: 'object', properties: {
              stepIndex: { type: 'number' }, status: { type: 'string', enum: STEP_STATUSES }, note: { type: 'string' },
            },
            required: ['stepIndex', 'status'],
          },
        },
        diagnosis: { type: 'string', description: 'What failed, evidence observed, and the next bounded attempt.' },
      },
      required: ['action'],
    },
  },
}

/** Steps a completion note may close: work Em was doing. A blocked or waiting step still needs its answer. */
const CLOSABLE_ON_COMPLETE = ['pending', 'in_progress']

/**
 * A complete with a note closes the steps still pending or in progress, with that note as
 * their evidence, instead of refusing and costing a round per step. When a step is blocked
 * or waiting, nothing is closed and the refusal lists every unfinished step as before.
 */
function closeOpenStepsOnNote(task, note) {
  const steps = task.steps || []
  const open = steps.filter((step) => !['done', 'skipped'].includes(step.status))
  if (!note || !open.length || !open.every((step) => CLOSABLE_ON_COMPLETE.includes(step.status))) return { task, closed: [] }
  const closed = []
  const next = steps.map((step, index) => {
    if (!CLOSABLE_ON_COMPLETE.includes(step.status)) return step
    closed.push(index)
    return { ...step, status: 'done', note: step.note || note.slice(0, 1000) }
  })
  return { task: { ...task, steps: next }, closed }
}

async function completeTask(initialTask, args, ctx) {
  const evidence = String(args.note || '').trim().slice(0, 1600)
  const closing = closeOpenStepsOnNote(initialTask, evidence)
  let task = closing.task
  const unfinished = (task.steps || [])
    .map((step, index) => ({ ...step, index }))
    .filter((step) => !['done', 'skipped'].includes(step.status))
  if (unfinished.length) {
    return {
      status: 'error',
      error: 'Cannot complete: task steps remain unfinished.',
      unfinished: unfinished.map((step) => ({ stepIndex: step.index, description: step.description, status: step.status })),
    }
  }
  if (!evidence) {
    return { status: 'error', error: 'Completion requires concise verification evidence in note.' }
  }
  task = await persistTask(ctx, { ...task, status: 'done', phase: 'done', completionEvidence: evidence })
  ctx.activeTask = task
  for (const stepIndex of closing.closed) {
    ctx.sseWriter?.write({ type: 'plan_updated', taskId: task.taskId, stepIndex, status: 'done', note: task.steps[stepIndex].note })
  }
  ctx.sseWriter?.write({ type: 'plan_done', taskId: task.taskId })
  return { status: 'done', taskId: task.taskId, ...(closing.closed.length ? { closedSteps: closing.closed } : {}) }
}

export async function handler(args, ctx) {
  if (!ctx?.kv || !ctx?.userId || !ctx?.surfaceId) {
    return { status: 'error', error: 'Durable task state requires a trusted canvas surface.' }
  }
  const action = args?.action
  let task = ctx.activeTask || await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)

  if (action === 'start') {
    if (ctx.deferActiveTaskPersistence === true) {
      return { status: 'error', error: 'Automatic task resume must continue the existing task, not start a new one.' }
    }
    if (!args.goal || !Array.isArray(args.steps) || args.steps.length < 2) {
      return { status: 'error', error: 'start requires goal and at least two steps' }
    }
    const supersededTaskId = task?.taskId || null
    if (task) {
      await saveActiveTask(ctx.kv, {
        ...task,
        status: 'cancelled',
        phase: 'superseded',
        completionEvidence: 'Superseded when Em started a new explicit user goal on this surface.',
      })
    }
    task = await createActiveTask(ctx.kv, {
      userId: ctx.userId,
      surfaceId: ctx.surfaceId,
      goal: args.goal,
      title: args.title,
      successCriteria: args.successCriteria,
      steps: args.steps,
    })
    ctx.activeTask = task
    ctx.sseWriter?.write({ type: 'plan_created', taskId: task.taskId, goal: task.goal, title: task.title, steps: task.steps, confidence: 'durable' })
    return {
      status: 'running',
      taskId: task.taskId,
      goal: task.goal,
      steps: task.steps,
      ...(supersededTaskId ? { supersededTaskId, taskBoundary: 'new_goal' } : {}),
    }
  }

  if (!task) return { status: 'error', error: 'No active task. Use action "start" first.' }

  if (action === 'checkpoint') {
    const updates = Array.isArray(args.updates) ? args.updates.slice(0, 8) : []
    if (!updates.length) return { status: 'error', error: 'checkpoint requires at least one step update' }
    const normalizedUpdates = []
    for (const update of updates) {
      const stepIndex = Math.trunc(Number(update?.stepIndex))
      if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= task.steps.length) {
        return { status: 'error', error: `stepIndex ${update?.stepIndex} is outside the active task` }
      }
      if (!STEP_STATUSES.includes(update?.status)) {
        return { status: 'error', error: `status must be one of ${STEP_STATUSES.join(', ')}` }
      }
      normalizedUpdates.push({ stepIndex, status: update.status, note: String(update.note || '').slice(0, 1000) || null })
    }
    const byIndex = new Map(normalizedUpdates.map((update) => [update.stepIndex, update]))
    const steps = task.steps.map((step, index) => {
      const update = byIndex.get(index)
      return update ? { ...step, status: update.status, note: update.note || step.note || null } : { ...step }
    })
    const phase = normalizedUpdates.some((update) => update.status === 'blocked') ? 'blocked' : 'working'
    task = await persistTask(ctx, { ...task, steps, phase })
    ctx.activeTask = task
    for (const update of normalizedUpdates) {
      ctx.sseWriter?.write({ type: 'plan_updated', taskId: task.taskId, stepIndex: update.stepIndex,
        status: update.status, note: steps[update.stepIndex].note })
    }
    return {
      status: 'ok',
      taskId: task.taskId,
      updates: normalizedUpdates.map((update) => ({ stepIndex: update.stepIndex, step: steps[update.stepIndex] })),
    }
  }

  if (action === 'update_step') {
    const stepIndex = Math.trunc(Number(args.stepIndex))
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= task.steps.length) {
      return { status: 'error', error: 'stepIndex is outside the active task' }
    }
    if (!STEP_STATUSES.includes(args.status)) {
      return { status: 'error', error: `status must be one of ${STEP_STATUSES.join(', ')}` }
    }
    const steps = task.steps.map((step, index) => index === stepIndex
      ? { ...step, status: args.status, note: String(args.note || step.note || '').slice(0, 1000) || null }
      : { ...step })
    task = await persistTask(ctx, { ...task, steps, phase: args.status === 'blocked' ? 'blocked' : 'working' })
    ctx.activeTask = task
    ctx.sseWriter?.write({ type: 'plan_updated', taskId: task.taskId, stepIndex, status: args.status, note: steps[stepIndex].note })
    return { status: 'ok', taskId: task.taskId, stepIndex, step: steps[stepIndex] }
  }

  if (action === 'diagnose') {
    const diagnosis = String(args.diagnosis || args.note || '').trim().slice(0, 1600)
    if (!diagnosis) return { status: 'error', error: 'diagnose requires evidence and a next attempt' }
    task = await persistTask(ctx, { ...task, diagnosis, phase: 'blocked' })
    ctx.activeTask = task
    return { status: 'recorded', taskId: task.taskId, diagnosis }
  }

  if (action === 'complete') {
    return completeTask(task, args, ctx)
  }

  if (action === 'cancel') {
    task = await persistTask(ctx, { ...task, status: 'cancelled', phase: 'cancelled', completionEvidence: String(args.note || '').slice(0, 1600) })
    ctx.activeTask = task
    ctx.sseWriter?.write({ type: 'plan_done', taskId: task.taskId })
    return { status: 'cancelled', taskId: task.taskId }
  }

  return { status: 'error', error: `Unknown action: ${action}` }
}
