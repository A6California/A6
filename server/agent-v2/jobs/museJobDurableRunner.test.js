import { describe, it, expect, vi, afterEach } from 'vitest'
import { isWorkflowRunnerEnabled } from './museJobDurableRunner.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('isWorkflowRunnerEnabled', () => {
  it('production requires MUSE_JOBS_WORKFLOW_ENABLED=true', () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('MUSE_JOBS_WORKFLOW_ENABLED', '')
    expect(isWorkflowRunnerEnabled()).toBe(false)
    vi.stubEnv('MUSE_JOBS_WORKFLOW_ENABLED', 'true')
    expect(isWorkflowRunnerEnabled()).toBe(true)
  })

  it('preview is on unless MUSE_JOBS_WORKFLOW_DISABLED=true', () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('MUSE_JOBS_WORKFLOW_DISABLED', '')
    expect(isWorkflowRunnerEnabled()).toBe(true)
    vi.stubEnv('MUSE_JOBS_WORKFLOW_DISABLED', 'true')
    expect(isWorkflowRunnerEnabled()).toBe(false)
  })
})
