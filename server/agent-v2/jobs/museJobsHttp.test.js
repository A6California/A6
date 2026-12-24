/**
 * Handler-level checks for jobs cron + jobs API auth matrix (preview/ALLOW).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

const processEmJobBatch = vi.fn(async () => [{ jobId: 'x', ok: true }])
const scanDueRecipes = vi.fn(async () => [])
const executeEmDurableJobRunner = vi.fn()
const advanceEmJobOneStep = vi.fn(async (job) => {
  job.logs = [...(job.logs || []), 'Watcher noticed a change']
})

const createEmJob = vi.fn(async (_kv, input = {}) => ({
  jobId: 'jid',
  userId: input.userId,
  surfaceId: input.surfaceId,
  jobType: input.jobType || 'research',
  phase: input.jobType === 'watcher' ? 'watching' : 'queued',
  status: input.jobType === 'watcher' ? 'running' : 'queued',
  traceEntries: input.jobType === 'watcher' ? [] : undefined,
  canvasQueue: [],
}))
const getEmJob = vi.fn()
const saveEmJob = vi.fn(async (_kv, job) => job)
const requeueEmJobForWorker = vi.fn(async (_kv, job) => ({
  ...job,
  logs: [...(job.logs || []), 'Re-queued for background worker (test)'],
}))

vi.mock('@vercel/kv', () => {
  const store = new Map()
  return {
    kv: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, value, opts = {}) => {
        if (opts?.nx && store.has(key)) return null
        store.set(key, value)
        return 'OK'
      },
      del: async (key) => {
        store.delete(key)
        return 1
      },
    },
  }
})

vi.mock('./museJobWorker.js', () => ({
  processEmJobBatch: (...args) => processEmJobBatch(...args),
}))

vi.mock('../recipes/recipeScheduler.js', () => ({
  scanDueRecipes: (...args) => scanDueRecipes(...args),
}))

vi.mock('../recipes/recipeStore.js', () => ({
  listRecipeJobsForSurface: vi.fn(async () => []),
}))

vi.mock('../../../routes/api/auth/session-helpers.js', () => ({
  getSessionAndRefresh: vi.fn().mockResolvedValue(null),
}))

vi.mock('./museJobStore.js', () => ({
  JOB_TTL_SECONDS: 60 * 60 * 24 * 7,
  createEmJob: (...args) => createEmJob(...args),
  getEmJob: (...args) => getEmJob(...args),
  saveEmJob: (...args) => saveEmJob(...args),
  ackEmJobCanvasOps: vi.fn(),
  requeueEmJobForWorker: (...args) => requeueEmJobForWorker(...args),
}))

vi.mock('./museJobDurableRunner.js', () => ({
  executeEmDurableJobRunner: (...args) => executeEmDurableJobRunner(...args),
}))

vi.mock('./museJobStepLogic.js', () => ({
  advanceEmJobOneStep: (...args) => advanceEmJobOneStep(...args),
}))

import {
  handleEmJobsCron as jobsCronHandler,
} from '../../../routes/api/muse/jobs-cron.js'
import { handleEmJobsHttp as jobsHandler } from '../../../routes/api/muse/jobs.js'

function mockRes() {
  return {
    statusCode: 0,
    jsonBody: null,
    headers: {},
    setHeader() {},
    status(n) {
      this.statusCode = n
      return this
    },
    json(o) {
      this.jsonBody = o
      return this
    },
  }
}

describe('api/muse/jobs-cron', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    processEmJobBatch.mockClear()
    scanDueRecipes.mockClear()
  })

  it('POST succeeds without Bearer when VERCEL_ENV=preview and ALLOW_JOBS_CRON_DEV=true', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    const req = { method: 'POST', headers: {} }
    const res = mockRes()
    await jobsCronHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody.ok).toBe(true)
    expect(res.jsonBody.recipeResults).toEqual([])
  })

  it('POST returns 401 on preview when ALLOW_JOBS_CRON_DEV is not true', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
    const req = { method: 'POST', headers: {} }
    const res = mockRes()
    await jobsCronHandler(req, res)
    expect(res.statusCode).toBe(401)
    expect(res.jsonBody.error).toBe('Unauthorized')
  })

  it('POST succeeds without Bearer when VERCEL_ENV unset and ALLOW missing (anon jobs would work)', async () => {
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
    const req = { method: 'POST', headers: {} }
    const res = mockRes()
    await jobsCronHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody.ok).toBe(true)
  })
})

describe('api/muse/jobs', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    createEmJob.mockClear()
    getEmJob.mockClear()
    requeueEmJobForWorker.mockClear()
    executeEmDurableJobRunner.mockClear()
    advanceEmJobOneStep.mockClear()
    saveEmJob.mockClear()
  })

  it('POST create succeeds without session when VERCEL_ENV=preview and ALLOW_JOBS_CRON_DEV=true', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'canvas-bench-v2',
        title: 't',
        topic: 'hello world topic',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody.jobId).toBe('jid')
    expect(createEmJob).toHaveBeenCalled()
    expect(createEmJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipWorkerQueue: false }),
    )
  })

  it('POST create_watcher creates a watcher job without queueing worker work', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create_watcher',
        surfaceId: 'canvas-bench-v2',
        title: 'Watching',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody.jobId).toBe('jid')
    expect(res.jsonBody.job).toMatchObject({
      jobType: 'watcher',
      phase: 'watching',
      traceEntries: [],
      canvasQueue: [],
    })
    expect(createEmJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobType: 'watcher',
        skipWorkerQueue: true,
      }),
    )
  })

  it('POST create_watcher returns 400 without surfaceId', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'create_watcher' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(400)
    expect(res.jsonBody.error).toBe('surfaceId required')
  })

  it('POST create_watcher rejects a canvas-sync id before creating a job', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'create_watcher', surfaceId: 'project-11111111-2222-4333-8444-555555555555' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(400)
    expect(res.jsonBody.error).toBe('invalid surfaceId')
    expect(createEmJob).not.toHaveBeenCalled()
  })

  it('POST create_watcher is disabled in preview without the server flag', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create_watcher',
        surfaceId: 'canvas-bench-v2',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(403)
    expect(res.jsonBody.error).toBe('Presence watcher disabled')
  })

  it('POST create_watcher gives users outside the audience no watcher at all', async () => {
    // Background noticing is not merely quieter for them — there is no job to
    // tick, so no observations and no cost.
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', '')
    vi.stubEnv('MUSE_LONG_RUN_ESPEN_USER_ID', 'user_espen')
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'create_watcher', surfaceId: 'canvas-bench-v2' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(403)
    expect(createEmJob).not.toHaveBeenCalled()
  })

  it('POST tick_watcher refuses a tick from outside the audience', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', '0')
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'tick_watcher', jobId: 'watcher_1' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(403)
    expect(advanceEmJobOneStep).not.toHaveBeenCalled()
  })

  it('POST tick_watcher advances and saves a watcher job', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    getEmJob.mockResolvedValueOnce({
      jobId: 'watcher_1',
      userId: 'dev-user',
      surfaceId: 'canvas-bench-v2',
      jobType: 'watcher',
      status: 'running',
      phase: 'watching',
      logs: [],
      traceEntries: [],
      canvasQueue: [],
    })
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'tick_watcher',
        jobId: 'watcher_1',
        surfaceId: 'canvas-bench-v2',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    const [jobArg, , depsArg] = advanceEmJobOneStep.mock.calls[0]
    expect(jobArg).toMatchObject({ jobType: 'watcher' })
    expect(depsArg).toHaveProperty('kv')
    expect(depsArg).toHaveProperty('canvasRecordFallback')
    expect(saveEmJob).toHaveBeenCalled()
    expect(res.jsonBody.job.logs).toContain('Watcher noticed a change')
  })

  it('POST tick_watcher requires the current surface id', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'tick_watcher', jobId: 'watcher_1' },
    }
    const res = mockRes()

    await jobsHandler(req, res)

    expect(res.statusCode).toBe(400)
    expect(res.jsonBody.error).toBe('surfaceId required')
    expect(getEmJob).not.toHaveBeenCalled()
    expect(advanceEmJobOneStep).not.toHaveBeenCalled()
  })

  it('POST tick_watcher rejects a snapshot for a different surface', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    getEmJob.mockResolvedValueOnce({
      jobId: 'watcher_1',
      userId: 'dev-user',
      surfaceId: 'project-harbor:page-1',
      jobType: 'watcher',
      status: 'running',
      phase: 'watching',
    })
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'tick_watcher',
        jobId: 'watcher_1',
        surfaceId: 'project-northwind:page-1',
        snapshot: { shapes: { sketch: { type: 'image' } } },
      },
    }
    const res = mockRes()

    await jobsHandler(req, res)

    expect(res.statusCode).toBe(409)
    expect(res.jsonBody.error).toBe('watcher_surface_mismatch')
    expect(advanceEmJobOneStep).not.toHaveBeenCalled()
    expect(saveEmJob).not.toHaveBeenCalled()
  })

  it('POST tick_watcher returns 409 while another tick holds the lock', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('A6_PRESENCE_WATCHER', '1')
    vi.stubEnv('A6_CANVAS_EVOLUTION', 'all')
    let releaseAdvance
    const advanceGate = new Promise((resolve) => {
      releaseAdvance = resolve
    })
    advanceEmJobOneStep.mockImplementationOnce(() => advanceGate)
    getEmJob.mockResolvedValue({
      jobId: 'watcher_1',
      userId: 'dev-user',
      surfaceId: 'canvas-bench-v2',
      jobType: 'watcher',
      status: 'running',
      phase: 'watching',
      logs: [],
      traceEntries: [],
      canvasQueue: [],
    })
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'tick_watcher',
        jobId: 'watcher_1',
        surfaceId: 'canvas-bench-v2',
      },
    }
    const res1 = mockRes()
    const res2 = mockRes()
    const p1 = jobsHandler(req, res1)
    await new Promise((r) => setTimeout(r, 15))
    await jobsHandler(req, res2)
    expect(res2.statusCode).toBe(409)
    expect(res2.jsonBody.error).toBe('watcher_tick_contended')
    releaseAdvance()
    await p1
    expect(res1.statusCode).toBe(200)
  })

  it('POST create with runner workflow skips cron queue', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'canvas-bench-v2',
        title: 't',
        topic: 'hello world topic',
        runner: 'workflow',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(createEmJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipWorkerQueue: true }),
    )
    expect(executeEmDurableJobRunner).not.toHaveBeenCalled()
  })

  it('POST create rejects a canvas-sync id before creating a job', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'project-11111111-2222-4333-8444-555555555555',
        topic: 'hello world topic',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(400)
    expect(res.jsonBody.error).toBe('invalid surfaceId')
    expect(createEmJob).not.toHaveBeenCalled()
  })

  it('POST create uses workflow when MUSE_JOBS_DEFAULT_RUNNER=workflow', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('MUSE_JOBS_DEFAULT_RUNNER', 'workflow')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'canvas-bench-v2',
        title: 't',
        topic: 'hello world topic',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(createEmJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipWorkerQueue: true }),
    )
  })

  it('POST create auto-starts durable runner when MUSE_JOBS_AUTO_START_WORKFLOW=true', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    vi.stubEnv('MUSE_JOBS_AUTO_START_WORKFLOW', 'true')
    executeEmDurableJobRunner.mockResolvedValueOnce({
      outcome: 'workflow_scheduled',
      jobId: 'jid',
    })
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'canvas-bench-v2',
        title: 't',
        topic: 'hello world topic',
        runner: 'workflow',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(executeEmDurableJobRunner).toHaveBeenCalled()
    expect(res.jsonBody.workflowStart).toEqual(
      expect.objectContaining({ ok: true, accepted: true, mode: 'workflow' }),
    )
  })

  it('POST create returns 401 on preview without ALLOW_JOBS_CRON_DEV', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
    const req = {
      method: 'POST',
      headers: {},
      body: {
        operation: 'create',
        surfaceId: 'canvas-bench-v2',
        topic: 'hello world topic',
      },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(401)
  })

  it('GET uses query userId when session is missing (matches em-v2 stable device owner)', async () => {
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', '')
    getEmJob.mockResolvedValueOnce({ jobId: 'j1', userId: 'dev-abc123', status: 'queued' })
    const req = {
      method: 'GET',
      headers: {},
      query: { jobId: 'j1', userId: 'dev-abc123' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(getEmJob).toHaveBeenCalledWith(expect.anything(), 'dev-abc123', 'j1')
  })

  it('POST requeue calls worker list for queued job', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('ALLOW_JOBS_CRON_DEV', 'true')
    getEmJob.mockResolvedValueOnce({
      jobId: 'j1',
      userId: 'dev-user',
      status: 'queued',
      phase: 'queued',
      logs: ['Job created'],
    })
    const req = {
      method: 'POST',
      headers: {},
      body: { operation: 'requeue', jobId: 'j1' },
    }
    const res = mockRes()
    await jobsHandler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody.ok).toBe(true)
    expect(requeueEmJobForWorker).toHaveBeenCalled()
  })
})
