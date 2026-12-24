import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { appDataPaths } from '../src/lib/paths.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { buildReport, countWaitingBugReports, fileBugReport, INGEST_PATH, readBugReports, retryPendingBugReports } from '../src/sync/bug-reports.js'
import { describeOutcome, handler } from '../server/agent-v2/tools/reportBug.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'
const ARGS = { title: 'Notes jump when I drag', description: 'The note snaps back. token=abc12345secret', severity: 'major' }

/** A stand-in for a-6.org: OAuth plus the ingest contract in HawkHill docs/ai/user-bug-reports.md. */
function fakeBeta({ ingest = () => ({ status: 201, body: { ok: true, status: 'filed', reportId: 'r1', issue: { identifier: 'A6-900', url: 'https://linear.app/a6/issue/A6-900' } } }) } = {}) {
  const beta = { calls: [], ingestCalls: [] }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body ? JSON.parse(init.body) : {}
    beta.calls.push({ path, body })
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1' })
    if (path === '/api/mcp/oauth/token') {
      return json(200, { access_token: `at-${beta.calls.length}`, expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
    }
    if (path === INGEST_PATH) {
      beta.ingestCalls.push({ body, auth: init.headers?.authorization })
      const out = ingest(body, beta.ingestCalls.length)
      if (out instanceof Error) throw out
      return json(out.status, out.body)
    }
    return json(404, { error: 'Not found' })
  }
  return beta
}

async function setup({ connected = true, ...betaOptions } = {}) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = ORIGIN
  await initVault(t.vault, t.ctx)
  t.beta = fakeBeta(betaOptions)
  if (connected) {
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
  }
  return t
}

const toolCtx = (t, extra = {}) => ({
  surfaceId: 'project-secret-trip',
  agentType: 'home',
  recentToolLog: { tools: ['update_shape'], errors: ['update_shape: HTTP 503 at /Users/maria/a.js'] },
  reportBugLocal: { vaultRoot: t.vault, env: t.env, platform: 'linux', fetchImpl: t.beta.fetch },
  ...extra,
})

