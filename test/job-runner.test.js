import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { appDataPaths } from '../src/lib/paths.js'
import { createJobLease, LEASE_FILE } from '../src/runtime/job-lease.js'
import { describeReminder, jobProgress, surfaceHref } from '../src/runtime/job-runner.js'
import { researchTaskTitle } from '../src/runtime/muse-task.js'
import { readBoardMark, writeBoardMark } from '../src/runtime/board-mark.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createEmJob, getEmJob, PENDING_QUEUE_KEY, saveEmJob } from '../server/agent-v2/jobs/museJobStore.js'
import { createActiveTask, getActiveTask } from '../server/agent-v2/tasks/activeTaskStore.js'
import { rmTempRoot, tempCtx } from './helpers.js'
import { readResearchRecord } from '../src/vault/research-record.js'

const clean = []

afterEach(async () => {
  while (clean.length) await clean.pop()()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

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

/** Collect runtime events from GET /api/muse/events. */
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

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text.split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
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

const SEARCH_TEXT = 'Solar sails use radiation pressure from sunlight to push a thin reflective membrane. '.repeat(20)
const REPORT_HTML = `<h1>Solar Sails</h1><p>${'Light pressure is small but constant, so sails accelerate for months. '.repeat(8)}</p>`

/**
 * Fake OpenRouter for the shared research job: web search answers with text,
 * the writer answers with a report. `gate` holds searches until released.
 */
function stubOpenRouter({ gate = null } = {}) {
  const calls = []
  const fetchStub = vi.fn(async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    calls.push({ url: target, body })
    if (body.plugins) {
      if (gate) await gate
      return new Response(JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: SEARCH_TEXT, annotations: [{
          type: 'url_citation',
          url_citation: { url: 'https://sails.example/light', title: 'Light sails', content: 'A light sail is pushed by photons from the Sun, with no fuel on board.' },
        }] }] }],
      }), { status: 200 })
    }
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ html: REPORT_HTML }) }] }],
    }), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchStub)
  return calls
}
const realFetch = globalThis.fetch

async function waitFor(check, { timeout = 15_000, step = 25 } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeout) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

describe('job lease', () => {
  it('lets one holder run jobs and hands over on release or a dead holder', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const root = join(t.root, 'appdata')
    const a = createJobLease({ root })
    const b = createJobLease({ root })
    expect(await a.acquire()).toBe(true)
    expect(await b.acquire()).toBe(false)
    expect(await a.renew()).toBe(true)
    await a.release()
    expect(await b.acquire()).toBe(true)
    expect(await a.renew()).toBe(false)

    // A holder whose process is gone is replaced even if its lease is fresh.
    const c = createJobLease({ root, isAlive: () => false })
    expect(await c.acquire()).toBe(true)
    expect(await b.renew()).toBe(false)

    // A live holder that stopped renewing is replaced after the ttl.
    let clock = Date.now()
    const d = createJobLease({ root, now: () => clock, ttlMs: 1_000 })
    expect(await d.acquire()).toBe(false)
    clock += 60_000
    expect(await d.acquire()).toBe(true)
  })

  it('leaves no lease behind when a renew is in flight as it is released', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const root = join(t.root, 'appdata')
    const a = createJobLease({ root })
    expect(await a.acquire()).toBe(true)
    const renewing = a.renew()
    await a.release()
    expect(await renewing).toBe(false)
    expect(existsSync(join(root, LEASE_FILE))).toBe(false)
    expect(await a.renew()).toBe(false)
  })
})

