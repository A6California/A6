import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { getEmJob, saveEmJob } from '../server/agent-v2/jobs/museJobStore.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const BOARD = 'project-landing'
const JOB = {
  jobId: 'mj_landing_1',
  userId: 'local',
  surfaceId: BOARD,
  jobType: 'research',
  status: 'done',
  phase: 'done',
  title: 'Youth and Tech Laws',
  topic: 'youth online safety laws',
  createdAt: '2026-12-19T15:51:15.000Z',
  delivery: { finishedAt: '2026-12-19T15:53:00.000Z', appliedAt: '2026-12-19T15:53:01.000Z' },
  canvasQueue: [{ opId: 'o1', appliedAt: 'x', actionType: 'create', params: { type: 'document', config: { content: '<p>Six US state laws.</p>' } } }],
}

async function streamSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const text = await res.text()
  return text.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)))
}

describe('landing turn (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function run({ flag = '1', reply = 'It fell short: US only.', landing = { jobId: JOB.jobId, mode: 'own' }, userMessage = '(work landed)' } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const env = { ...t.env, ...(flag ? { A6_EM_LANDING_TURN: flag } : {}) }
    const kv = createVaultKv(t.vault, { ...t.ctx, env })
    await saveEmJob(kv, structuredClone(JOB))
    const seen = []
    const started = await startServer(t.vault, {
      ...t.ctx, env, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        seen.push({ text: messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'), tools: (tools || []).map((tool) => tool.function?.name) })
        return { content: reply, toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const chatHistory = [{ role: 'user', content: 'Find youth laws in the US, EU and Australia.' }, { role: 'assistant', content: 'Started the report.' }]
    const events = await streamSse(started.port, { userMessage, chatHistory, surfaceId: BOARD, canvasContext: { shapes: [] }, landing })
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=${BOARD}`).then((r) => r.json())
    const job = await getEmJob(kv, 'local', JOB.jobId)
    return { events, saved, seen, job }
  }

  it('off by default: no model call, nothing saved', async () => {
    const { events, seen, saved } = await run({ flag: '' })
    expect(seen).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ type: 'done', landing: true, landingQuiet: true })
    expect(saved.messages || []).toHaveLength(0)
  })

  it('on: Em reads the note, gets no board-changing tools, and only her reply is saved', async () => {
    const { events, seen, saved, job } = await run()
    expect(seen).toHaveLength(1)
    expect(seen[0].text).toContain('No message from the person')
    expect(seen[0].text).toContain('Six US state laws.')
    expect(seen[0].tools).not.toContain('change_board')
    expect(events.filter((e) => e.type === 'content').map((e) => e.content).join('')).toBe('It fell short: US only.')
    expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'It fell short: US only.', landing: true })
    expect(saved.messages.some((row) => String(row.content).includes('No message from the person'))).toBe(false)
    expect(job.delivery.landingAt).toBeTruthy()
  })

  it('quiet: nothing shown, nothing saved, still given once', async () => {
    const { events, saved, job } = await run({ reply: '(quiet)' })
    expect(events.some((e) => e.type === 'content')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'done', landing: true, landingQuiet: true })
    expect(saved.messages || []).toHaveLength(0)
    expect(job.delivery.landingAt).toBeTruthy()
  })

  it('fold: the person\u2019s message runs as usual with the note after it', async () => {
    const { seen, saved } = await run({ landing: { jobId: JOB.jobId, mode: 'fold' }, userMessage: 'add school mode as a category', reply: 'Added. Also, the report is US only.' })
    expect(seen[0].text).toContain('add school mode as a category')
    expect(seen[0].text).toContain('Answer their message first')
    expect(saved.messages.at(-2)).toMatchObject({ role: 'user', content: 'add school mode as a category' })
  })
})
