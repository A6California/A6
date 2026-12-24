import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { NOD_FIXED_LINE as NOD } from '../server/agent-v2/nod.js'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const LONG_ASK = 'Compare the findings across these research papers.'
const CONTEXTUAL_NOD = "I'll compare the papers' findings, focusing on where they agree and where the evidence differs."
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function streamSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const text = await res.text()
  return text.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)))
}

describe('the nod (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function run({ env = {}, answerAfterMs, userMessage = 'Is imagination asymmetry the limiting factor for a podcast?', chatHistory = [], nodReply = CONTEXTUAL_NOD }) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const seenByEm = []
    const nodFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: nodReply } }] }),
    }))
    const started = await startServer(t.vault, {
      ...t.ctx, env: { ...t.env, A6_NOD_AFTER_MS: '60', A6_NOD_QUIET_MS: '0', ...env }, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      nodFetch,
      llm: async ({ messages }) => {
        seenByEm.push(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'))
        await sleep(answerAfterMs)
        return { content: 'Real answer.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const events = await streamSse(started.port, { userMessage, chatHistory, surfaceId: 'home', canvasContext: { shapes: [] } })
    const journal = (await readTurnJournal(t.vault, t.ctx)).filter((row) => !row.kind)
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    return { events, journal, saved, seenByEm, nodFetch }
  }

  it('known long work: one contextual nod, one helper call, consistent live and saved text', async () => {
    const chatHistory = [{ role: 'user', content: 'Focus on evidence relevant to my project.' }]
    const { events, journal, saved, seenByEm, nodFetch } = await run({ answerAfterMs: 400, userMessage: LONG_ASK, chatHistory })
    const content = events.filter((e) => e.type === 'content' || e.type === 'content_set')
    expect(content[0]).toEqual({ type: 'content', content: CONTEXTUAL_NOD })
    expect(saved.messages.at(-1)).toEqual({ role: 'assistant', content: `${CONTEXTUAL_NOD}\n\nReal answer.`, at: expect.any(Number), turnId: expect.any(String) })
    const nod = journal.at(-1).nod
    expect(nod).toMatchObject({ status: 'shown', source: 'model' })
    expect(nod.shownMs).toBeGreaterThanOrEqual(55)
    expect(JSON.stringify(journal.at(-1))).not.toContain(CONTEXTUAL_NOD)
    expect(nodFetch).toHaveBeenCalledOnce()
    const request = JSON.parse(nodFetch.mock.calls[0][1].body)
    expect(JSON.parse(request.messages[1].content)).toMatchObject({ request: LONG_ASK, recent: chatHistory })
    // Em's first (and only) round started before the nod existed; it never saw it.
    expect(seenByEm[0]).not.toContain(CONTEXTUAL_NOD)
  }, 20_000)

  it('Em right after the nod: the nod is taken back, history and journal keep only her words', async () => {
    const { events, journal, saved } = await run({ answerAfterMs: 200, userMessage: LONG_ASK, env: { A6_NOD_QUIET_MS: '1000' } })
    const content = events.filter((e) => e.type === 'content' || e.type === 'content_set')
    expect(content).toEqual([
      { type: 'content', content: CONTEXTUAL_NOD },
      { type: 'content_set', content: 'Real answer.' },
    ])
    expect(saved.messages.at(-1)).toEqual({ role: 'assistant', content: 'Real answer.', at: expect.any(Number), turnId: expect.any(String) })
    expect(journal.at(-1).nod).toMatchObject({ status: 'retracted', source: 'model' })
  })

  it('ordinary slow conversation: the answer alone, with no routine nod', async () => {
    const { events, journal, saved, nodFetch } = await run({ answerAfterMs: 300 })
    expect(nodFetch).not.toHaveBeenCalled()
    expect(JSON.stringify(events)).not.toContain(NOD)
    expect(saved.messages.at(-1)).toEqual({ role: 'assistant', content: 'Real answer.', at: expect.any(Number), turnId: expect.any(String) })
    expect(journal.at(-1).nod.status).toBe('discarded')
    expect(journal.at(-1).nod.firstRealTextMs).toBeGreaterThanOrEqual(0)
  })

  it('A6_NOD=0: nothing shown, journal says off', async () => {
    const { events, journal, nodFetch } = await run({ answerAfterMs: 300, env: { A6_NOD: '0' }, userMessage: LONG_ASK })
    expect(nodFetch).not.toHaveBeenCalled()
    expect(JSON.stringify(events)).not.toContain(NOD)
    expect(journal.at(-1).nod).toEqual({ status: 'off', source: null, readyMs: null, shownMs: null, firstRealTextMs: null })
  })

  it('retains the fixed fallback when the helper output is invalid', async () => {
    const { events, saved, journal, nodFetch } = await run({ answerAfterMs: 300, userMessage: LONG_ASK, nodReply: 'A cut-off fragment' })
    expect(nodFetch).toHaveBeenCalledOnce()
    expect(events.find(e => e.type === 'content').content).toBe(NOD)
    expect(saved.messages.at(-1).content).toBe(`${NOD}\n\nReal answer.`)
    expect(journal.at(-1).nod.source).toBe('fixed')
  })
  it('the local model wrapper holds tool-opening prose and persists only the answer', async () => {
    const calls = []
    const provider = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      calls.push(JSON.parse(Buffer.concat(chunks).toString()))
      const message = calls.length === 1 ? {
        content: "Let me look at your notes first so the questions are real ones.",
        tool_calls: [{ id: 'search-1', type: 'function', function: { name: 'search_workspace', arguments: JSON.stringify({ queries: ['demo'] }) } }],
      } : { content: 'There are no matching demo notes in this vault.' }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message }] }))
    })
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve))
    clean.push(() => new Promise((resolve) => provider.close(resolve)))
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { baseUrl: `http://127.0.0.1:${provider.address().port}` }, t.ctx)
    const started = await startServer(t.vault, {
      ...t.ctx, env: { ...t.env, A6_JEV_PREFLIGHT: '0' }, skipVite: true, port: 0,
    })
    clean.push(() => started.close())
    const events = await streamSse(started.port, { userMessage: 'Find my demo notes in this vault.', surfaceId: 'home', canvasContext: { shapes: [] } })
    const content = events.filter((e) => e.type === 'content').map((e) => e.content).join('')
    expect(content).toBe('There are no matching demo notes in this vault.')
    expect(calls).toHaveLength(2)
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    expect(saved.messages.at(-1).content).toBe(content)
  })

})