describe('local job runner', () => {
  it('starts with the server, sweeps expired keys, and a second server on the vault stays in standby', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    await kv.set('scratch:old', { x: 1 }, { px: 1 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const first = await serve(t)
    expect(first.jobRunner.leased).toBe(true)
    expect(first.jobRunner.stats.swept).toBe(1)
    expect(existsSync(join(appDataPaths(t.vault, t.ctx.env, 'linux').root, LEASE_FILE))).toBe(true)

    const tick = vi.fn(async () => ({ didWork: false }))
    const second = await serve(t, { jobRunnerOptions: { tick } })
    expect(second.jobRunner.leased).toBe(false)
    second.jobRunner.poke()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(tick).not.toHaveBeenCalled()

    // Closing the holder frees the lease for the next launch.
    await first.close()
    const lease = createJobLease({ root: appDataPaths(t.vault, t.ctx.env, 'linux').root })
    expect(await lease.acquire()).toBe(true)
    await lease.release()
  })

  it('resumes jobs a previous session left running, once, on launch', async () => {
    const t = await vault()
    const kv = createVaultKv(t.vault, t.ctx)
    const job = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', skipWorkerQueue: true })
    job.status = 'running'
    job.phase = 'research'
    job.lockUntil = Date.now() + 90_000
    await saveEmJob(kv, job)
    expect(await kv.llen(PENDING_QUEUE_KEY)).toBe(0)

    const tick = vi.fn(async () => ({ didWork: false }))
    const started = await serve(t, { jobRunnerOptions: { tick } })
    expect(started.jobRunner.stats.resumed).toEqual([job.jobId])
    expect(await kv.lrange(PENDING_QUEUE_KEY, 0, -1)).toEqual([JSON.stringify({ userId: 'local', jobId: job.jobId })])
    expect((await getEmJob(kv, 'local', job.jobId)).lockUntil).toBe(0)
  })

  it('returns from the turn at once and finishes the job in the background', async () => {
    const t = await vault()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const calls = stubOpenRouter({ gate })
    let round = 0
    const llm = async () => {
      round += 1
      if (round === 1) {
        return {
          content: '',
          toolCalls: [{
            id: 'r1',
            name: 'enqueue_research_report_job',
            arguments: { topic: 'solar sail propulsion', title: 'Solar Sails', outputStyle: 'executive_summary' },
          }],
        }
      }
      return { content: 'Started the research. I will keep it on this board.', toolCalls: [] }
    }
    const started = await serve(t, { llm })
    const events = await listen(started.port)

    const t0 = Date.now()
    const turn = await readSse(started.port, { userMessage: 'Deep research report on solar sails please', surfaceId: 'home', canvasContext: { shapes: [] } })
    const turnMs = Date.now() - t0
    expect(turn.at(-1)).toMatchObject({ type: 'done', conversationPersisted: true })
    // The search is still held behind the gate, so finishing at all proves the turn did not wait.
    expect(turnMs).toBeLessThan(10_000)

    // The step shows as a one-step task, waiting on the job.
    const taskEvent = turn.find((event) => event.type === 'task')
    expect(taskEvent.task.title).toBe('Research: Solar Sails')
    expect(taskEvent.task.steps).toHaveLength(1)
    expect(taskEvent.task.steps[0]).toMatchObject({ status: 'waiting', jobId: expect.stringMatching(/^mj_/) })
    const jobId = taskEvent.task.steps[0].jobId

    // The turn is over, the search is still held: the job is running in the background.
    await waitFor(() => calls.some((call) => call.body.plugins))
    const running = await getJson(started.port, '/api/muse/jobs?surfaceId=home')
    expect(running.body.running).toEqual([expect.objectContaining({ jobId, phase: 'research', label: 'Reading sources' })])
    expect(running.body.ready).toEqual([])

    release()
    const ready = await waitFor(() => events.find((event) => event.type === 'job_ready'))
    expect(ready).toMatchObject({ jobId, surfaceId: 'home', title: 'Solar Sails', boardTitle: 'Inbox', href: '/home', percent: 100 })
    // What the job's searches found joins the board's vault record.
    const record = await readResearchRecord(t.vault, 'home')
    expect(record[0]).toMatchObject({ url: 'https://sails.example/light', quote: 'A light sail is pushed by photons from the Sun, with no fuel on board.' })
    expect(events.some((event) => event.type === 'job_progress' && event.phase === 'research')).toBe(true)
    const settled = events.find((event) => event.type === 'task' && event.task.steps[0].status === 'done')
    expect(settled.task).toMatchObject({ status: 'done' })

    // The window picks up the result for its board, places it, and acks.
    const pending = await getJson(started.port, '/api/muse/jobs?surfaceId=home')
    expect(pending.body.ready).toHaveLength(1)
    const ops = pending.body.ready[0].ops
    expect(ops.length).toBeGreaterThan(0)
    expect(ops.every((op) => op.actionType === 'create')).toBe(true)
    const words = JSON.stringify(ops.map((op) => op.params?.config?.content || ''))
    expect(words).toContain('Research by A6')
    expect(words).not.toMatch(/\bMuse\b/)
    const boards = await getJson(started.port, '/api/muse/jobs/ready')
    expect(boards.body.boards).toEqual([expect.objectContaining({ surfaceId: 'home', count: 1, title: 'Inbox', href: '/home' })])

    const ack = await postJson(started.port, '/api/muse/jobs/ack', { jobId, appliedOpIds: ops.map((op) => op.opId) })
    expect(ack.body).toEqual({ ok: true, remaining: 0 })
    await waitFor(() => events.find((event) => event.type === 'job_applied' && event.jobId === jobId))
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toEqual([])
  })

  it('puts the job on the step of an active task that is about research', async () => {
    const t = await vault()
    stubOpenRouter({ gate: new Promise(() => {}) })
    const kv = createVaultKv(t.vault, t.ctx)
    await createActiveTask(kv, {
      userId: 'local',
      surfaceId: 'home',
      goal: 'Plan the launch',
      steps: ['Collect notes', 'Research competitor pricing', 'Draft the plan'],
    })
    let round = 0
    const started = await serve(t, {
      llm: async () => {
        round += 1
        // Em loads deep-research first: on the skills profile its tools come with the skill.
        if (round === 1) return { content: '', toolCalls: [{ id: 'l1', name: 'load_skill', arguments: { skill_id: 'deep-research' } }] }
        return round === 2
          ? { content: '', toolCalls: [{ id: 'r1', name: 'enqueue_research_report_job', arguments: { topic: 'competitor pricing', title: 'Competitor Pricing' } }] }
          : { content: 'Research is running.', toolCalls: [] }
      },
    })
    await readSse(started.port, { userMessage: 'research competitor pricing in depth', surfaceId: 'home', canvasContext: { shapes: [] } })
    const task = await getActiveTask(kv, 'local', 'home')
    expect(task.steps.map((step) => step.status)).toEqual(['in_progress', 'waiting', 'pending'])
    expect(task.steps[1].dependencyJobId).toMatch(/^mj_/)
  })

  it('reminds once on the next launch about a result nobody placed, then stays quiet', async () => {
    const t = await vault()
    stubOpenRouter()
    const kv = createVaultKv(t.vault, t.ctx)
    const first = await serve(t)
    const events = await listen(first.port)
    await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', title: 'Solar Sails', outputStyle: 'executive_summary' })
    first.jobRunner.poke()
    await waitFor(() => events.find((event) => event.type === 'job_ready'))
    // Nothing is reminded in the session the result arrived in.
    expect((await getJson(first.port, '/api/muse/jobs/ready?launch=1')).body.reminder).toBeNull()
    await first.close()

    const second = await serve(t)
    const launch = await getJson(second.port, '/api/muse/jobs/ready?launch=1')
    expect(launch.body.reminder).toMatchObject({ count: 1, text: '1 result waiting on Inbox', href: '/home' })
    expect(launch.body.boards).toHaveLength(1)
    expect((await getJson(second.port, '/api/muse/jobs/ready?launch=1')).body.reminder).toBeNull()
    await second.close()

    const third = await serve(t)
    const quiet = await getJson(third.port, '/api/muse/jobs/ready?launch=1')
    expect(quiet.body.reminder).toBeNull()
    // The badge stays until the result is placed.
    expect(quiet.body.boards).toHaveLength(1)
  })

  it('fails the step, not the board, when research finds nothing', async () => {
    const t = await vault()
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (String(url).startsWith('https://openrouter.ai/')
      ? new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500 })
      : realFetch(url, init))))
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await serve(t)
    const events = await listen(started.port)
    const job = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'solar sails', outputStyle: 'executive_summary' })
    const { linkJobToTask } = await import('../src/runtime/muse-task.js')
    await linkJobToTask(kv, { userId: 'local', surfaceId: 'home', job })
    started.jobRunner.poke()
    const failed = await waitFor(() => events.find((event) => event.type === 'job_failed'))
    expect(failed.jobId).toBe(job.jobId)
    const task = await getActiveTask(kv, 'local', 'home')
    expect(task.steps[0]).toMatchObject({ status: 'blocked' })
    expect(task.steps[0].note).toMatch(/^Research failed/)
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
  })
})

