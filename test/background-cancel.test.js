import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { isBareCancelMessage } from '../src/runtime/background-cancel.js'
import { linkJobToTask } from '../src/runtime/muse-task.js'
import { editionsEnabled, normalizeEdition, readEdition, saveEdition } from '../src/vault/editions.js'
import { createEmJob, getEmJob } from '../server/agent-v2/jobs/museJobStore.js'
import { createSurfaceStore } from '../server/agent-v2/memory/surfaceStore.js'
import { getActiveTask } from '../server/agent-v2/tasks/activeTaskStore.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
const realFetch = globalThis.fetch

afterEach(async () => {
  while (clean.length) await clean.pop()()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function vault(envExtra = {}) {
  const t = await tempCtx()
  t.ctx.env = { ...t.ctx.env, ...envExtra }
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

async function waitFor(check, { timeout = 10_000, step = 25 } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeout) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

const SEARCH_TEXT = 'Solar sails use radiation pressure from sunlight to push a thin reflective membrane. '.repeat(20)
const REPORT_HTML = `<h1>Solar Sails</h1><p>${'Light pressure is small but constant, so sails accelerate for months. '.repeat(8)}</p>`

function stubOpenRouter({ gate = null } = {}) {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    calls.push({ url: target, body })
    if (body.plugins) {
      if (gate) await gate
      return new Response(JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: SEARCH_TEXT, annotations: [] }] }],
      }), { status: 200 })
    }
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ html: REPORT_HTML }) }] }],
    }), { status: 200 })
  }))
  return calls
}

describe('bare cancel intent matching (A6-640)', () => {
  it('matches bare cancel and explicit pending-run cancel phrases, not unrelated requests', () => {
    for (const phrase of ['cancel', 'Cancel', 'cancel.', 'CANCEL!', '  cancel  ', 'cancel pending', 'discard pending', 'cancel the waiting result', 'cancel the scheduled run']) {
      expect(isBareCancelMessage(phrase), phrase).toBe(true)
    }
    for (const phrase of ['', '   ', 'cancel my 3pm meeting', 'can you cancel the print shop check-in?', "don't cancel", 'cancel that meeting tomorrow']) {
      expect(isBareCancelMessage(phrase), phrase).toBe(false)
    }
  })
})

