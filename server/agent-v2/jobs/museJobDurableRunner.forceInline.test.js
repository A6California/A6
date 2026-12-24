import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  getEmJob: vi.fn(),
  runEmDurableJobInline: vi.fn(),
  runEmDurableJobWorkflow: Object.assign(vi.fn(), { workflowId: 'wf_test' }),
}))

// The runner imports the local stand-ins for the Workflow SDK, so those are what is mocked.
vi.mock('../../local-stubs/workflowApi.js', () => ({
  start: (...args) => mocks.start(...args),
}))

vi.mock('./museJobStore.js', () => ({
  getEmJob: (...args) => mocks.getEmJob(...args),
}))

vi.mock('./museJobInlineRunner.js', () => ({
  runEmDurableJobInline: (...args) => mocks.runEmDurableJobInline(...args),
}))

vi.mock('../../local-stubs/museDurableJob.workflow.js', () => ({
  runEmDurableJobWorkflow: mocks.runEmDurableJobWorkflow,
}))

const { executeEmDurableJobRunner } = await import('./museJobDurableRunner.js')

describe('executeEmDurableJobRunner forceInline', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('runs inline when forceInline is true even if workflow metadata exists', async () => {
    mocks.getEmJob.mockResolvedValueOnce({ jobId: 'mj_1', status: 'queued' })
    mocks.runEmDurableJobInline.mockResolvedValueOnce({
      job: { jobId: 'mj_1', status: 'done' },
      iterations: 4,
      truncated: false,
    })

    const result = await executeEmDurableJobRunner({}, 'dev-user', 'mj_1', {
      forceInline: true,
      logTag: 'test',
    })

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'inline_complete',
        jobId: 'mj_1',
        iterations: 4,
        truncated: false,
      })
    )
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.runEmDurableJobInline).toHaveBeenCalledWith({}, 'dev-user', 'mj_1')
  })

  it('still schedules workflow when metadata exists and forceInline is false', async () => {
    mocks.getEmJob.mockResolvedValueOnce({ jobId: 'mj_2', status: 'queued' })

    const result = await executeEmDurableJobRunner({}, 'dev-user', 'mj_2')

    expect(result).toEqual({ outcome: 'workflow_scheduled', jobId: 'mj_2' })
    expect(mocks.start).toHaveBeenCalledWith(mocks.runEmDurableJobWorkflow, ['dev-user', 'mj_2'])
    expect(mocks.runEmDurableJobInline).not.toHaveBeenCalled()
  })
})
