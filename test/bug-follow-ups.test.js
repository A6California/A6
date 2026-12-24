import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { followUpPath, INGEST_PATH, readBugReports, retryPendingBugReports } from '../src/sync/bug-reports.js'
import { handler as reportBug } from '../server/agent-v2/tools/reportBug.js'
import { handler as followUp, schema } from '../server/agent-v2/tools/followUpBug.js'
import { findMarkdownSkill } from '../server/agent-v2/skills/skillLoader.js'
import { CORE_TOOLS } from '../server/agent-v2/tools/index.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'
const REPORT = { title: 'Notes jump when I drag', description: 'The note snaps back.' }
const FILED = { status: 201, body: { ok: true, status: 'filed', issue: { identifier: 'A6-900', url: 'https://linear.app/a6/issue/A6-900' } } }
const COMMENTED = { status: 201, body: { ok: true, status: 'commented', issue: { identifier: 'A6-900', url: 'https://linear.app/a6/issue/A6-900' }, comment: { id: 'c1', url: 'https://linear.app/a6/issue/A6-900#comment-c1' } } }

/** A stand-in for a-6.org: OAuth, the ingest route, and the follow-up route this PR asks HawkHill for. */
function fakeBeta({ ingest = () => FILED, comments = () => COMMENTED } = {}) {
  const beta = { commentCalls: [], ingestCalls: [] }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1' })
    if (path === '/api/mcp/oauth/token') return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
    if (path === INGEST_PATH) {
      beta.ingestCalls.push({ body })
      return json(ingest().status, ingest().body)
    }
    const m = path.match(/^\/api\/bug-reports\/([^/]+)\/comments$/)
    if (m) {
      beta.commentCalls.push({ key: decodeURIComponent(m[1]), body, auth: init.headers?.authorization })
      const out = comments(body, beta.commentCalls.length)
      if (out instanceof Error) throw out
      return json(out.status, out.body)
    }
    return json(404, { error: 'Not found' })
  }
  return beta
}

async function connect(t) {
  const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
}

async function setup({ connected = true, ...betaOptions } = {}) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = ORIGIN
  await initVault(t.vault, t.ctx)
  t.beta = fakeBeta(betaOptions)
  if (connected) await connect(t)
  return t
}

const toolCtx = (t) => ({ reportBugLocal: { vaultRoot: t.vault, env: t.env, platform: 'linux', fetchImpl: t.beta.fetch } })

