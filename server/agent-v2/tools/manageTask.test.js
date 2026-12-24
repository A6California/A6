import { describe, expect, it } from 'vitest'
import {
  applyTaskDependencyResolution,
  getActiveTask,
  linkTaskDependency,
} from '../tasks/activeTaskStore.js'
import { handler } from './manageTask.js'

function context() {
  const values = new Map()
  return {
    kv: { get: async key => values.get(key) ?? null, set: async (key, value) => values.set(key, value), del: async key => values.delete(key) },
    userId: 'u1', surfaceId: 's1', sseWriter: { write() {} },
  }
}

describe('manage_task', () => {
  it('preserves progress, refuses early completion, and supersedes an old goal', async () => {
    const ctx = context()
    const first = await handler({ action: 'start', goal: 'Build a cover', steps: ['Compose', 'Verify'] }, ctx)
    expect((await handler({ action: 'complete' }, ctx)).status).toBe('error')
    await handler({ action: 'checkpoint', updates: [{ stepIndex: 0, status: 'done', note: 'Cover exists.' }] }, ctx)
    expect(ctx.activeTask.steps[0]).toMatchObject({ status: 'done', note: 'Cover exists.' })
    const second = await handler({ action: 'start', goal: 'Build an index', steps: ['Sequence', 'Verify'] }, ctx)
    expect(second).toMatchObject({ supersededTaskId: first.taskId, taskBoundary: 'new_goal' })
  })

  it('holds resumed task progress in memory until the caller commits the successful turn', async () => {
    const ctx = context()
    await handler({ action: 'start', goal: 'Finish the spread', steps: ['Generate image', 'Place image'] }, ctx)
    const persistedBefore = await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)
    ctx.deferActiveTaskPersistence = true

    await handler({ action: 'update_step', stepIndex: 0, status: 'done', note: 'Image landed.' }, ctx)

    expect(ctx.activeTask.steps[0]).toMatchObject({ status: 'done', note: 'Image landed.' })
    const persistedDuringResume = await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)
    expect(persistedDuringResume.steps[0]).toEqual(persistedBefore.steps[0])
    expect((await handler({ action: 'start', goal: 'Wrong boundary', steps: ['One', 'Two'] }, ctx)).status).toBe('error')
  })

  it('previews a landed dependency without advancing durable state', async () => {
    const ctx = context()
    await handler({ action: 'start', goal: 'Finish the spread', steps: ['Generate image', 'Place image'] }, ctx)
    const waiting = await linkTaskDependency(ctx.kv, ctx.activeTask, {
      jobId: 'job-123',
      nextAction: 'Place the generated image.',
    })

    const preview = applyTaskDependencyResolution(waiting, 'job-123')

    expect(preview).toMatchObject({ phase: 'working', waitingFor: null })
    expect(preview.steps[0].status).toBe('done')
    const persisted = await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)
    expect(persisted).toMatchObject({ phase: 'waiting_for_dependency' })
    expect(persisted.steps[0].status).toBe('waiting')
  })
})

describe('manage_task complete with a note', () => {
  it('closes the pending and in-progress steps in the same call and completes', async () => {
    const ctx = context()
    await handler({ action: 'start', goal: 'Make a map', steps: ['Draft', 'Connect', 'Check'] }, ctx)
    await handler({ action: 'update_step', stepIndex: 0, status: 'done', note: 'Drafted.' }, ctx)
    await handler({ action: 'update_step', stepIndex: 1, status: 'in_progress' }, ctx)
    ctx.activeTask = null
    const done = await handler({ action: 'complete', note: 'Map is on the board and looked at.' }, ctx)
    expect(done).toMatchObject({ status: 'done', closedSteps: [1, 2] })
    expect(ctx.activeTask.steps.map((step) => step.status)).toEqual(['done', 'done', 'done'])
    expect(ctx.activeTask.steps[0].note).toBe('Drafted.')
    expect(ctx.activeTask.steps[2].note).toBe('Map is on the board and looked at.')
  })

  it('still refuses without a note, and closes nothing', async () => {
    const ctx = context()
    await handler({ action: 'start', goal: 'Make a map', steps: ['Draft', 'Check'] }, ctx)
    ctx.activeTask = null
    const refused = await handler({ action: 'complete', note: '   ' }, ctx)
    expect(refused).toMatchObject({ status: 'error', error: 'Cannot complete: task steps remain unfinished.' })
    expect(refused.unfinished.map((step) => step.status)).toEqual(['in_progress', 'pending'])
    const saved = await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)
    expect(saved.steps.map((step) => step.status)).toEqual(['in_progress', 'pending'])
  })

  it.each(['blocked', 'waiting'])('refuses while a step is %s, and closes none of the others', async (status) => {
    const ctx = context()
    await handler({ action: 'start', goal: 'Make a map', steps: ['Draft', 'Wait for image'] }, ctx)
    await handler({ action: 'update_step', stepIndex: 1, status, note: 'needs them' }, ctx)
    ctx.activeTask = null
    const refused = await handler({ action: 'complete', note: 'done' }, ctx)
    expect(refused).toMatchObject({ status: 'error', error: 'Cannot complete: task steps remain unfinished.' })
    expect(refused.unfinished.map((step) => step.status)).toEqual(['in_progress', status])
    const saved = await getActiveTask(ctx.kv, ctx.userId, ctx.surfaceId)
    expect(saved.status).not.toBe('done')
    expect(saved.steps[0].status).toBe('in_progress')
  })

  it('emits plan_updated for auto-closed steps before plan_done so the panel checks them off', async () => {
    const events = []
    const ctx = { ...context(), sseWriter: { write: (event) => events.push(event) } }
    await handler({ action: 'start', goal: 'Build a flow', steps: ['Draft', 'Verify'] }, ctx)
    events.length = 0
    const res = await handler({ action: 'complete', note: 'Flow built and verified' }, ctx)
    expect(res).toMatchObject({ status: 'done', closedSteps: [0, 1] })
    expect(events.map((e) => [e.type, e.stepIndex, e.status])).toEqual([
      ['plan_updated', 0, 'done'],
      ['plan_updated', 1, 'done'],
      ['plan_done', undefined, undefined],
    ])
  })
})

describe('formatActiveTaskForPrompt', () => {
  it('states the task as facts: steps, current step, and what the user skipped or stopped', async () => {
    const { formatActiveTaskForPrompt, USER_SKIPPED_NOTE, USER_STOPPED_NOTE } = await import('../tasks/activeTaskStore.js')
    const text = formatActiveTaskForPrompt({
      taskId: 'mt_1',
      goal: 'Organize the board into Now, Next, Later',
      successCriteria: ['Three labelled columns'],
      steps: [
        { description: 'Group notes', status: 'done', note: null },
        { description: 'Add headings', status: 'skipped', note: USER_SKIPPED_NOTE },
        { description: 'Add summaries', status: 'blocked', note: USER_STOPPED_NOTE },
        { description: 'Check spacing', status: 'pending', note: null },
      ],
      phase: 'blocked',
    })
    expect(text).toContain('## Active task')
    expect(text).toContain('Goal: Organize the board into Now, Next, Later')
    expect(text).toContain('- Three labelled columns')
    expect(text).toContain('3. [blocked] Add summaries; Stopped by the user.')
    expect(text).toContain('Current step: 3')
    expect(text).toContain('Skipped by the user: step 2')
    expect(text).toContain('Stopped by the user: step 3')
    expect(text).not.toMatch(/Continue it unless|Use manage_task|must|should/i)
    expect(formatActiveTaskForPrompt(null)).toBe('')
  })
})