describe('chat cancel stops waiting and running background work (A6-640)', () => {
  it('discards a waiting background result when typing bare "cancel" with Editions OFF', async () => {
    const t = await vault({ A6_EDITIONS: '0' })
    expect(editionsEnabled(t.ctx.env, t.vault)).toBe(false)

    const llm = vi.fn(async () => ({ content: 'Model should not run', toolCalls: [] }))
    const started = await serve(t, { llm })
    const events = await listen(started.port)

    const placed = await postJson(started.port, '/api/muse/jobs/place', {
      surfaceId: 'daily-2026-11-27',
      title: 'Relevant arXiv papers',
      operations: [{ actionType: 'create', params: { type: 'document', config: { title: 'arXiv', content: '<p>Paper</p>' } } }],
    })
    const { jobId } = placed.body
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toHaveLength(1)

    const turn = await readSse(started.port, {
      userMessage: 'cancel',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    expect(llm).not.toHaveBeenCalled()
    const reply = turn.filter((e) => e.type === 'content').map((e) => e.content).join('')
    expect(reply).toBe('Cancelled “Relevant arXiv papers” — nothing will be added to the board.')
    expect(turn.at(-1)).toMatchObject({ type: 'done', toolsUsed: [], conversationPersisted: true })

    await waitFor(() => events.find((e) => e.type === 'job_discarded' && e.jobId === jobId))
    expect(events.some((e) => e.type === 'job_applied' && e.jobId === jobId)).toBe(false)
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=daily-2026-11-27')).body.ready).toEqual([])

    const store = createSurfaceStore(createVaultKv(t.vault, t.ctx))
    const history = await store.getConversation('local', 'home')
    expect(history.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: 'user', content: 'cancel' },
      { role: 'assistant', content: 'Cancelled “Relevant arXiv papers” — nothing will be added to the board.' },
    ])
  })

  it('discards a waiting scheduled Edition run when typing bare "cancel" with Editions ON', async () => {
    const t = await vault({ A6_EDITIONS: '1' })
    expect(editionsEnabled(t.ctx.env, t.vault)).toBe(true)

    const now = new Date('2026-11-25T15:00:00Z') // 7:00 AM America/Los_Angeles (Wednesday)
    await saveEdition(t.vault, normalizeEdition({
      id: 'morning-arxiv',
      name: 'Morning arXiv',
      intent: 'Date and sticky.',
      enabled: true,
      schedule: { type: 'weekdays', time: '06:00', timezone: 'America/Los_Angeles', daysOfWeek: [1, 2, 3, 4, 5], cron: '0 6 * * 1,2,3,4,5', human: 'Weekdays at 06:00' },
      destination: { kind: 'daily' },
      specimen: {
        bounds: { w: 300, h: 250 },
        shapes: [
          { slotId: 's1', role: 'date', type: 'text', dx: 0, dy: 0, w: 300, h: 32, props: { content: 'Nov 24' }, example: { text: 'Nov 24' } },
        ],
      },
    }))

    const llm = vi.fn(async () => ({ content: 'Model should not run', toolCalls: [] }))
    const started = await serve(t, {
      llm,
      clock: () => now,
      timeZone: 'America/Los_Angeles',
      jobRunnerOptions: { clock: () => now, idleMs: 50 },
    })
    const events = await listen(started.port)

    await waitFor(async () => (await getJson(started.port, '/api/muse/jobs?surfaceId=daily-2026-11-25')).body.ready.length === 1)

    const turn = await readSse(started.port, {
      userMessage: 'cancel',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    expect(llm).not.toHaveBeenCalled()
    const reply = turn.filter((e) => e.type === 'content').map((e) => e.content).join('')
    expect(reply).toBe('Cancelled “Morning arXiv” — nothing will be added to the board.')
    await waitFor(() => events.find((e) => e.type === 'job_discarded'))
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=daily-2026-11-25')).body.ready).toEqual([])
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
    expect((await readEdition(t.vault, 'morning-arxiv')).metrics.discarded).toBe(1)
  })

  it('stops an in-flight running background job on bare "cancel" and never lets it land or notify later', async () => {
    const t = await vault({ A6_EDITIONS: '0' })
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const calls = stubOpenRouter({ gate })

    const llm = vi.fn(async () => ({ content: 'Model should not run', toolCalls: [] }))
    const started = await serve(t, { llm })
    const events = await listen(started.port)
    const kv = createVaultKv(t.vault, t.ctx)

    const job = await createEmJob(kv, {
      userId: 'local',
      surfaceId: 'home',
      topic: 'solar sails',
      title: 'Solar Sails',
      outputStyle: 'executive_summary',
    })
    await linkJobToTask(kv, { userId: 'local', surfaceId: 'home', job })
    started.jobRunner.poke()

    // Wait until the worker is mid-tick inside the gated search request.
    await waitFor(() => calls.some((call) => call.body.plugins))
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.running).toHaveLength(1)

    const turn = await readSse(started.port, {
      userMessage: 'cancel',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    expect(llm).not.toHaveBeenCalled()
    expect(turn.filter((e) => e.type === 'content').map((e) => e.content).join(''))
      .toBe('Cancelled “Solar Sails” — nothing will be added to the board.')
    await waitFor(() => events.find((e) => e.type === 'job_discarded' && e.jobId === job.jobId))
    expect(await getActiveTask(kv, 'local', 'home')).toBeNull()

    // Release the in-flight search: the worker tick must respect cancellation and never mark the job ready.
    release()
    await new Promise((resolve) => setTimeout(resolve, 150))

    expect(events.some((e) => e.type === 'job_ready' && e.jobId === job.jobId)).toBe(false)
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body).toEqual({ surfaceId: 'home', running: [], ready: [] })
    expect((await getJson(started.port, '/api/muse/jobs/ready')).body.boards).toEqual([])
    const stored = await getEmJob(kv, 'local', job.jobId)
    expect(stored.status).toBe('failed')
    expect(stored.delivery?.discardedAt).toBeTruthy()
    expect(stored.canvasQueue).toEqual([])
  })

  it('passes bare "cancel" through to Em normally when no background job is pending', async () => {
    const t = await vault({ A6_EDITIONS: '0' })
    const llm = vi.fn(async () => ({ content: 'Okay, nothing pending to cancel.', toolCalls: [] }))
    const started = await serve(t, { llm })

    const turn = await readSse(started.port, {
      userMessage: 'cancel',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    expect(llm).toHaveBeenCalledTimes(1)
    expect(turn.filter((e) => e.type === 'content').map((e) => e.content).join('')).toBe('Okay, nothing pending to cancel.')
  })

  it('discards waiting jobs when bare "cancel" arrives mid-turn on /api/muse/turn-message', async () => {
    const t = await vault({ A6_EDITIONS: '0' })
    let releaseTurn
    const turnGate = new Promise((resolve) => { releaseTurn = resolve })
    let turnStarted
    const startedSignal = new Promise((resolve) => { turnStarted = resolve })

    const started = await serve(t, {
      llm: async () => {
        turnStarted()
        await turnGate
        return { content: 'Done with current turn.', toolCalls: [] }
      },
    })
    const events = await listen(started.port)

    // Start an in-flight Em turn on home.
    const turnPromise = readSse(started.port, {
      userMessage: 'Look at this board',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })
    await startedSignal

    // A scheduled result arrives while Em is busy.
    const placed = await postJson(started.port, '/api/muse/jobs/place', {
      surfaceId: 'home',
      title: 'arXiv Digest',
      operations: [{ actionType: 'create', params: { type: 'note', config: { content: 'Paper' } } }],
    })
    const { jobId } = placed.body
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toHaveLength(1)

    // User types "cancel" mid-turn.
    const mid = await postJson(started.port, '/api/muse/turn-message', {
      surfaceId: 'home',
      id: 'mid-1',
      text: 'cancel',
    })
    expect(mid.body).toEqual({ accepted: true })
    await waitFor(() => events.find((e) => e.type === 'job_discarded' && e.jobId === jobId))
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toEqual([])

    releaseTurn()
    await turnPromise
    expect((await getJson(started.port, '/api/muse/jobs?surfaceId=home')).body.ready).toEqual([])
  })

  it('cancels linked background jobs when manage_task cancels the active task', async () => {
    const t = await vault({ A6_EDITIONS: '0' })
    stubOpenRouter({ gate: new Promise(() => {}) })

    let round = 0
    const started = await serve(t, {
      llm: async () => {
        round += 1
        if (round === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'c1', name: 'manage_task', arguments: { action: 'cancel', note: 'User asked to stop' } }],
          }
        }
        return { content: 'Cancelled the task.', toolCalls: [] }
      },
    })
    const events = await listen(started.port)
    const kv = createVaultKv(t.vault, t.ctx)

    const job = await createEmJob(kv, {
      userId: 'local',
      surfaceId: 'home',
      topic: 'solar sails',
      title: 'Solar Sails',
      outputStyle: 'executive_summary',
      skipWorkerQueue: true,
    })
    await linkJobToTask(kv, { userId: 'local', surfaceId: 'home', job })

    await readSse(started.port, {
      userMessage: 'please stop that solar sails research task',
      surfaceId: 'home',
      canvasContext: { shapes: [] },
    })

    await waitFor(() => events.find((e) => e.type === 'job_discarded' && e.jobId === job.jobId))
    const stored = await getEmJob(kv, 'local', job.jobId)
    expect(stored.status).toBe('failed')
    expect(stored.delivery?.discardedAt).toBeTruthy()
  })
})