describe('discarding a waiting result', () => {
  it('drops a finished result nobody placed, so the window never puts it on the board', async () => {
    const t = await vault()
    const started = await serve(t)
    const events = await listen(started.port)
    const op = { actionType: 'create', params: { type: 'note', config: { content: 'An arXiv paper' } } }
    const placed = await postJson(started.port, '/api/muse/jobs/place', { surfaceId: 'home', title: 'arXiv', operations: [op] })
    const { jobId } = placed.body
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toHaveLength(1)

    const discarded = await postJson(started.port, '/api/muse/jobs/discard', { jobId })
    expect(discarded).toEqual({ status: 200, body: { ok: true, discarded: 1 } })
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toEqual([])
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
    await waitFor(() => events.find((event) => event.type === 'job_discarded' && event.jobId === jobId))
    // Discarded is not placed: no "on the board" event, and a second discard has nothing left.
    expect(events.some((event) => event.type === 'job_applied' && event.jobId === jobId)).toBe(false)
    expect((await postJson(started.port, '/api/muse/jobs/discard', { jobId })).body).toEqual({ ok: true, discarded: 0 })
    expect((await postJson(started.port, '/api/muse/jobs/discard', { jobId: 'mj_missing' })).status).toBe(404)
    expect((await postJson(started.port, '/api/muse/jobs/discard', {})).status).toBe(400)
  })
})