describe('report_bug on this Mac', () => {
  it('sends to a-6.org when connected and returns the issue id', async () => {
    const t = await setup()
    const result = await handler({ title: ARGS.title, description: ARGS.description, severity: 'major' }, toolCtx(t))
    expect(result).toMatchObject({ ok: true, status: 'sent', issueId: 'A6-900', sentToA6Team: true })
    expect(result.userMessage).toContain('Sent to the A6 team as A6-900')

    const { body, auth } = t.beta.ingestCalls[0]
    expect(auth).toMatch(/^Bearer at-/)
    expect(body.source).toBe('a6-local')
    expect(body.report.reportKey).toMatch(/^local-/)
    expect(body.report.client).toMatchObject({ app: 'a6-local', os: 'linux' })
    expect(body.report.context.recentTools).toEqual(['update_shape'])
    const saved = await readBugReports(t.vault, t.ctx)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ status: 'sent', issue: { identifier: 'A6-900' } })
  })

  it('never sends the board name, secrets, or file paths', async () => {
    const t = await setup()
    await handler(ARGS, toolCtx(t))
    const sent = JSON.stringify(t.beta.ingestCalls[0].body)
    expect(sent).not.toContain('secret-trip')
    expect(sent).not.toContain('abc12345secret')
    expect(sent).not.toContain('/Users/maria')
    expect(t.beta.ingestCalls[0].body.report.context.surfaceId).toBe('project')
  })

  it('includes recent errors and turn timings already redacted by diagnostics', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await mkdir(dirname(paths.turns), { recursive: true })
    await writeFile(paths.turns, `${JSON.stringify({ v: 1, at: '2026-11-02T10:00:00.000Z', ms: 900, ok: false, error: 'HTTP 503 https://x.test/a?k=1', tools: ['add_note'], userPreview: 'private text' })}\n`)
    await writeFile(paths.errors, `${JSON.stringify({ at: '2026-11-02T10:01:00.000Z', source: 'renderer', name: 'TypeError', message: 'x is undefined in /Users/maria/a.js', fingerprint: 'abc', frames: [] })}\n`)
    const report = await buildReport(t.vault, { ...ARGS, surfaceId: 'home' }, t.ctx)
    expect(report.diagnostics.turns).toEqual([expect.objectContaining({ ok: false, ms: 900, tools: ['add_note'] })])
    expect(JSON.stringify(report)).not.toContain('private text')
    expect(JSON.stringify(report)).not.toContain('/Users/maria')
    expect(report.diagnostics.errors[0]).toMatchObject({ name: 'TypeError', fingerprint: 'abc' })
  })

  it('keeps the report here, says NOT sent, and returns a scrubbed GitHub issue link when the Mac is not connected', async () => {
    const t = await setup({ connected: false })
    const result = await handler(ARGS, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'saved_locally', reason: 'not_connected', sentToA6Team: false })
    expect(result.issueId).toBeUndefined()
    expect(result.userMessage).toContain('NOT sent')
    expect(result.userMessage).toContain(result.githubIssueUrl)
    expect(result.userMessage).not.toContain('Settings → Backup')
    expect(result.userMessage).not.toContain('Connect to A6 Beta')
    const url = new URL(result.githubIssueUrl)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/A6California/A6/issues/new')
    expect(url.searchParams.get('title')).toBe('Notes jump when I drag')
    const body = url.searchParams.get('body')
    expect(body).toContain('The note snaps back.')
    expect(body).toContain('- **Board:** project')
    expect(body).toContain('- **A6 version:**')
    expect(result.githubIssueUrl).not.toContain('abc12345secret')
    expect(result.githubIssueUrl).not.toContain('/Users/maria')
    expect(result.githubIssueUrl).not.toContain('secret-trip')
    expect(t.beta.ingestCalls).toHaveLength(0)
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(1)
  })

  it('does not make a second copy when the same words are reported again, and sends the saved one once connected', async () => {
    const t = await setup({ connected: false })
    await handler(ARGS, toolCtx(t))
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    const result = await handler(ARGS, toolCtx(t))
    expect(result).toMatchObject({ status: 'sent', issueId: 'A6-900' })
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(1)
    const again = await handler(ARGS, toolCtx(t))
    expect(again.userMessage).toMatch(/Already sent earlier as A6-900/)
    expect(t.beta.ingestCalls).toHaveLength(1)
  })

  it('sends a report that waited for Connect by itself, once the Mac connects', async () => {
    const t = await setup({ connected: false })
    const result = await handler(ARGS, toolCtx(t))
    expect(result.userMessage).toContain(result.githubIssueUrl)
    expect(result.userMessage).not.toContain('Connect to A6 Beta')
    expect(result.userMessage).not.toMatch(/sends it by itself once they connect/)
    expect(await countWaitingBugReports(t.vault, {}, t.ctx)).toBe(1)
    // Not connected yet: nothing goes.
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 600_000) }, t.ctx)).toEqual({ tried: 0, sent: 0 })

    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    // Right after Connect: sent at once, without waiting for the retry spacing.
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 1000), connected: true }, t.ctx)).toEqual({ tried: 1, sent: 1 })
    expect(await countWaitingBugReports(t.vault, {}, t.ctx)).toBe(0)
    expect((await readBugReports(t.vault, t.ctx))[0]).toMatchObject({ status: 'sent', issue: { identifier: 'A6-900' } })
    expect(t.beta.ingestCalls).toHaveLength(1)
  })

  it('a report refused for its sign-in waits for a new Connect, then goes', async () => {
    let refuse = true
    const t = await setup({ ingest: () => (refuse ? { status: 403, body: {} } : { status: 201, body: { status: 'filed', issue: { identifier: 'A6-902', url: 'u' } } }) })
    await handler(ARGS, toolCtx(t))
    expect(await countWaitingBugReports(t.vault, {}, t.ctx)).toBe(1)
    refuse = false
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 1000) }, t.ctx)).toEqual({ tried: 1, sent: 1 })
  })

  it('carries the turn it was reported from: turn id, trace, profile, model', async () => {
    const t = await setup()
    const turn = { turnId: 'turn-1', traceId: 'trace-1', profile: 'skills', model: 'vendor/model-1' }
    await handler(ARGS, toolCtx(t, { reportBugLocal: { ...toolCtx(t).reportBugLocal, turn } }))
    const { report } = t.beta.ingestCalls[0].body
    expect(report.context).toMatchObject({ turnId: 'turn-1', langsmithRunId: 'trace-1', emProfile: 'skills', model: 'vendor/model-1' })
    expect(report.kind).toBeUndefined()
  })

  it('says NOT sent when a-6.org cannot be reached, then retries and sends', async () => {
    let n = 0
    const t = await setup({ ingest: () => (++n === 1 ? new Error('network down') : { status: 201, body: { status: 'filed', issue: { identifier: 'A6-901', url: 'u' } } }) })
    const result = await handler(ARGS, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'saved_locally', reason: 'offline', sentToA6Team: false })
    expect(result.userMessage).toMatch(/will try again/)

    const later = new Date(Date.now() + 10 * 60 * 1000)
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: later }, t.ctx)).toEqual({ tried: 1, sent: 1 })
    const saved = await readBugReports(t.vault, t.ctx)
    expect(saved[0]).toMatchObject({ status: 'sent', issue: { identifier: 'A6-901' } })
  })

  it('does not retry a report that needs a reconnect, or one that was rejected', async () => {
    const t = await setup({ ingest: () => ({ status: 403, body: { code: 'FORBIDDEN' } }) })
    const result = await handler(ARGS, toolCtx(t))
    expect(result).toMatchObject({ status: 'saved_locally', reason: 'reconnect' })
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 3_600_000) }, t.ctx)).toEqual({ tried: 0, sent: 0 })
  })

  it('reports a 202 as received without an issue number, and a 429 as not sent', async () => {
    const received = await setup({ ingest: () => ({ status: 202, body: { status: 'queued', reason: 'linear_unavailable' } }) })
    const r = await handler(ARGS, toolCtx(received))
    expect(r).toMatchObject({ status: 'received', sentToA6Team: true })
    expect(r.issueId).toBeUndefined()
    expect(r.userMessage).toMatch(/no issue number/)

    const limited = await setup({ ingest: () => ({ status: 429, body: { retryAfterSeconds: 60 } }) })
    const l = await handler(ARGS, toolCtx(limited))
    expect(l).toMatchObject({ status: 'saved_locally', reason: 'rate_limited', sentToA6Team: false })
  })

  it('refuses an empty report and works only where the runtime wired it', async () => {
    const t = await setup()
    expect((await handler({ title: '', description: '' }, toolCtx(t))).userMessage).toMatch(/Nothing was sent/)
    expect((await handler(ARGS, {})).status).toBe('not_sent')
  })

  it('describeOutcome never promises a send it did not make', () => {
    for (const reason of ['not_connected', 'reconnect', 'offline', 'busy', 'rate_limited']) {
      expect(describeOutcome({ status: 'pending', reason })).toContain('NOT sent')
    }
    expect(describeOutcome({ status: 'rejected' })).toContain('NOT sent')
  })
})

