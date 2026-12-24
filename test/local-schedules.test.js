import { readFile, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { doctor } from '../src/commands/doctor.js'
import { runCli } from '../src/cli.js'
import { appDataPaths, vaultPaths } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { localCapabilityAccess } from '../src/runtime/local-skills.js'
import { scanSchedules } from '../src/runtime/local-schedules.js'
import { describeNextRun, describeSchedule, describeWhen, machineTimeZone, readVaultSchedules } from '../src/vault/schedules.js'
import { arrivalLine, readyNotificationText } from '../src/services/museJobDelivery.js'
import { getEmJob, PENDING_QUEUE_KEY } from '../server/agent-v2/jobs/museJobStore.js'
import {
  RECIPES_USER_INDEX_KEY,
  disableRecipeEnrollment,
  getRecipeState,
  markRecipeRun,
  upsertRecipeEnrollment,
} from '../server/agent-v2/recipes/recipeStore.js'
import { CAPABILITY } from '../server/agent-v2/access/capabilityPolicy.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
const realFetch = globalThis.fetch

afterEach(async () => {
  while (clean.length) await clean.pop()()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const BRIEFING = 'morning-briefing'
// Monday 28 September 2026, 09:00 UTC: two hours after a 07:00 slot.
const MONDAY_9 = new Date('2026-09-28T09:00:00Z')

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  return t
}

async function serve(t, extra = {}) {
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    jevFetch: async () => { throw new Error('offline') },
    ...extra,
    jobRunnerOptions: { idleMs: 50, ...(extra.jobRunnerOptions || {}) },
  })
  const close = started.close
  let closed = null
  started.close = () => (closed ||= close())
  clean.push(() => started.close())
  return started
}

async function weekdayBriefing(kv, patch = {}) {
  return upsertRecipeEnrollment(kv, 'local', {
    recipeId: BRIEFING,
    schedule: '0 7 * * 1-5',
    timezone: 'UTC',
    params: { topic: 'design news' },
    ...patch,
  })
}

async function getJson(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  return { status: res.status, body: await res.json() }
}

