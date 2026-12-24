import { describe, it, expect, vi, afterEach } from 'vitest'
import { createEmJob, getEmJob, saveEmJob } from './museJobStore.js'
import { boardActiveKey, parseQueueRef, processNextEmJobTick } from './museJobWorker.js'
import { createVaultKv } from '../../../src/runtime/vault-kv.js'
import { rmTempRoot, tempCtx } from '../../../test/helpers.js'

const clean = []
const realFetch = globalThis.fetch

afterEach(async () => {
  while (clean.length) await clean.pop()()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function localKv() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  return createVaultKv(t.vault, t.ctx)
}

function stubResearchOpenRouter() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    const raw = JSON.stringify(body)
    const topic = ['alpha', 'beta', 'gamma', 'delta'].find((name) => raw.toLowerCase().includes(name)) || 'unknown'
    if (body.plugins) {
      calls.push({ kind: 'search', topic })
      return new Response(JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: `${topic} findings `.repeat(60), annotations: [] }] }],
      }), { status: 200 })
    }
    calls.push({ kind: 'writer', topic })
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ html: `<h1>${topic}</h1><p>Body.</p>` }) }] }],
    }), { status: 200 })
  }))
  return calls
}

describe('parseQueueRef', () => {
  it('returns object as-is (Upstash list lpop)', () => {
    expect(parseQueueRef({ userId: 'u', jobId: 'j' })).toEqual({ userId: 'u', jobId: 'j' })
  })

  it('parses JSON string', () => {
    expect(parseQueueRef('{"userId":"u","jobId":"j"}')).toEqual({ userId: 'u', jobId: 'j' })
  })

  it('returns null for null, empty, invalid JSON', () => {
    expect(parseQueueRef(null)).toBeNull()
    expect(parseQueueRef('')).toBeNull()
    expect(parseQueueRef('not-json')).toBeNull()
  })
})

describe('per-board queueing in processNextEmJobTick (A6-645)', () => {
  it('finishes the first job on a board before starting the second, while another board progresses', async () => {
    vi.stubEnv('A6_OPENROUTER_API_KEY', 'sk-test-not-real')
    const calls = stubResearchOpenRouter()
    const kv = await localKv()

    const first = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'alpha', outputStyle: 'executive_summary' })
    const second = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'beta', outputStyle: 'executive_summary' })
    const otherBoard = await createEmJob(kv, { userId: 'local', surfaceId: 'project-q4', topic: 'gamma', outputStyle: 'executive_summary' })
    const third = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'delta', outputStyle: 'executive_summary' })

    const order = []
    for (let i = 0; i < 40; i += 1) {
      const r = await processNextEmJobTick(kv)
      if (!r.didWork) break
      order.push({ jobId: r.jobId, phase: r.phase })
    }

    // Other board progressed alongside first job on home.
    const firstDone = order.findIndex((t) => t.jobId === first.jobId && t.phase === 'done')
    const otherStart = order.findIndex((t) => t.jobId === otherBoard.jobId)
    expect(otherStart).toBeGreaterThanOrEqual(0)
    expect(otherStart).toBeLessThan(firstDone)

    // Strict FIFO on home: alpha finishes before beta starts, beta finishes before delta starts.
    const alphaWrite = calls.findIndex((c) => c.kind === 'writer' && c.topic === 'alpha')
    const betaStart = calls.findIndex((c) => c.topic === 'beta')
    const betaWrite = calls.findIndex((c) => c.kind === 'writer' && c.topic === 'beta')
    const deltaStart = calls.findIndex((c) => c.topic === 'delta')
    expect(alphaWrite).toBeGreaterThanOrEqual(0)
    expect(betaStart).toBeGreaterThan(alphaWrite)
    expect(betaWrite).toBeGreaterThan(betaStart)
    expect(deltaStart).toBeGreaterThan(betaWrite)

    expect(await kv.get(boardActiveKey('local', 'home'))).toBeNull()
    expect(await kv.get(boardActiveKey('local', 'project-q4'))).toBeNull()
    expect((await getEmJob(kv, 'local', third.jobId)).status).toBe('done')
  })

  it('unblocks the next queued job on the board when the active job is discarded', async () => {
    vi.stubEnv('A6_OPENROUTER_API_KEY', 'sk-test-not-real')
    stubResearchOpenRouter()
    const kv = await localKv()

    const first = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'alpha', outputStyle: 'executive_summary' })
    const second = await createEmJob(kv, { userId: 'local', surfaceId: 'home', topic: 'beta', outputStyle: 'executive_summary' })

    // Tick 1 starts first; second stays queued.
    const tick1 = await processNextEmJobTick(kv)
    expect(tick1).toMatchObject({ didWork: true, jobId: first.jobId, phase: 'research' })
    expect((await getEmJob(kv, 'local', second.jobId)).status).toBe('queued')

    // Mark first discarded (as cancelRunningJob does).
    const active = await getEmJob(kv, 'local', first.jobId)
    active.status = 'failed'
    active.phase = 'done'
    active.delivery = { discardedAt: new Date().toISOString() }
    await saveEmJob(kv, active)

    // Next tick starts second immediately.
    const tick2 = await processNextEmJobTick(kv)
    expect(tick2).toMatchObject({ didWork: true, jobId: second.jobId, phase: 'research' })
  })
})