describe('Em turn that reports a bug', () => {
  it('hands Em a result that says NOT sent when this Mac is not connected', async () => {
    const t = await setup({ connected: false })
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    let toolMessage = null
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages, tools }) => {
        calls += 1
        if (calls === 1) {
          expect(tools.map((tool) => tool.function.name)).toContain('report_bug')
          return { content: '', toolCalls: [{ id: 'r1', name: 'report_bug', arguments: { title: 'Notes jump', description: 'They snap back when I drag.' } }] }
        }
        // '#bug' also preloads the feedback-and-bugs skill, so pick report_bug's own answer.
        toolMessage = messages.find((m) => m.role === 'tool' && (m.toolCallId || m.tool_call_id) === 'r1')?.content
        return { content: 'Saved on this Mac only. It was not sent.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userMessage: '#bug the notes jump when I drag, please report it', surfaceId: 'home', canvasContext: { shapes: [] } }),
    })
    await res.text()
    expect(calls).toBe(2)
    expect(JSON.parse(toolMessage)).toMatchObject({ status: 'saved_locally', reason: 'not_connected', sentToA6Team: false })
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(1)
  })
})

describe('background retry', () => {
  it('the job runner calls the bug-report retry while A6 is open', async () => {
    const t = await setup({ connected: false })
    const retry = vi.fn(async () => ({ tried: 0, sent: 0 }))
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunnerOptions: { idleMs: 20, bugReports: retry } })
    clean.push(() => started.close())
    await vi.waitFor(() => expect(retry).toHaveBeenCalled(), { timeout: 3000 })
  })
})
