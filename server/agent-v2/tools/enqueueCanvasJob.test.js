import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const createEmJob = vi.fn()
const requeueEmJobForWorker = vi.fn()
const executeEmDurableJobRunner = vi.fn()
let workflowEnabled = true

vi.mock('../jobs/museJobStore.js', () => ({
  createEmJob: (...a) => createEmJob(...a),
  requeueEmJobForWorker: (...a) => requeueEmJobForWorker(...a),
}))

vi.mock('../jobs/museJobDurableRunner.js', () => ({
  executeEmDurableJobRunner: (...a) => executeEmDurableJobRunner(...a),
  isWorkflowRunnerEnabled: () => workflowEnabled,
}))

const { handler, resolveWorkflowFirst } = await import('./enqueueCanvasJob.js')

const ctx = () => ({ kv: {}, userId: 'u1', surfaceId: 's1', sseWriter: { write: vi.fn() } })
const ORIGINAL_RUNNER = process.env.MUSE_JOBS_DEFAULT_RUNNER

beforeEach(() => {
  createEmJob.mockReset()
  requeueEmJobForWorker.mockReset()
  executeEmDurableJobRunner.mockReset()
  workflowEnabled = true
  delete process.env.MUSE_JOBS_DEFAULT_RUNNER
  createEmJob.mockImplementation(async (_kv, args) => ({
    jobId: 'job_1',
    jobType: 'research',
    title: args.title || 'Research',
    surfaceId: args.surfaceId,
    status: 'queued',
  }))
  executeEmDurableJobRunner.mockResolvedValue({ outcome: 'workflow_scheduled', jobId: 'job_1' })
})

afterEach(() => {
  if (ORIGINAL_RUNNER === undefined) delete process.env.MUSE_JOBS_DEFAULT_RUNNER
  else process.env.MUSE_JOBS_DEFAULT_RUNNER = ORIGINAL_RUNNER
})

describe('resolveWorkflowFirst', () => {
  it('defaults to the workflow runner', () => {
    expect(resolveWorkflowFirst({}, { workflowEnabled: true })).toBe(true)
  })

  it('never skips the queue when the workflow runner is unavailable', () => {
    // Skipping the queue with no runner to take the job would strand it forever.
    expect(resolveWorkflowFirst({}, { workflowEnabled: false })).toBe(false)
    expect(resolveWorkflowFirst({ workflowJobsBeta: true }, { workflowEnabled: false })).toBe(false)
  })

  it('honours an explicit cron override', () => {
    process.env.MUSE_JOBS_DEFAULT_RUNNER = 'cron'
    expect(resolveWorkflowFirst({}, { workflowEnabled: true })).toBe(false)
    process.env.MUSE_JOBS_DEFAULT_RUNNER = 'queue'
    expect(resolveWorkflowFirst({}, { workflowEnabled: true })).toBe(false)
  })

  it('stays on the queue when the host runs its own queue runner (local A6)', () => {
    expect(resolveWorkflowFirst({ jobQueueOnly: true }, { workflowEnabled: true })).toBe(false)
    expect(resolveWorkflowFirst({ jobQueueOnly: true, workflowJobsBeta: true }, { workflowEnabled: true })).toBe(false)
  })

  it('lets a per-session beta flag opt in past a cron override', () => {
    process.env.MUSE_JOBS_DEFAULT_RUNNER = 'cron'
    expect(resolveWorkflowFirst({ workflowJobsBeta: true }, { workflowEnabled: true })).toBe(true)
  })
})

describe('enqueue_research_report_job — runner selection', () => {
  it('starts a workflow and keeps the job out of the cron queue', async () => {
    const result = await handler({ topic: 'automation bias in design review' }, ctx())

    expect(createEmJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ skipWorkerQueue: true }))
    expect(executeEmDurableJobRunner).toHaveBeenCalled()
    expect(requeueEmJobForWorker).not.toHaveBeenCalled()
    expect(result.runnerOutcome).toBe('workflow_scheduled')
  })

  it('uses the cron queue when the workflow runner is disabled', async () => {
    workflowEnabled = false
    const result = await handler({ topic: 'automation bias in design review' }, ctx())

    expect(createEmJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ skipWorkerQueue: false }))
    expect(executeEmDurableJobRunner).not.toHaveBeenCalled()
    expect(requeueEmJobForWorker).not.toHaveBeenCalled()
    expect(result.runnerOutcome).toBeNull()
  })

  it('hands the job back to cron when the workflow start throws', async () => {
    executeEmDurableJobRunner.mockRejectedValue(new Error('workflow api down'))
    const result = await handler({ topic: 'automation bias in design review' }, ctx())

    expect(requeueEmJobForWorker).toHaveBeenCalled()
    expect(result.runnerOutcome).toBe('error_requeued_to_cron')
  })

  it('hands the job back to cron when the runner declines it', async () => {
    executeEmDurableJobRunner.mockResolvedValue({ outcome: 'disabled' })
    const result = await handler({ topic: 'automation bias in design review' }, ctx())

    expect(requeueEmJobForWorker).toHaveBeenCalled()
    expect(result.runnerOutcome).toBe('disabled_requeued_to_cron')
  })

  it('does not requeue a job the runner already finished inline', async () => {
    executeEmDurableJobRunner.mockResolvedValue({ outcome: 'inline_complete', jobId: 'job_1' })
    await handler({ topic: 'automation bias in design review' }, ctx())
    expect(requeueEmJobForWorker).not.toHaveBeenCalled()
  })

  it('survives a failing cron fallback without throwing at the caller', async () => {
    executeEmDurableJobRunner.mockResolvedValue({ outcome: 'disabled' })
    requeueEmJobForWorker.mockRejectedValue(new Error('kv down'))
    await expect(handler({ topic: 'automation bias in design review' }, ctx())).resolves.toMatchObject({
      jobId: 'job_1',
    })
  })

  it('rejects a topic that is too short before touching the job store', async () => {
    const result = await handler({ topic: 'ai' }, ctx())
    expect(result.error).toMatch(/topic is required/)
    expect(createEmJob).not.toHaveBeenCalled()
  })
})

describe('enqueue_research_report_job — earlier board sources', () => {
  it('freezes what earlier searches on the board found onto the job', async () => {
    const earlier = [{ title: 'E', url: 'https://e.example/x', content: 'E said it.' }]
    const recallResearch = vi.fn(async () => earlier)
    await handler({ topic: 'automation bias in design review' }, { ...ctx(), recallResearch })
    expect(recallResearch).toHaveBeenCalledWith('automation bias in design review')
    expect(createEmJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ boardSources: earlier }))
  })

  it('passes none when the host keeps no record (hosted)', async () => {
    await handler({ topic: 'automation bias in design review' }, ctx())
    expect(createEmJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ boardSources: [] }))
  })
})

describe('enqueue_research_report_job — planned queries', () => {
  it('forwards explicit queries to createEmJob, capped at 6', async () => {
    const queries = Array.from({ length: 8 }, (_, i) => `targeted domain query angle ${i}`)
    await handler({ topic: 'automation bias in design review', queries }, ctx())
    expect(createEmJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ queries: queries.slice(0, 6) }),
    )
  })
})
