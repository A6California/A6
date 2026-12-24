import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { INGEST_PATH, readBugReports } from '../src/sync/bug-reports.js'
import { setBetaTester } from '../src/runtime/beta-tester.js'
import { feedbackReportArgs, findPriorAssistantTurnId, onFeedbackLogged, resolveChatFeedbackTurn } from '../src/runtime/feedback-report.js'
import { appendTurnJournal } from '../src/runtime/turn-journal.js'
import { handler as reportBugHandler } from '../server/agent-v2/tools/reportBug.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'
const CARD = {
  turnId: '11111111-2222-3333-4444-555555555555', traceId: '66666666-2222-3333-4444-555555555555',
  profile: 'skills', model: 'some-model', toolsCalled: ['web_search'], toolsOffered: ['change_board', 'web_search'],
  skills: [], ok: true, rounds: 2, ms: 20900, appVersion: '0.1.815',
}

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
      return json(201, { ok: true, status: 'filed', issue: { identifier: 'A6-901', url: 'https://linear.app/a6/issue/A6-901' } })
    }
    return json(404, {})
  }
  return beta
}

describe('a beta tester\'s 👎 becomes a user report', () => {
  const clean = []
  afterEach(async () => { while (clean.length) await clean.pop()() })

  async function setup({ beta = true, connected = true } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    t.env.A6_BETA_ORIGIN = ORIGIN
    await initVault(t.vault, t.ctx)
    t.beta = fakeBeta()
    if (connected) {
      const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
      await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    }
    if (beta) await setBetaTester(t.vault, true, t.ctx)
    t.rctx = { ...t.ctx, bugReportFetch: t.beta.fetch }
    return t
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  it('the note files it at once, with the context card and never Em\'s reply', async () => {
    const t = await setup()
    await onFeedbackLogged(t.vault, { messageId: 'm1', event: 'down', context: CARD, surfaceId: 'daily-2026-11-13' }, { ...t.rctx, feedbackNoteWaitMs: 60_000 })
    const entry = await onFeedbackLogged(t.vault, { messageId: 'm1', event: 'note', note: 'missing mermaid tool (after also promising it)', context: CARD, surfaceId: 'daily-2026-11-13' }, t.rctx)
    expect(entry).toMatchObject({ status: 'sent', issue: { identifier: 'A6-901' } })
    expect(t.beta.ingest).toHaveLength(1)
    const { report } = t.beta.ingest[0]
    expect(report.title).toBe('👎 on Em\'s reply: missing mermaid tool (after also promising it)')
    expect(report.description).toContain('Em profile: skills')
    expect(report.description).toContain(`turn id: ${CARD.turnId}`)
    expect(report.description).toContain('tools offered: change_board, web_search')
    expect(report.context).toMatchObject({ surfaceId: 'daily', recentTools: ['web_search'] })
    // The ids as fields too, so the Linear issue's table names the turn and its trace.
    expect(report.kind).toBe('feedback')
    expect(report.context).toMatchObject({ turnId: CARD.turnId, langsmithRunId: CARD.traceId, emProfile: 'skills', model: 'some-model' })
  })

  it('a 👎 without a note is filed when the wait runs out', async () => {
    const t = await setup()
    const filed = new Promise((resolve) => { t.rctx.onFeedbackReport = resolve })
    await onFeedbackLogged(t.vault, { messageId: 'm2', event: 'down', context: CARD, surfaceId: 'home' }, { ...t.rctx, feedbackNoteWaitMs: 20 })
    const entry = await filed
    expect(entry).toMatchObject({ status: 'sent' })
    expect(t.beta.ingest[0].report.title).toBe('👎 on Em\'s reply: no note')
    expect(t.beta.ingest[0].report.description).toContain('without a note')
  })

  it('taking the 👎 back before the wait ends files nothing', async () => {
    const t = await setup()
    await onFeedbackLogged(t.vault, { messageId: 'm3', event: 'down', context: CARD }, { ...t.rctx, feedbackNoteWaitMs: 30 })
    await onFeedbackLogged(t.vault, { messageId: 'm3', event: 'cleared' }, t.rctx)
    await wait(60)
    expect(t.beta.ingest).toHaveLength(0)
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(0)
  })

  it('without Beta tester mode a 👎 stays a rating on this Mac', async () => {
    const t = await setup({ beta: false })
    const entry = await onFeedbackLogged(t.vault, { messageId: 'm4', event: 'note', note: 'wrong', context: CARD }, t.rctx)
    expect(entry).toBeNull()
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(0)
  })

  it('a Mac that is not connected keeps the report here, waiting', async () => {
    const t = await setup({ connected: false })
    const entry = await onFeedbackLogged(t.vault, { messageId: 'm5', event: 'note', note: 'wrong', context: CARD }, t.rctx)
    expect(entry).toMatchObject({ status: 'pending', reason: 'not_connected' })
    expect(t.beta.ingest).toHaveLength(0)
  })

  it('takes paths and URLs out of the turn\'s error', () => {
    const args = feedbackReportArgs({ note: 'broke', context: { ok: false, error: 'ENOENT /Users/someone/Documents/A6/boards/secret.json at https://x.test/a' } })
    expect(args.description).not.toContain('/Users/someone')
    expect(args.description).not.toContain('https://x.test')
    expect(JSON.stringify(args.recentErrors)).not.toContain('/Users/someone')
  })

  it('says plainly when a reply predates turn ids', () => {
    const args = feedbackReportArgs({ note: '', context: null })
    expect(args.description).toContain('unknown (reply from before turn ids)')
    expect(args.severity).toBe('unsure')
  })
})

describe('chat-filed feedback resolves the failing prior Em turn', () => {
  const clean = []
  afterEach(async () => { while (clean.length) await clean.pop()() })

  const T1 = '11111111-1111-4111-8111-111111111111'
  const R1 = 'aaaa1111-1111-4111-8111-111111111111'
  const T2 = '22222222-2222-4222-8222-222222222222'
  const R2 = 'bbbb2222-2222-4222-8222-222222222222'
  const T3 = '33333333-3333-4333-8333-333333333333'
  const R3 = 'cccc3333-3333-4333-8333-333333333333'

  it('findPriorAssistantTurnId picks the latest prior assistant turn and skips the filing turn', () => {
    const conversation = [
      { role: 'user', content: 'draw a flowchart' },
      { role: 'assistant', content: 'reply 1', turnId: T1 },
      { role: 'user', content: 'try again' },
      { role: 'assistant', content: 'reply 2', turnId: T2 },
      { role: 'user', content: 'report that bug' },
      { role: 'assistant', content: 'filing', turnId: T3 },
    ]
    expect(findPriorAssistantTurnId(conversation, T3)).toBe(T2)
    expect(findPriorAssistantTurnId(conversation, T2)).toBe(T3)
    expect(findPriorAssistantTurnId([{ role: 'user', content: 'only user' }], T3)).toBeNull()
  })

  it('points chat-filed report_bug at the prior failing reply turn, trace, and tools instead of the filing turn', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    t.env.A6_BETA_ORIGIN = ORIGIN
    await initVault(t.vault, t.ctx)
    const beta = fakeBeta()
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: beta.fetch }, t.ctx)

    await appendTurnJournal(t.vault, {
      turnId: T1,
      traceId: R1,
      surfaceId: 'project-board-1',
      profile: 'empowered',
      timing: { model: 'vendor/failing-model' },
      tools: ['load_skill', 'change_board'],
      ok: false,
      error: 'Mermaid labels missing',
    }, t.ctx)

    const surfaceStore = {
      getConversation: async () => [
        { role: 'user', content: 'turn this into mermaid' },
        { role: 'assistant', content: 'Here is the flowchart.', turnId: T1 },
      ],
    }

    const result = await reportBugHandler(
      { title: 'Mermaid labels blank', description: 'The branch labels disappeared.' },
      {
        userId: 'local',
        surfaceId: 'project-board-1',
        threadSurfaceId: 'project-board-1',
        surfaceStore,
        agentType: 'home',
        recentToolLog: { tools: ['load_skill'], errors: [] },
        reportBugLocal: {
          vaultRoot: t.vault,
          env: t.env,
          platform: t.ctx.platform,
          fetchImpl: beta.fetch,
          threadSurfaceId: 'project-board-1',
          turn: { turnId: T2, traceId: R2, profile: 'empowered', model: 'vendor/filing-model' },
        },
      },
    )

    expect(result).toMatchObject({ ok: true, status: 'sent', issueId: 'A6-901' })
    const { report } = beta.ingest[0]
    expect(report.context).toMatchObject({
      turnId: T1,
      langsmithRunId: R1,
      emProfile: 'empowered',
      model: 'vendor/failing-model',
      recentTools: ['load_skill', 'change_board'],
      recentErrors: ['Mermaid labels missing'],
    })
    expect(report.context.turnId).not.toBe(T2)
    expect(report.context.langsmithRunId).not.toBe(R2)
  })

  it('honors an explicit referencedTurnId and never leaks the filing turn trace onto an untraced prior turn', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    // Turn 1 had no traceId (e.g. Beta tester mode was off during turn 1).
    await appendTurnJournal(t.vault, {
      turnId: T1,
      traceId: null,
      surfaceId: 'home',
      profile: 'skills',
      timing: { model: 'vendor/model-a' },
      tools: ['web_search'],
      ok: true,
    }, t.ctx)
    await appendTurnJournal(t.vault, {
      turnId: T2,
      traceId: R2,
      surfaceId: 'home',
      profile: 'empowered',
      timing: { model: 'vendor/model-b' },
      tools: ['change_board'],
      ok: true,
    }, t.ctx)

    const resolved = await resolveChatFeedbackTurn({
      vaultRoot: t.vault,
      conversation: [
        { role: 'assistant', content: 'first reply', turnId: T1 },
        { role: 'assistant', content: 'second reply', turnId: T2 },
      ],
      referencedTurnId: T1,
      currentTurn: { turnId: T3, traceId: R3, profile: 'empowered', model: 'vendor/model-c' },
      env: t.env,
      platform: t.ctx.platform,
    })

    expect(resolved).toMatchObject({
      turnId: T1,
      traceId: undefined,
      profile: 'skills',
      model: 'vendor/model-a',
      recentTools: ['web_search'],
      fromPriorTurn: true,
    })
  })

  it('falls back to the filing turn only when there is no prior assistant reply on the thread', async () => {
    const resolved = await resolveChatFeedbackTurn({
      conversation: [],
      currentTurn: { turnId: T1, traceId: R1, profile: 'empowered', model: 'vendor/model-a' },
    })
    expect(resolved).toMatchObject({
      turnId: T1,
      traceId: R1,
      profile: 'empowered',
      model: 'vendor/model-a',
      fromPriorTurn: false,
    })
  })
})