async function postJson(port, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

async function listen(port) {
  const controller = new AbortController()
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/events`, { signal: controller.signal })
  const events = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  ;(async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let end
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch { /* aborted */ }
  })()
  clean.push(() => controller.abort())
  return events
}

async function waitFor(check, { timeout = 15_000, step = 25 } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeout) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

/** Fake OpenRouter for the morning briefing: web search, then key points. */
function stubOpenRouter() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    calls.push(body)
    const text = body.plugins
      ? 'Design news: a new type foundry opened in Oslo. A museum reopened its design wing.'
      : JSON.stringify({ oneLiner: 'Type and museums', keyPoints: ['A type foundry opened in Oslo', 'A design wing reopened'] })
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }],
    }), { status: 200 })
  }))
  return calls
}

const tickNothing = () => vi.fn(async () => ({ didWork: false }))

describe('schedules in the vault', () => {
  it('saves what the person asked for in .a6/schedules.json and run history in app-data', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    await markRecipeRun(kv, 'local', `${BRIEFING}:2026-09-28`, { status: 'done', jobId: 'mj_1' })

    const file = JSON.parse(await readFile(vaultPaths(t.vault).schedules, 'utf8'))
    expect(file.format).toBe(1)
    expect(file.about).toMatch(/only while A6 is open/)
    expect(file.schedules).toEqual([expect.objectContaining({
      id: BRIEFING,
      when: describeWhen({ schedule: '0 7 * * 1-5', timezone: 'UTC' }),
      enabled: true,
      schedule: '0 7 * * 1-5',
      timezone: 'UTC',
      params: { topic: 'design news' },
    })])
    // Run history is not user intent: it stays out of the vault.
    expect(JSON.stringify(file)).not.toContain('mj_1')
    const runsFile = JSON.parse(await readFile(`${appDataPaths(t.vault, t.ctx.env, 'linux').root}/kv/recipes:local.json`, 'utf8'))
    expect(runsFile.runs[`${BRIEFING}:2026-09-28`]).toMatchObject({ status: 'done', jobId: 'mj_1' })
    expect(runsFile.enrollments).toBeUndefined()

    // Round trip through the shared store.
    const state = await getRecipeState(kv, 'local')
    expect(state.enrollments).toHaveLength(1)
    expect(state.enrollments[0]).toMatchObject({ recipeId: BRIEFING, timezone: 'UTC', enabled: true })
    expect(state.enrollments[0].when).toBeUndefined()
    expect(state.runs[`${BRIEFING}:2026-09-28`].status).toBe('done')
  })

  it('survives a deleted app-data folder and a6 doctor --rebuild, and still runs', async () => {
    const t = await vault()
    await weekdayBriefing(createVaultKv(t.vault, t.ctx))
    await rm(appDataPaths(t.vault, t.ctx.env, 'linux').root, { recursive: true, force: true })
    const report = await doctor(t.vault, { rebuild: true }, t.ctx)
    expect(report.errors).toEqual([])

    const kv = createVaultKv(t.vault, t.ctx)
    expect(await kv.smembers(RECIPES_USER_INDEX_KEY)).toEqual(['local'])
    const results = await scanSchedules(kv, MONDAY_9)
    expect(results).toEqual([expect.objectContaining({ recipeId: BRIEFING, surfaceId: 'daily-2026-09-28', runner: 'cron_queue' })])
  })

  it('does not put back a schedule the person turned off when a stale run write lands', async () => {
    const t = await vault()
    const runner = createVaultKv(t.vault, t.ctx)
    const em = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(em)
    // The runner reads the document (schedule on)…
    const stale = await runner.get('recipes:local')
    // …the person turns it off meanwhile…
    await disableRecipeEnrollment(em, 'local', BRIEFING)
    // …then the runner writes back only a run.
    stale.runs = { [`${BRIEFING}:2026-09-28`]: { status: 'done', updatedAt: new Date().toISOString() } }
    await runner.set('recipes:local', stale)

    const { enrollments } = await readVaultSchedules(t.vault)
    expect(enrollments[0].enabled).toBe(false)
    expect((await getRecipeState(em, 'local')).runs[`${BRIEFING}:2026-09-28`].status).toBe('done')
  })

  it('refuses to overwrite a schedules file that is not valid JSON', async () => {
    const t = await vault()
    await writeFile(vaultPaths(t.vault).schedules, '{ "schedules": [ half an edit')
    const kv = createVaultKv(t.vault, t.ctx)
    expect(await scanSchedules(kv, MONDAY_9)).toEqual([])
    await expect(weekdayBriefing(kv)).rejects.toThrow(/not valid JSON/)
    expect(await readFile(vaultPaths(t.vault).schedules, 'utf8')).toContain('half an edit')
  })

  it('finds the card an earlier run placed on the board, so a rerun updates it in place', async () => {
    const t = await vault()
    const { saveCanvas } = await import('../src/storage/store.js')
    const { loadRecipeArtifact } = await import('../server/agent-v2/recipes/recipeShapeResolver.js')
    const meta = { source: `recipe:${BRIEFING}` }
    await saveCanvas(t.vault, {
      kind: 'daily',
      id: '2026-09-28',
      snapshot: {
        version: 2,
        pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        currentPageId: 'page-1',
        shapes: {
          f1: { id: 'f1', type: 'frame', x: 120, y: 120, w: 920, h: 640, parentId: null, meta, props: {} },
          d1: { id: 'd1', type: 'document', x: 144, y: 144, w: 872, h: 592, parentId: 'f1', meta, props: {} },
        },
      },
    }, t.ctx)
    const kv = createVaultKv(t.vault, t.ctx)
    const artifact = await loadRecipeArtifact(kv, 'local', 'daily-2026-09-28', BRIEFING)
    expect(artifact).toMatchObject({ frameId: 'f1', documentId: 'd1', x: 120, y: 120 })
    expect(await loadRecipeArtifact(kv, 'local', 'daily-2026-09-29', BRIEFING)).toBeNull()
  })

  it('lists, turns off and removes schedules from the CLI', async () => {
    const t = await vault()
    await weekdayBriefing(createVaultKv(t.vault, t.ctx), { timezone: machineTimeZone() })
    const out = []
    const io = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => out.push(s) }, env: t.ctx.env, cwd: t.root }
    expect(await runCli(['schedules', 'ls', '--vault', t.vault], io)).toBe(0)
    expect(out.join('')).toContain(`${BRIEFING}  on   every weekday at 07:00`)
    expect(await runCli(['schedules', 'off', BRIEFING, '--vault', t.vault], io)).toBe(0)
    expect((await readVaultSchedules(t.vault)).enrollments[0].enabled).toBe(false)
    expect(await scanSchedules(createVaultKv(t.vault, t.ctx), MONDAY_9)).toEqual([])
    expect(await runCli(['schedules', 'rm', BRIEFING, '--vault', t.vault], io)).toBe(0)
    expect((await readVaultSchedules(t.vault)).enrollments).toEqual([])
    expect(await runCli(['schedules', 'off', 'nope', '--vault', t.vault], io)).toBe(1)
  })
})

describe('local scheduler', () => {
  it('enqueues a due schedule once at boot, and not again on the next scans', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    const tick = tickNothing()
    const started = await serve(t, { jobRunnerOptions: { tick, clock: () => MONDAY_9, scanMs: 20 } })
    expect(started.jobRunner.stats.scheduled).toHaveLength(1)
    const [jobId] = started.jobRunner.stats.scheduled
    const job = await getEmJob(kv, 'local', jobId)
    expect(job).toMatchObject({ jobType: 'recipe', recipeId: BRIEFING, surfaceId: 'daily-2026-09-28', targetDate: '2026-09-28', title: 'Morning Briefing' })
    expect(await kv.lrange(PENDING_QUEUE_KEY, 0, -1)).toEqual([JSON.stringify({ userId: 'local', jobId })])

    // The minute scan keeps running and finds nothing new.
    await waitFor(() => started.jobRunner.stats.scans >= 3)
    expect(started.jobRunner.stats.scheduled).toEqual([jobId])
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(1)
  })

  it('never double-runs: a second process stays in standby, and a lost run record still hits the day lock', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    const first = await serve(t, { jobRunnerOptions: { tick: tickNothing(), clock: () => MONDAY_9 } })
    const second = await serve(t, { jobRunnerOptions: { tick: tickNothing(), clock: () => MONDAY_9, scanMs: 10 } })
    expect(first.jobRunner.stats.scheduled).toHaveLength(1)
    expect(second.jobRunner.leased).toBe(false)
    expect(second.jobRunner.stats.scans).toBe(0)
    expect(await second.jobRunner.scanSchedules()).toEqual([])

    // Even if app-data lost today's run record, the day's nx lock holds.
    await rm(`${appDataPaths(t.vault, t.ctx.env, 'linux').root}/kv/recipes:local.json`)
    expect(await scanSchedules(kv, MONDAY_9)).toEqual([{ userId: 'local', recipeId: BRIEFING, skipped: 'locked' }])
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(1)
  })

  it('catches up once after a missed day, without backfilling the days before', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    // A6 was closed all of Monday and opens on Tuesday at 10:00.
    const tuesday10 = new Date('2026-09-29T10:00:00Z')
    const first = await serve(t, { jobRunnerOptions: { tick: tickNothing(), clock: () => tuesday10 } })
    expect(first.jobRunner.stats.scheduled).toHaveLength(1)
    const job = await getEmJob(kv, 'local', first.jobRunner.stats.scheduled[0])
    expect(job.targetDate).toBe('2026-09-29')
    await first.close()

    // Opening again the same day starts nothing.
    const again = await serve(t, { jobRunnerOptions: { tick: tickNothing(), clock: () => new Date('2026-09-29T15:00:00Z') } })
    expect(again.jobRunner.stats.scheduled).toEqual([])
    const state = await getRecipeState(kv, 'local')
    expect(Object.keys(state.runs)).toEqual([`${BRIEFING}:2026-09-29`])
  })

  it('does not run before the time, on a day off, or when turned off', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    expect(await scanSchedules(kv, new Date('2026-09-28T06:59:00Z'))).toEqual([expect.objectContaining({ skipped: 'before_schedule' })])
    expect(await scanSchedules(kv, new Date('2026-09-27T09:00:00Z'))).toEqual([expect.objectContaining({ skipped: 'wrong_day' })])
    await disableRecipeEnrollment(kv, 'local', BRIEFING)
    const started = await serve(t, { jobRunnerOptions: { tick: tickNothing(), clock: () => MONDAY_9 } })
    expect(started.jobRunner.stats.scans).toBe(1)
    expect(started.jobRunner.stats.scheduled).toEqual([])
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(0)
  })

  it('runs the briefing and hands it to today\'s daily board the way research is delivered', async () => {
    const t = await vault()
    const calls = stubOpenRouter()
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    const started = await serve(t, { jobRunnerOptions: { clock: () => MONDAY_9 } })
    const events = await listen(started.port)
    started.jobRunner.poke()

    const ready = await waitFor(() => events.find((event) => event.type === 'job_ready'))
    expect(ready).toMatchObject({ jobType: 'recipe', surfaceId: 'daily-2026-09-28', title: 'Morning Briefing', href: '/canvas/2026-09-28', boardTitle: 'Sep 28' })
    expect(calls.some((body) => body.plugins)).toBe(true)

    // Badge and the Em line.
    const boards = await getJson(started.port, '/api/muse/jobs/ready')
    expect(boards.body.boards).toEqual([expect.objectContaining({ surfaceId: 'daily-2026-09-28', count: 1 })])
    expect(arrivalLine({ ...ready, state: 'ready' }, 'home')).toEqual({ text: 'Your scheduled “Morning Briefing” is ready on Sep 28.', action: 'open' })
    expect(arrivalLine({ ...ready, title: 'Preview: Morning Briefing', preview: true, state: 'ready' }, 'daily-2026-09-28').text).toBe('Your “Preview: Morning Briefing” is ready.')
    expect(readyNotificationText(ready)).toEqual({ title: 'Scheduled update ready', body: '“Morning Briefing” is ready on Sep 28.' })

    // The open daily board gets new items only (no approval needed), then acks.
    const pending = await getJson(started.port, '/api/muse/jobs?surfaceId=daily-2026-09-28')
    const [result] = pending.body.ready
    expect(result.ops.every((op) => op.actionType === 'create')).toBe(true)
    expect(result.ops.map((op) => op.params.type)).toEqual(expect.arrayContaining(['frame', 'document']))
    const doc = result.ops.find((op) => op.params.type === 'document')
    expect(doc.params.config.content).toContain('A type foundry opened in Oslo')
    const ack = await postJson(started.port, '/api/muse/jobs/ack', { jobId: result.jobId, appliedOpIds: result.ops.map((op) => op.opId) })
    expect(ack.body).toEqual({ ok: true, remaining: 0 })
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])

    const state = await getRecipeState(kv, 'local')
    expect(state.runs[`${BRIEFING}:2026-09-28`]).toMatchObject({ status: 'done', jobId: result.jobId })
  })

  it('does not retry a failed scheduled run every minute', async () => {
    const t = await vault()
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (String(url).startsWith('https://openrouter.ai/')
      ? Promise.reject(new Error('network down'))
      : realFetch(url, init))))
    const kv = createVaultKv(t.vault, t.ctx)
    await weekdayBriefing(kv)
    const started = await serve(t, { jobRunnerOptions: { clock: () => MONDAY_9, scanMs: 20 } })
    const events = await listen(started.port)
    started.jobRunner.poke()
    const failed = await waitFor(() => events.find((event) => event.type === 'job_failed'))
    expect(failed.jobType).toBe('recipe')
    const scansAfter = started.jobRunner.stats.scans
    await waitFor(() => started.jobRunner.stats.scans >= scansAfter + 3)
    expect(started.jobRunner.stats.scheduled).toEqual([failed.jobId])
    expect(arrivalLine({ ...failed, state: 'failed' }, 'daily-2026-09-28').text).toBe('Your scheduled “Morning Briefing” couldn\'t finish.')
  })
})

describe('Em and schedules', () => {
  it('keeps the runner on, and legacy recipe access only when Editions are turned off', () => {
    // Editions are off by default; when enabled they replace form recipes, and schedules already saved still run.
    expect(localCapabilityAccess()[CAPABILITY.EDITIONS]).toBe(false)
    expect(localCapabilityAccess({ editions: true })[CAPABILITY.RECIPE_AUTHORING]).toBe(false)
    expect(localCapabilityAccess({ editions: false })[CAPABILITY.RECIPE_AUTHORING]).toBe(true)
    expect(localCapabilityAccess()[CAPABILITY.BACKGROUND_JOBS]).toBe(true)
  })

  it('describes a schedule exactly as stored', () => {
    const zone = machineTimeZone()
    expect(describeSchedule({ schedule: '0 7 * * 1-5', timezone: zone }))
      .toBe('every weekday at 07:00, while A6 is open — if A6 is closed then, it runs once when you next open it that day')
    expect(describeSchedule({ schedule: '30 18 * * 1,3,5', timezone: zone })).toMatch(/^every Monday, Wednesday and Friday at 18:30,/)
    expect(describeSchedule({ schedule: '0 9 * * *', timezone: 'Asia/Tokyo' }, { localZone: 'Europe/Oslo' })).toMatch(/^every day at 09:00 \(Asia\/Tokyo time\),/)
    expect(describeSchedule({ schedule: '0 7 * * 1-5', enabled: false, timezone: zone })).toBe('off (was every weekday at 07:00)')
    expect(describeNextRun({ recipeId: BRIEFING, schedule: '0 7 * * 1-5', timezone: 'UTC' }, { now: new Date('2026-09-28T06:00:00Z') })).toBe('today at 07:00')
    expect(describeNextRun({ recipeId: BRIEFING, schedule: '0 7 * * 1-5', timezone: 'UTC' }, { now: MONDAY_9, runs: { [`${BRIEFING}:2026-09-28`]: { status: 'done' } } })).toBe('tomorrow at 07:00')
    expect(describeNextRun({ recipeId: BRIEFING, schedule: '0 7 * * 1-5', timezone: 'UTC' }, { now: new Date('2026-10-02T09:00:00Z'), runs: { [`${BRIEFING}:2026-10-02`]: { status: 'done' } } })).toBe('Monday at 07:00')
  })
})
