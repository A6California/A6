import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import { INGEST_PATH, readBugReports } from '../src/sync/bug-reports.js'
import { appendTurnJournal } from '../src/runtime/turn-journal.js'
import { titleFromText } from '../src/runtime/bug-report-http.js'
import {
  GITHUB_BUG_ISSUE_BASE,
  boardKindFromSurfaceId,
  bugReportOpenedNotice,
  githubBugIssueUrl,
  titleFromBugText,
} from '../src/services/bugReport.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'
const TURN = '11111111-2222-3333-4444-555555555555'
const TRACE = '66666666-2222-3333-4444-555555555555'

function fakeBeta() {
  const beta = { ingest: [] }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1' })
    if (path === '/api/mcp/oauth/token') return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
    if (path === INGEST_PATH) {
      beta.ingest.push(JSON.parse(init.body))
      return json(201, { ok: true, status: 'filed', issue: { identifier: 'A6-901', url: 'https://linear.app/a6/issue/A6-901' } })
    }
    return json(404, {})
  }
  return beta
}

describe('the Report a bug button\'s route', () => {
  const clean = []
  afterEach(async () => { while (clean.length) await clean.pop()() })

  async function setup({ connected = false } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    t.env.A6_BETA_ORIGIN = ORIGIN
    await initVault(t.vault, t.ctx)
    t.beta = fakeBeta()
    if (connected) {
      const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
      await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    }
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false, bugReportFetch: t.beta.fetch })
    clean.push(() => started.close())
    t.post = (body, headers = { 'content-type': 'application/json' }) => fetch(`http://127.0.0.1:${started.port}/api/bug-reports`, {
      method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    return t
  }

  it('files it when the Mac is connected, tagged as from the button, with the last Em turn on that board', async () => {
    const t = await setup({ connected: true })
    await appendTurnJournal(t.vault, { turnId: TURN, traceId: TRACE, surfaceId: 'daily-2026-12-06', ok: false, error: 'HTTP 503', tools: ['add_note'], profile: 'skills' }, t.ctx)

    const res = await t.post({ text: 'Notes jump when I drag\nIt happens every time.', severity: 'major', surfaceId: 'daily-2026-12-06' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ status: 'sent', issue: { identifier: 'A6-901' } })

    const { report } = t.beta.ingest[0]
    expect(report.title).toBe('Notes jump when I drag')
    expect(report.description).toBe('Notes jump when I drag\nIt happens every time.')
    expect(report.severity).toBe('major')
    expect(report.context).toMatchObject({ via: 'bug-report', surfaceId: 'daily', recentTools: ['add_note'], recentErrors: ['HTTP 503'] })
    expect(report.context.turnId).toBeTruthy()
    expect(report.context.langsmithRunId).toBeTruthy()
  })

  it('saves it on the Mac and offers Connect when the Mac is not connected', async () => {
    const t = await setup()
    const res = await t.post({ text: 'Export does nothing' })
    const body = await res.json()
    expect(body).toMatchObject({ status: 'pending', reason: 'not_connected' })
    expect(t.beta.ingest).toHaveLength(0)
    const saved = await readBugReports(t.vault, t.ctx)
    expect(saved).toHaveLength(1)
    expect(saved[0].report).toMatchObject({ severity: 'unsure', context: { via: 'bug-report', surfaceId: 'home' } })
    expect(saved[0].report.context.turnId).toBeUndefined()
  })

  it('leaves out an Em turn from another board', async () => {
    const t = await setup()
    await appendTurnJournal(t.vault, { turnId: TURN, surfaceId: 'home', ok: true, tools: ['add_note'] }, t.ctx)
    await t.post({ text: 'Arrow lost its end', surfaceId: 'project-abc' })
    const [saved] = await readBugReports(t.vault, t.ctx)
    expect(saved.report.context).toMatchObject({ surfaceId: 'project', recentTools: [] })
    expect(saved.report.context.turnId).toBeUndefined()
  })

  it('refuses an empty report and anything that is not JSON', async () => {
    const t = await setup()
    expect((await t.post({ text: '  ' })).status).toBe(400)
    expect((await t.post('text=hi', { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415)
    expect(await readBugReports(t.vault, t.ctx)).toHaveLength(0)
  })
})

describe('titleFromText', () => {
  it('takes the first line and cuts it short', () => {
    expect(titleFromText('\n  Board went blank  \nmore')).toBe('Board went blank')
    expect(titleFromText('x'.repeat(120))).toHaveLength(80)
    expect(titleFromText('ok\nthe canvas froze')).toBe('ok the canvas froze')
  })
})

describe('GitHub bug issue draft URL', () => {
  it('prefills title, body, severity chip, sanitized board kind, and version', () => {
    const raw = githubBugIssueUrl({
      text: 'Sticky notes jump when dragging\nHappens near the edge.',
      severity: 'major',
      surfaceId: 'project-secret-trip',
      version: '0.1.999',
    })
    const url = new URL(raw)
    expect(`${url.origin}${url.pathname}`).toBe(GITHUB_BUG_ISSUE_BASE)
    expect(url.searchParams.get('title')).toBe('Sticky notes jump when dragging')
    const body = url.searchParams.get('body')
    expect(body).toContain('Sticky notes jump when dragging\nHappens near the edge.')
    expect(body).toContain('- **Severity:** Annoying')
    expect(body).toContain('- **Board:** project')
    expect(body).toContain('- **A6 version:** 0.1.999')
    expect(raw).not.toContain('secret-trip')
  })

  it('omits optional severity and version when unset and sanitizes daily/home boards', () => {
    expect(boardKindFromSurfaceId('daily-2026-12-12')).toBe('daily')
    expect(boardKindFromSurfaceId('home')).toBe('home')
    expect(boardKindFromSurfaceId(null)).toBe('home')

    const url = new URL(githubBugIssueUrl({
      text: 'x'.repeat(120),
      severity: null,
      surfaceId: 'daily-2026-12-12',
      version: '',
    }))
    expect(url.searchParams.get('title')).toHaveLength(80)
    const body = url.searchParams.get('body')
    expect(body).not.toContain('Severity')
    expect(body).not.toContain('A6 version')
    expect(body).toContain('- **Board:** daily')
    expect(url.toString()).not.toContain('2026-12-12')
  })

  it('clips multi-line titles cleanly and formats the toast notice', () => {
    expect(titleFromBugText('\n  Board went blank  \nmore')).toBe('Board went blank')
    expect(titleFromBugText('ok\nthe canvas froze')).toBe('ok the canvas froze')
    expect(bugReportOpenedNotice()).toMatchObject({
      title: 'Opened GitHub issue draft',
      variant: 'success',
    })
  })
})