describe('follow_up_bug', () => {
  it('is a tool the feedback-and-bugs skill brings', () => {
    expect(schema.function.name).toBe('follow_up_bug')
    expect(CORE_TOOLS.map((tool) => tool.function.name)).toContain('follow_up_bug')
    expect(findMarkdownSkill('feedback-and-bugs').toolNames).toContain('follow_up_bug')
  })

  it('adds the person\'s words to the report she filed, keyed by its report key', async () => {
    const t = await setup()
    await reportBug(REPORT, toolCtx(t))
    const result = await followUp({ issue_id: 'A6-900', comment: 'It also happens on stickies. token=abc12345secret' }, toolCtx(t))
    expect(result).toMatchObject({ ok: true, status: 'sent', issueId: 'A6-900', sentToA6Team: true })
    expect(result.userMessage).toContain('Added to A6-900')
    expect(result.url).toBe('https://linear.app/a6/issue/A6-900#comment-c1')

    const [saved] = await readBugReports(t.vault, t.ctx)
    const { key, body, auth } = t.beta.commentCalls[0]
    expect(key).toBe(saved.id)
    expect(followUpPath(saved.id)).toBe(`/api/bug-reports/${saved.id}/comments`)
    expect(auth).toMatch(/^Bearer at-/)
    expect(body).toMatchObject({ source: 'a6-local', followUpKey: expect.stringMatching(/^fu-/), client: { app: 'a6-local', os: 'linux' } })
    expect(body.comment).toContain('also happens on stickies')
    expect(body.comment).not.toContain('abc12345secret')
    expect(saved.followUps).toEqual([expect.objectContaining({ status: 'sent', key: body.followUpKey })])
  })

  it('finds the report by its link or its report key too, and sends the same words only once', async () => {
    const t = await setup()
    await reportBug(REPORT, toolCtx(t))
    const [saved] = await readBugReports(t.vault, t.ctx)
    expect((await followUp({ issue_id: 'https://linear.app/a6/issue/A6-900', comment: 'Still broken.' }, toolCtx(t))).status).toBe('sent')
    expect((await followUp({ issue_id: saved.id, comment: 'Also on the daily board.' }, toolCtx(t))).status).toBe('sent')
    const again = await followUp({ issue_id: 'A6-900', comment: 'still broken' }, toolCtx(t))
    expect(again.userMessage).toMatch(/Already added to A6-900/)
    expect(t.beta.commentCalls).toHaveLength(2)
  })

  it('says plainly follow-ups are not available yet when a-6.org answers 404', async () => {
    const t = await setup({ comments: () => ({ status: 404, body: { error: 'Not found' } }) })
    await reportBug(REPORT, toolCtx(t))
    const result = await followUp({ issue_id: 'A6-900', comment: 'Still broken.' }, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'not_available', sentToA6Team: false })
    expect(result.userMessage).toMatch(/cannot take follow-ups/)
    expect(result.userMessage).toContain('NOT sent')
    // Not a passing failure: no retry.
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 3_600_000) }, t.ctx)).toEqual({ tried: 0, sent: 0 })
  })

  it('says NOT sent when a-6.org does not know the report as this Mac\'s', async () => {
    const t = await setup({ comments: () => ({ status: 404, body: { code: 'REPORT_NOT_FOUND' } }) })
    await reportBug(REPORT, toolCtx(t))
    const result = await followUp({ issue_id: 'A6-900', comment: 'Still broken.' }, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'not_sent', reason: 'report_unknown' })
    expect(result.userMessage).toContain('NOT sent')
  })

  it('keeps the words here when the Mac is not connected, and sends them once it connects', async () => {
    const t = await setup({ connected: false })
    await reportBug(REPORT, toolCtx(t))
    const result = await followUp({ comment: 'Also on stickies.' }, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'saved_locally', sentToA6Team: false })
    expect(result.userMessage).toContain('NOT sent')
    expect(t.beta.commentCalls).toHaveLength(0)

    await connect(t)
    // The report goes first, then its follow-up, in the same pass.
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 1000), connected: true }, t.ctx)).toEqual({ tried: 2, sent: 2 })
    expect(t.beta.commentCalls).toHaveLength(1)
    const [saved] = await readBugReports(t.vault, t.ctx)
    expect(saved.followUps[0]).toMatchObject({ status: 'sent' })
  })

  it('says NOT sent when a-6.org cannot be reached, then retries and sends', async () => {
    let n = 0
    const t = await setup({ comments: () => (++n === 1 ? new Error('network down') : COMMENTED) })
    await reportBug(REPORT, toolCtx(t))
    const result = await followUp({ issue_id: 'A6-900', comment: 'Also on stickies.' }, toolCtx(t))
    expect(result).toMatchObject({ status: 'saved_locally', reason: 'offline', sentToA6Team: false })
    expect(result.userMessage).toMatch(/try again/)
    expect(await retryPendingBugReports(t.vault, { fetchImpl: t.beta.fetch, now: new Date(Date.now() + 10 * 60 * 1000) }, t.ctx)).toEqual({ tried: 1, sent: 1 })
  })

  it('asks which report when it cannot tell, and sends nothing', async () => {
    const t = await setup()
    expect((await followUp({ comment: 'Still broken.' }, toolCtx(t))).status).toBe('no_report')
    await reportBug(REPORT, toolCtx(t))
    await reportBug({ title: 'Zoom is slow', description: 'It lags on big boards.' }, toolCtx(t))
    const result = await followUp({ comment: 'Still broken.' }, toolCtx(t))
    expect(result).toMatchObject({ ok: false, status: 'choose_report', sentToA6Team: false })
    expect(result.reports.map((r) => r.title)).toEqual(['Zoom is slow', 'Notes jump when I drag'])
    expect((await followUp({ issue_id: 'A6-1', comment: 'Still broken.' }, toolCtx(t))).status).toBe('choose_report')
    expect(t.beta.commentCalls).toHaveLength(0)
  })

  it('refuses empty words and works only where the runtime wired it', async () => {
    const t = await setup()
    expect((await followUp({ issue_id: 'A6-900', comment: '' }, toolCtx(t))).userMessage).toMatch(/Nothing was sent/)
    expect((await followUp({ comment: 'x y z' }, {})).status).toBe('not_sent')
  })
})
