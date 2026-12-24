import { describe, expect, it } from 'vitest'
import {
  activeStepIndex,
  applyPlanEvent,
  describeApproval,
  dropFoldedMessages,
  enqueueMessage,
  HANDED_OVER_NOD,
  markQueuedMessage,
  nextQueuedNod,
  QUEUED_NOD_LINES,
  resetQueuedNods,
  normalizeTask,
  takeNextMessage,
} from '../src/services/museTaskPlan.js'

const created = {
  type: 'plan_created',
  taskId: 't1',
  goal: 'Organize into Now, Next, Later',
  steps: [
    { description: 'Group notes', status: 'in_progress' },
    { description: 'Add headings', status: 'pending' },
    { description: 'Check spacing', status: 'pending' },
  ],
}

describe('panel task state', () => {
  it('folds plan events into the checklist', () => {
    let task = applyPlanEvent(null, created)
    expect(activeStepIndex(task.steps)).toBe(0)
    task = applyPlanEvent(task, { type: 'plan_updated', taskId: 't1', stepIndex: 0, status: 'done', note: '10 notes grouped' })
    task = applyPlanEvent(task, { type: 'plan_updated', taskId: 't1', stepIndex: 1, status: 'in_progress' })
    expect(activeStepIndex(task.steps)).toBe(1)
    expect(task.steps.map((s) => s.status)).toEqual(['done', 'in_progress', 'pending'])
    expect(applyPlanEvent(task, { type: 'plan_updated', taskId: 'other', stepIndex: 1, status: 'done' })).toBe(task)
    expect(applyPlanEvent(task, { type: 'plan_done', taskId: 't1' }).status).toBe('done')
    expect(applyPlanEvent(task, { type: 'task', task: null })).toBeNull()
  })

  it('treats a stopped step as the one to resume', () => {
    expect(activeStepIndex([{ status: 'done' }, { status: 'blocked' }, { status: 'pending' }])).toBe(1)
    expect(activeStepIndex([{ status: 'done' }, { status: 'skipped' }])).toBe(-1)
  })

  it('keeps the checklist headline short', () => {
    expect(applyPlanEvent(null, { ...created, title: 'Now, Next, Later' }).title).toBe('Now, Next, Later')
    expect(normalizeTask({ taskId: 't', goal: 'Organize the board into Now, Next, Later with a heading on each', steps: [] }).title)
      .toBe('Organize the board into Now…')
    expect(normalizeTask({ taskId: 't', goal: 'Tidy the board', steps: [] }).title).toBe('Tidy the board')
  })

  it('asks for a bulk change in one plain sentence', () => {
    expect(describeApproval({ total: 10, counts: { move: 10, create: 3 }, labels: ['Now', 'Next'] }))
      .toBe('This moves 10 items and adds 3 new ones, including “Now” and “Next”.')
    expect(describeApproval({ total: 3, counts: { delete: 3 }, labels: [] })).toBe('This deletes 3 items.')
    expect(describeApproval({ total: 8, alreadyApplied: 7, counts: { move: 8 } }))
      .toBe("I've changed 7 items in this step, and the next edit would make 8.")
  })

  it('queues messages while Em works and sends them one at a time after', () => {
    let queue = enqueueMessage([], '  also make the headings bigger ')
    queue = enqueueMessage(queue, '')
    queue = enqueueMessage(queue, ' \u200B ')
    queue = enqueueMessage(queue, 'thanks')
    expect(queue.map((item) => item.text)).toEqual(['also make the headings bigger', 'thanks'])
    expect(takeNextMessage(queue, { busy: true, ready: true }).next).toBeNull()
    const first = takeNextMessage(queue, { busy: false, ready: true })
    expect(first.next.text).toBe('also make the headings bigger')
    expect(first.queue).toHaveLength(1)
  })

  it('a message handed to the running turn waits until the hand-off settles', () => {
    let queue = enqueueMessage([], 'make it blue')
    queue = markQueuedMessage(queue, queue[0].id, 'sending')
    expect(takeNextMessage(queue, { busy: false, ready: true }).next).toBeNull()
    queue = markQueuedMessage(queue, queue[0].id, 'sent')
    expect(queue[0]).toMatchObject({ sent: true, nod: HANDED_OVER_NOD })
    expect(queue[0].sending).toBeUndefined()
    // The turn ended before Em read it: it runs as the next turn.
    expect(takeNextMessage(queue, { busy: false, ready: true }).next.text).toBe('make it blue')
    // Em read it mid-turn: it leaves the queue.
    expect(dropFoldedMessages(queue, [queue[0].id])).toEqual([])
    // Two sends in the same moment never share an id.
    expect(enqueueMessage([], 'a')[0].id).not.toBe(enqueueMessage([], 'b')[0].id)
  })

  it('each queued message gets Em\'s instant line, rotated, never a question or board promise', () => {
    resetQueuedNods()
    let queue = enqueueMessage([], 'first')
    queue = enqueueMessage(queue, '   ')
    queue = enqueueMessage(queue, 'second')
    expect(queue.map((item) => item.nod)).toEqual([QUEUED_NOD_LINES[0], QUEUED_NOD_LINES[1]])
    resetQueuedNods()
    const seen = QUEUED_NOD_LINES.map(() => nextQueuedNod())
    expect(new Set(seen).size).toBe(QUEUED_NOD_LINES.length)
    expect(nextQueuedNod()).toBe(QUEUED_NOD_LINES[0])
    for (const line of QUEUED_NOD_LINES) {
      expect(line).not.toMatch(/[?]/)
      expect(line).not.toMatch(/\b(board|canvas|sticky|shape)\b/i)
      expect(line.split(/\s+/).length).toBeLessThanOrEqual(12)
    }
  })
})
