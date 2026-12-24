import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createEmJob, getEmJob, PENDING_QUEUE_KEY } from '../server/agent-v2/jobs/museJobStore.js'
import { processNextEmJobTick } from '../server/agent-v2/jobs/museJobWorker.js'
import {
  RECIPES_USER_INDEX_KEY,
  getRecipeState,
  listRecipeJobsForSurface,
  upsertRecipeEnrollment,
} from '../server/agent-v2/recipes/recipeStore.js'
import { scanDueRecipes } from '../server/agent-v2/recipes/recipeScheduler.js'
import { MORNING_BRIEFING_RECIPE_ID } from '../server/agent-v2/recipes/morningBriefing.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// Smoke test: the shared (hosted-origin) job and recipe code runs against the
// local app-data KV. No ticker is wired here; that is the runner's job.

const clean = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  while (clean.length) await clean.pop()()
})

async function localKv() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  return createVaultKv(t.vault, t.ctx)
}

function stubNoNetwork() {
  const fetchSpy = vi.fn(async () => {
    throw new Error('network disabled in test')
  })
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

describe('shared job code on vault-kv', () => {
  it('enqueues a research job and advances it one tick', async () => {
    vi.stubEnv('A6_OPENROUTER_API_KEY', 'sk-test-not-real')
    const fetchSpy = stubNoNetwork()
    const kv = await localKv()

    const job = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails' })
    expect(job.status).toBe('queued')
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(1)
    expect(await kv.ttl(`muse-job:local:${job.jobId}`)).toBeGreaterThan(0)

    const tick = await processNextEmJobTick(kv)
    expect(tick).toMatchObject({ didWork: true, jobId: job.jobId, phase: 'research' })
    expect(tick.error).toBeUndefined()

    const saved = await getEmJob(kv, 'local', job.jobId)
    expect(saved.status).toBe('running')
    expect(saved.lockUntil).toBe(0)
    // Not finished, so the worker put it back on the queue.
    expect(await kv.lrange(PENDING_QUEUE_KEY, 0, -1)).toEqual([
      JSON.stringify({ userId: 'local', jobId: job.jobId }),
    ])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('reports an empty queue without work', async () => {
    const kv = await localKv()
    expect(await processNextEmJobTick(kv)).toEqual({ didWork: false })
  })
})

describe('shared recipe code on vault-kv', () => {
  it('enables a recipe, lists it, and scanDueRecipes enqueues the due run once', async () => {
    vi.stubEnv('MUSE_JOBS_WORKFLOW_DISABLED', 'true')
    stubNoNetwork()
    const kv = await localKv()

    await upsertRecipeEnrollment(kv, 'local', {
      recipeId: MORNING_BRIEFING_RECIPE_ID,
      schedule: '0 7 * * 1-5',
      timezone: 'UTC',
    })
    expect(await kv.smembers(RECIPES_USER_INDEX_KEY)).toEqual(['local'])
    const state = await getRecipeState(kv, 'local')
    expect(state.enrollments).toHaveLength(1)
    expect(state.enrollments[0]).toMatchObject({ recipeId: MORNING_BRIEFING_RECIPE_ID, enabled: true })

    // Monday 2026-09-28 08:00 UTC — an hour after the 07:00 slot.
    const now = new Date('2026-09-28T08:00:00Z')
    const results = await scanDueRecipes(kv, now)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      userId: 'local',
      recipeId: MORNING_BRIEFING_RECIPE_ID,
      surfaceId: 'daily-2026-09-28',
      runner: 'cron_queue',
    })
    const { jobId } = results[0]
    expect(jobId).toBeTruthy()
    expect(await listRecipeJobsForSurface(kv, 'local', 'daily-2026-09-28')).toEqual([jobId])
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(1)
    expect(await kv.ttl(`recipe-run:local:${MORNING_BRIEFING_RECIPE_ID}:2026-09-28`)).toBeGreaterThan(0)

    // A second scan the same day neither duplicates the run nor the job.
    const again = await scanDueRecipes(kv, new Date('2026-09-28T09:00:00Z'))
    expect(again).toEqual([
      { userId: 'local', recipeId: MORNING_BRIEFING_RECIPE_ID, skipped: 'already_enqueued' },
    ])
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(1)
  })
})