describe('board mark after a background result', () => {
  it('merges only the placed shapes, so the user\'s own edits still show next turn', async () => {
    const t = await vault()
    await writeBoardMark(t.vault, 'home', {
      shapes: { a: { type: 'note', x: 0, y: 0, label: 'mine', words: 1, contentHash: 'h1' } },
      selectedIds: ['a'],
    }, t.ctx)
    const started = await serve(t, { jobRunner: false })
    const res = await postJson(started.port, '/api/muse/board-mark', {
      surfaceId: 'home',
      merge: true,
      index: { shapes: { doc1: { type: 'document', x: 100, y: 0, label: 'Solar Sails', words: 400, contentHash: 'h2' } } },
    })
    expect(res.body.ok).toBe(true)
    const mark = await readBoardMark(t.vault, 'home', t.ctx)
    expect(Object.keys(mark.shapes).sort()).toEqual(['a', 'doc1'])
    expect(mark.shapes.a.label).toBe('mine')
    expect(mark.selectedIds).toEqual(['a'])
  })
})

describe('runner helpers', () => {
  it('reads progress, queued-next status, board links and the reminder line', () => {
    expect(jobProgress({ status: 'running', phase: 'research', researchQueries: ['a', 'b'], researchIdx: 1 })).toMatchObject({ percent: 45, label: 'Reading sources' })
    expect(jobProgress({ status: 'running', phase: 'synthesize' })).toMatchObject({ percent: 85, label: 'Writing the report' })
    expect(jobProgress({ status: 'queued', phase: 'queued' })).toMatchObject({ percent: 5, label: 'Starting' })
    expect(jobProgress({ status: 'queued', phase: 'queued' }, { queuePosition: 1 })).toMatchObject({ percent: 0, label: 'Up next', queued: true, queuePosition: 1 })
    expect(jobProgress({ status: 'queued', phase: 'queued' }, { queuePosition: 2 })).toMatchObject({ percent: 0, label: 'Up next (#2)', queued: true, queuePosition: 2 })
    expect(surfaceHref('daily-2026-09-26')).toBe('/canvas/2026-09-26')
    expect(surfaceHref('project-q4')).toBe('/project/q4')
    expect(researchTaskTitle({ title: 'Origin of the Oxford Comma' })).toBe('Research: Origin of Oxford Comma')
    expect(researchTaskTitle({ title: 'Solar Sails' })).toBe('Research: Solar Sails')
    const titles = new Map([['home', 'Home'], ['project-q4', 'Q4 plan']])
    expect(describeReminder([
      { jobId: 'a', surfaceId: 'home' },
      { jobId: 'b', surfaceId: 'project-q4' },
    ], titles).text).toBe('2 results waiting on Inbox and Q4 plan')
    expect(describeReminder([{ jobId: 'a', surfaceId: 'home' }], new Map()).text).toBe('1 result waiting on Inbox')
    expect(describeReminder([{ jobId: 'a', surfaceId: 'home' }], new Map([['home', 'Studio']])).text).toBe('1 result waiting on Studio')
  })
})

describe('local model defaults', () => {
  it('writes reports with the local default model unless env names one', async () => {
    const { applyLocalModelDefaults, LOCAL_REPORT_WRITER_MODEL } = await import('../src/runtime/local-model-defaults.js')
    const { DEFAULT_OPENROUTER_MODEL } = await import('../src/runtime/openaiCompatible.js')
    expect(LOCAL_REPORT_WRITER_MODEL).toBe(DEFAULT_OPENROUTER_MODEL)
    expect(applyLocalModelDefaults({}).MUSE_V2_RESEARCH_WRITE_MODEL).toBe(DEFAULT_OPENROUTER_MODEL)
    expect(applyLocalModelDefaults({ MUSE_V2_RESEARCH_WRITE_MODEL: 'x/y' }).MUSE_V2_RESEARCH_WRITE_MODEL).toBe('x/y')
  })
})
