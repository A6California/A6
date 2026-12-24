import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { appDataPaths } from '../src/lib/paths.js'
import { feedbackContext } from '../src/runtime/muse-reactions.js'
import { setBetaTester } from '../src/runtime/beta-tester.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { INGEST_PATH } from '../src/sync/bug-reports.js'
import { toSharedFeedback, toSharedTurn } from '../src/sync/diagnostics.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function drain(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  await res.text()
}

const jsonl = async (file) => (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))

describe('a 👎 carries the context card of the turn it rates', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function server(env = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const started = await startServer(t.vault, {
      ...t.ctx, env: { ...t.env, ...env }, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => ({ content: 'I will draw that Mermaid diagram on the board.', toolCalls: [] }),
    })
    clean.push(() => started.close())
    const base = `http://127.0.0.1:${started.port}`
    const paths = appDataPaths(t.vault, t.ctx.env, t.ctx.platform)
    const react = (body) => fetch(`${base}/api/muse/reaction`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ surfaceId: 'home', ...body }),
    }).then((r) => r.json())
    const saved = () => fetch(`${base}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    return { port: started.port, paths, react, saved }
  }

  it('links the reply, the journal row and the 👎 by one turn id', async () => {
    const s = await server({ A6_EM_PROFILE: 'skills' })
    await drain(s.port, { userMessage: 'render this mermaid on the board', surfaceId: 'home', canvasContext: { shapes: [] } })

    const reply = (await s.saved()).messages.at(-1)
    expect(reply.role).toBe('assistant')
    expect(reply.turnId).toMatch(/^[0-9a-f-]{36}$/)

    const turn = (await jsonl(s.paths.turns)).at(-1)
    expect(turn.turnId).toBe(reply.turnId)
    expect(turn.profile).toBe('skills')
    expect(turn.toolsOffered).toContain('change_board')
    expect(turn.toolsOffered).not.toContain('create_shape')

    await s.react({ role: 'assistant', content: reply.content, at: reply.at, reaction: 'down', on: true })
    await s.react({ role: 'assistant', content: reply.content, at: reply.at, reaction: 'down', on: true, note: 'missing mermaid tool (after also promising it)' })

    const rows = await jsonl(s.paths.feedback)
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.turnId).toBe(reply.turnId)
      expect(row.context).toMatchObject({ turnId: reply.turnId, profile: 'skills', ok: true, toolsCalled: [] })
      expect(row.context.toolsOffered).not.toContain('create_shape')
      expect(row.context.appVersion).toEqual(expect.any(String))
    }
    expect(rows[1].note).toBe('missing mermaid tool (after also promising it)')
  })

  it('a 👍 carries no card, and a reply from before turn ids still logs without one', async () => {
    const s = await server()
    await drain(s.port, { userMessage: 'hello', surfaceId: 'home', canvasContext: { shapes: [] } })
    const reply = (await s.saved()).messages.at(-1)
    await s.react({ role: 'assistant', content: reply.content, at: reply.at, reaction: 'up', on: true })
    const [up] = await jsonl(s.paths.feedback)
    expect(up.verdict).toBe('up')
    expect(up.context).toBeUndefined()
    expect(feedbackContext(null, { version: '1.0.0' })).toEqual({ appVersion: '1.0.0' })
    expect(feedbackContext(null)).toBeNull()
  })
})

describe('what sharing sends of the card', () => {
  it('keeps the allowlisted fields, scrubs the error, and drops anything else', () => {
    const shared = toSharedFeedback({
      timestamp: '2026-11-13T14:44:04.736Z', kind: 'rating', verdict: 'down', note: 'missing mermaid tool',
      turnId: '11111111-2222-3333-4444-555555555555', outputPreview: 'Em reply text',
      context: {
        turnId: '11111111-2222-3333-4444-555555555555', profile: 'skills', toolsCalled: ['web_search'],
        toolsOffered: ['change_board'], ok: false, error: 'failed at /Users/someone/secret/file.txt', board: 'private words',
      },
    })
    expect(shared.turnId).toBe('11111111-2222-3333-4444-555555555555')
    expect(shared.context).toMatchObject({ profile: 'skills', toolsCalled: ['web_search'], toolsOffered: ['change_board'] })
    expect(shared.context.board).toBeUndefined()
    const odd = toSharedFeedback({ kind: 'rating', verdict: 'down', context: { toolsCalled: ['ok_tool', 'not a tool name with words'], intent: { text: 'x' }, rounds: 'many' } })
    expect(odd.context).toEqual({ toolsCalled: ['ok_tool'] })
    expect(shared.context.error).not.toContain('/Users/someone')
    expect(JSON.stringify(shared)).not.toContain('Em reply text')
  })

  it('turn rows share their turn id, trace id and offered tools', () => {
    const shared = toSharedTurn({ v: 1, at: 'x', ok: true, turnId: 'a', traceId: 'b', toolsOffered: ['glance'], userPreview: 'secret' })
    expect(shared).toMatchObject({ turnId: 'a', traceId: 'b', toolsOffered: ['glance'] })
    expect(shared.userPreview).toBeUndefined()
  })
})

describe('chat-filed bug reports and feedback point at the failing prior turn', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  function fakeBeta() {
    const beta = { ingest: [] }
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
    beta.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname
      const body = init.body ? JSON.parse(init.body) : {}
      if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) {
        beta.ingest.push(body)
        return json(201, { ok: true, status: 'filed', issue: { identifier: 'A6-950', url: 'https://linear.app/a6/issue/A6-950' } })
      }
      return json(404, {})
    }
    return beta
  }

  it('attaches turn 1 turnId and traceId when turn 2 files report_bug or logs verbal feedback', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    t.env.A6_BETA_ORIGIN = 'https://beta.test'
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const beta = fakeBeta()
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: 'http://127.0.0.1:7340/api/cloud/callback', fetchImpl: beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: beta.fetch }, t.ctx)
    await setBetaTester(t.vault, true, t.ctx)

    let call = 0
    const started = await startServer(t.vault, {
      ...t.ctx,
      env: { ...t.env, A6_EM_PROFILE: 'empowered' },
      skipVite: true,
      port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      bugReportFetch: beta.fetch,
      traceFetch: async () => ({ ok: true, status: 201, json: async () => ({ ok: true }) }),
      llm: async () => {
        call += 1
        if (call === 1) return { content: 'Here is the mermaid flowchart.', toolCalls: [] }
        if (call === 2) {
          return {
            content: '',
            toolCalls: [{ id: 'rb-1', name: 'report_bug', arguments: { title: 'Mermaid labels blank', description: 'The branch labels did not render.' } }],
          }
        }
        if (call === 3) return { content: 'Reported as A6-950.', toolCalls: [] }
        if (call === 4) {
          return {
            content: '',
            toolCalls: [{ id: 'fb-1', name: 'log_feedback', arguments: { verdict: 'down', note: 'Previous reply missed the labels' } }],
          }
        }
        return { content: 'Noted as feedback on this Mac.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())

    await drain(started.port, { userMessage: 'turn this into mermaid', surfaceId: 'home', canvasContext: { shapes: [] } })
    await drain(started.port, { userMessage: '#bug your previous reply had blank labels, please report this', surfaceId: 'home', canvasContext: { shapes: [] } })
    await drain(started.port, { userMessage: '#bug that previous reply was unhelpful, note feedback', surfaceId: 'home', canvasContext: { shapes: [] } })

    const paths = appDataPaths(t.vault, t.ctx.env, t.ctx.platform)
    const turns = await jsonl(paths.turns)
    expect(turns).toHaveLength(3)
    const [turn1, turn2, turn3] = turns
    expect(turn1.turnId).not.toBe(turn2.turnId)
    expect(turn1.traceId).not.toBe(turn2.traceId)

    // Turn 2's chat-filed bug report must point at turn 1 (not filing turn 2).
    expect(beta.ingest).toHaveLength(1)
    expect(beta.ingest[0].report.context.turnId).toBe(turn1.turnId)
    expect(beta.ingest[0].report.context.langsmithRunId).toBe(turn1.traceId)
    expect(beta.ingest[0].report.context.turnId).not.toBe(turn2.turnId)
    expect(beta.ingest[0].report.context.langsmithRunId).not.toBe(turn2.traceId)

    // Turn 3's log_feedback points at prior reply (turn 2), NOT filing turn 3, and carries its context card.
    const feedbackRows = await jsonl(paths.feedback)
    expect(feedbackRows).toHaveLength(1)
    expect(feedbackRows[0].turnId).toBe(turn2.turnId)
    expect(feedbackRows[0].langsmithRunId).toBe(turn2.traceId)
    expect(feedbackRows[0].turnId).not.toBe(turn3.turnId)
    expect(feedbackRows[0].context).toMatchObject({ turnId: turn2.turnId, traceId: turn2.traceId })
  })
})
