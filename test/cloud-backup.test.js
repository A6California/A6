import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveAsset, saveCanvas } from '../src/storage/store.js'
import { finishConnect, getAccessToken, readCloudAuth, startConnect } from '../src/sync/cloud-auth.js'
import { isNightlyDue, runCloudSync } from '../src/sync/cloud-push.js'
import { readSyncState } from '../src/sync/cloud-sync.js'
import { createNightlyBackup } from '../src/runtime/cloud-backup.js'
import { describeLastRun, describeProgress, progressFraction } from '../src/pages/cloudBackupText.js'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const ORIGIN = 'https://beta.test'
const REDIRECT = 'http://127.0.0.1:7340/api/cloud/callback'

/**
 * A stand-in for A6 Beta: OAuth (register / token) plus the push rules of
 * HawkHill server/sync/pushBoard.js (create, CAS update, side copy).
 */
function fakeBeta({ boards = {}, authorizeHost = null, pushEnabled = true, listsProjects = true, takesChats = true } = {}) {
  const beta = { boards: { ...boards }, blobs: {}, chats: {}, calls: [], refreshCount: 0, nextTime: 1, sidebar: new Set(), listsProjects, takesChats }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body ? JSON.parse(init.body) : {}
    beta.calls.push({ path, body, auth: init.headers?.authorization })
    if (path === '/.well-known/oauth-authorization-server' && authorizeHost) {
      return json(200, { authorization_endpoint: `${authorizeHost}/api/mcp/oauth/authorize` })
    }
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1', redirect_uris: body.redirect_uris })
    if (path === '/api/mcp/oauth/token') {
      if (body.grant_type === 'refresh_token') beta.refreshCount += 1
      return json(200, { access_token: `at-${beta.calls.length}`, expires_in: 3600, refresh_token: `rt-${beta.calls.length}`, scope: 'boards:read boards:sync offline_access' })
    }
    if (!String(init.headers?.authorization || '').startsWith('Bearer at-')) return json(401, { error: 'Unauthorized' })
    if (!pushEnabled && path.startsWith('/api/sync/')) return json(404, { error: 'Not found' })
    if (path === '/api/sync/push-asset') {
      beta.blobs[body.sha256] = Buffer.from(body.data, 'base64')
      return json(200, { success: true, url: `https://blob.test/${body.sha256}.png` })
    }
    if (path === '/api/sync/push-board') {
      if (JSON.stringify(body.snapshot).includes('a6-asset://')) return json(422, { error: 'unresolved assets' })
      const updatedAt = `t${beta.nextTime++}`
      const existing = beta.boards[body.canvasId]
      const list = (id) => {
        if (!id.startsWith('project-') || !beta.listsProjects) return false
        beta.sidebar.add(id)
        return true
      }
      if (!existing) {
        beta.boards[body.canvasId] = { snapshot: body.snapshot, updatedAt }
        return json(200, { success: true, status: 'created', canvasId: body.canvasId, updatedAt, listed: list(body.canvasId) })
      }
      if (body.baseUpdatedAt && body.baseUpdatedAt === existing.updatedAt) {
        beta.boards[body.canvasId] = { snapshot: body.snapshot, updatedAt }
        return json(200, { success: true, status: 'updated', canvasId: body.canvasId, updatedAt, listed: list(body.canvasId) })
      }
      const side = `project-from-mac-${body.canvasId}`
      beta.boards[side] = { snapshot: body.snapshot, updatedAt }
      return json(200, { success: true, status: 'side-copy', canvasId: side, updatedAt, listed: list(side) })
    }
    if (path === '/api/sync/push-conversation' && beta.takesChats) {
      if (!beta.boards[body.canvasId]) return json(404, { error: 'Board not found on Beta' })
      beta.chats[body.canvasId] = body.messages
      return json(200, { success: true, status: 'written', count: body.messages.length })
    }
    return json(404, { error: 'Not found' })
  }
  return beta
}

async function setup(betaOptions) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = ORIGIN
  await initVault(t.vault, t.ctx)
  const beta = fakeBeta(betaOptions)
  return { ...t, beta }
}

async function connect(t) {
  const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
  const state = new URL(authorizeUrl).searchParams.get('state')
  await finishConnect(t.vault, { code: 'code-1', state, fetchImpl: t.beta.fetch }, t.ctx)
}

describe('connect to A6 Beta', () => {
  it('asks for the sync scope with PKCE and keeps tokens in app-data', async () => {
    const t = await setup()
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    const url = new URL(authorizeUrl)
    expect(url.origin).toBe(ORIGIN)
    expect(url.searchParams.get('scope')).toBe('boards:read boards:sync offline_access')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)

    await finishConnect(t.vault, { code: 'c', state: url.searchParams.get('state'), fetchImpl: t.beta.fetch }, t.ctx)
    const auth = await readCloudAuth(t.vault, t.ctx)
    expect(auth.refreshToken).toBeTruthy()
    expect(auth.pending).toBeUndefined()
    const verifier = t.beta.calls.find((c) => c.body.grant_type === 'authorization_code').body.code_verifier
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
  })

  it('opens sign-in on the host Beta advertises, so the login cookie reaches it', async () => {
    const t = await setup({ authorizeHost: 'https://mcp.beta.test' })
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    expect(new URL(authorizeUrl).origin).toBe('https://mcp.beta.test')
    expect(new URL(authorizeUrl).searchParams.get('scope')).toBe('boards:read boards:sync offline_access')
  })

  it('ignores an advertised sign-in host outside Beta, and falls back when there is none', async () => {
    for (const authorizeHost of ['https://evil.test', 'http://mcp.beta.test', null]) {
      const t = await setup({ authorizeHost })
      const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
      expect(new URL(authorizeUrl).origin).toBe(ORIGIN)
    }
  })

  it('refuses a callback with the wrong state', async () => {
    const t = await setup()
    await startConnect(t.vault, { redirectUri: REDIRECT, fetchImpl: t.beta.fetch }, t.ctx)
    await expect(finishConnect(t.vault, { code: 'c', state: 'forged', fetchImpl: t.beta.fetch }, t.ctx)).rejects.toThrow(/expired/)
  })

  it('refreshes an expired access token and keeps the rotated refresh token', async () => {
    const t = await setup()
    await connect(t)
    const before = await readCloudAuth(t.vault, t.ctx)
    const { writeFile } = await import('node:fs/promises')
    const { cloudAuthPath } = await import('../src/sync/cloud-auth.js')
    await writeFile(cloudAuthPath(t.vault, t.env, 'linux'), JSON.stringify({ ...before, accessExpiresAt: 0 }))
    await getAccessToken(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(t.beta.refreshCount).toBe(1)
    expect((await readCloudAuth(t.vault, t.ctx)).refreshToken).not.toBe(before.refreshToken)
  })
})

describe('nightly backup', () => {
  it('pushes new boards with images, then skips them when unchanged', async () => {
    const t = await setup()
    await connect(t)
    const png = Buffer.from('fake-png')
    const asset = await saveAsset(t.vault, png, 'image/png', t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'trip',
      title: 'Trip',
      snapshot: sampleDocument({ shapes: { 'shape:i': { id: 'shape:i', type: 'image', props: { src: asset.href } } } }),
    }, t.ctx)

    const first = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(first.ok).toBe(true)
    expect(first.lastRun.created).toBeGreaterThanOrEqual(1)
    expect(first.lastRun.images).toBe(1)
    expect(t.beta.blobs[asset.hash]).toEqual(png)
    expect(t.beta.boards['project-trip'].snapshot.shapes['shape:i'].props.src).toBe(`https://blob.test/${asset.hash}.png`)

    const pushesBefore = t.beta.calls.filter((c) => c.path === '/api/sync/push-board').length
    const second = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(second.lastRun.unchanged).toBeGreaterThanOrEqual(1)
    expect(t.beta.calls.filter((c) => c.path === '/api/sync/push-board').length).toBe(pushesBefore)
  })

  it('updates when Beta is untouched, and side-copies when Beta changed', async () => {
    const t = await setup()
    await connect(t)
    let saved = await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: sampleDocument() }, t.ctx)
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)

    let doc = sampleDocument({ shapes: { 'shape:n': { id: 'shape:n', type: 'note', props: { text: 'v2' } } } })
    saved = await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: doc, expectedRev: saved.rev }, t.ctx)
    expect((await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)).lastRun.updated).toBe(1)

    // Someone edits the same day on Beta, then on the Mac.
    t.beta.boards['daily-2026-10-03'] = { snapshot: { edited: 'on beta' }, updatedAt: 'beta-edit' }
    doc = sampleDocument({ shapes: { 'shape:n': { id: 'shape:n', type: 'note', props: { text: 'v3' } } } })
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: doc, expectedRev: saved.rev }, t.ctx)
    const run = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(run.lastRun.sideCopies).toBe(1)
    expect(t.beta.boards['daily-2026-10-03'].snapshot).toEqual({ edited: 'on beta' })
    expect(t.beta.boards['project-from-mac-daily-2026-10-03'].snapshot.shapes['shape:n'].props.text).toBe('v3')
  })

  it('does nothing until connected, and stops at a sign-in error', async () => {
    const t = await setup()
    const backup = createNightlyBackup(t.vault, { ...t.ctx, cloudFetch: t.beta.fetch }, { info() {} })
    expect(await backup(new Date('2026-10-04T04:00:00'))).toBeNull()
    expect(t.beta.calls).toEqual([])
  })

  it('sends a project again until Beta confirms its sidebar entry', async () => {
    const t = await setup({ listsProjects: false })
    await connect(t)
    await saveCanvas(t.vault, { kind: 'project', id: 'kiln', title: 'Kiln', snapshot: sampleDocument() }, t.ctx)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: sampleDocument() }, t.ctx)
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    const pushes = () => t.beta.calls.filter((c) => c.path === '/api/sync/push-board').map((c) => c.body.canvasId)

    // An older Beta that does not confirm: the project is re-sent, the daily is not.
    const before = pushes().length
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(pushes().slice(before)).toEqual(['project-kiln'])

    // Once Beta confirms, nothing unchanged is sent again.
    t.beta.listsProjects = true
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(t.beta.sidebar.has('project-kiln')).toBe(true)
    const settled = pushes().length
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(pushes().length).toBe(settled)
  })

  it('sends boards in the version Beta opens, and re-sends boards sent in the old format once', async () => {
    const t = await setup()
    await connect(t)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: sampleDocument({ shapes: { 'shape:n': { id: 'shape:n', type: 'note', props: { text: 'hi' } } } }) }, t.ctx)
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    const sent = t.beta.boards['daily-2026-10-03'].snapshot
    expect(sent.version).toBe(1)
    expect(Object.keys(sent).sort()).toEqual(['currentPageId', 'pages', 'shapes', 'version'])
    expect(sent.shapes['shape:n'].props.text).toBe('hi')

    // A run from before this fix left a record with no format.
    const { writeSyncState } = await import('../src/sync/cloud-sync.js')
    const state = await readSyncState(t.vault, t.env, 'linux')
    delete state.boards['daily-2026-10-03'].format
    await writeSyncState(t.vault, state, t.env, 'linux')
    expect((await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)).lastRun.updated).toBe(1)
    expect((await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)).lastRun.unchanged).toBe(1)
  })

  it('reports progress board by board, counting only boards that go up', async () => {
    const t = await setup()
    await connect(t)
    for (const id of ['one', 'two']) {
      await saveCanvas(t.vault, { kind: 'project', id, title: id, snapshot: sampleDocument() }, t.ctx)
    }
    const seen = []
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch, onProgress: (p) => seen.push(p) }, t.ctx)
    const total = seen[0].total
    expect(total).toBeGreaterThanOrEqual(2)
    expect(seen.map((p) => p.done)).toEqual([...Array(total + 1).keys()])
    expect(seen.at(-1)).toEqual({ done: total, total, current: null })

    const again = []
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch, onProgress: (p) => again.push(p) }, t.ctx)
    expect(again).toEqual([])
  })

  it('carries each board\'s Em chat to where the board landed, and sends only the chat when just the chat grew', async () => {
    const t = await setup()
    await connect(t)
    await saveCanvas(t.vault, { kind: 'project', id: 'trip', title: 'Trip', snapshot: sampleDocument() }, t.ctx)
    const threads = join(t.vault, 'threads')
    await mkdir(threads, { recursive: true })
    const writeChat = (rows) => writeFile(join(threads, 'project-trip.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    await writeChat([{ role: 'user', content: 'plan the trip' }, { role: 'assistant', content: 'Here is a start.', looked: true }])

    const first = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(first.lastRun.chats).toBe(1)
    expect(t.beta.chats['project-trip']).toEqual([{ role: 'user', content: 'plan the trip' }, { role: 'assistant', content: 'Here is a start.' }])

    const boardPushes = () => t.beta.calls.filter((c) => c.path === '/api/sync/push-board').length
    const before = boardPushes()
    await writeChat([{ role: 'user', content: 'plan the trip' }, { role: 'assistant', content: 'Here is a start.' }, { role: 'user', content: 'add Oslo' }])
    const second = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(second.lastRun.chats).toBe(1)
    expect(boardPushes()).toBe(before)
    expect(t.beta.chats['project-trip']).toHaveLength(3)

    const chatCalls = () => t.beta.calls.filter((c) => c.path === '/api/sync/push-conversation').length
    const calls = chatCalls()
    expect((await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)).lastRun.chats).toBe(0)
    expect(chatCalls()).toBe(calls)
  })

  it('sends the chat with the side copy when Beta changed the board', async () => {
    const t = await setup({ boards: { home: { snapshot: {}, updatedAt: 'beta-edit' } } })
    await connect(t)
    await saveCanvas(t.vault, { kind: 'home', id: 'home', title: 'Home', snapshot: sampleDocument() }, t.ctx)
    await mkdir(join(t.vault, 'threads'), { recursive: true })
    await writeFile(join(t.vault, 'threads', 'home.jsonl'), JSON.stringify({ role: 'user', content: 'hi' }) + '\n')
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(t.beta.chats['project-from-mac-home']).toEqual([{ role: 'user', content: 'hi' }])
    expect(t.beta.chats.home).toBeUndefined()
  })

  it('still backs up boards when Beta cannot take chats yet, and tries the chat again next run', async () => {
    const t = await setup({ takesChats: false })
    await connect(t)
    await saveCanvas(t.vault, { kind: 'project', id: 'trip', title: 'Trip', snapshot: sampleDocument() }, t.ctx)
    await mkdir(join(t.vault, 'threads'), { recursive: true })
    await writeFile(join(t.vault, 'threads', 'project-trip.jsonl'), JSON.stringify({ role: 'user', content: 'hi' }) + '\n')
    const run = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(run.ok).toBe(true)
    expect(run.lastRun.created).toBeGreaterThanOrEqual(1)
    expect(run.lastRun.chats).toBe(0)
    t.beta.takesChats = true
    expect((await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)).lastRun.chats).toBe(1)
  })

  it('says plainly when Beta is not taking backups yet', async () => {
    const t = await setup({ pushEnabled: false })
    await connect(t)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-09-05', snapshot: sampleDocument() }, t.ctx)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-09-06', snapshot: sampleDocument() }, t.ctx)
    const run = await runCloudSync(t.vault, { fetchImpl: t.beta.fetch }, t.ctx)
    expect(run.lastRun.errors).toBe(1)
    expect(run.lastRun.firstError).toBe('A6 Beta is not taking backups yet.')
  })

  it('runs once a night after 03:30 and catches up later that day', () => {
    const at = (s) => new Date(s)
    const state = (lastAt) => ({ settings: { nightly: true }, lastRun: lastAt ? { at: at(lastAt).toISOString() } : null })
    expect(isNightlyDue(state(null), at('2026-10-04T03:00:00'))).toBe(false)
    expect(isNightlyDue(state(null), at('2026-10-04T03:30:00'))).toBe(true)
    expect(isNightlyDue(state('2026-10-04T03:31:00'), at('2026-10-04T09:00:00'))).toBe(false)
    expect(isNightlyDue(state('2026-10-03T23:00:00'), at('2026-10-04T09:00:00'))).toBe(true)
    // A "Back up now" at 01:00 does not cancel that night's run.
    expect(isNightlyDue(state('2026-10-04T01:00:00'), at('2026-10-04T03:45:00'))).toBe(true)
    expect(isNightlyDue({ settings: { nightly: false } }, at('2026-10-04T04:00:00'))).toBe(false)
  })

  it('records the run for the Settings line', async () => {
    const t = await setup()
    await connect(t)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: sampleDocument() }, t.ctx)
    await runCloudSync(t.vault, { fetchImpl: t.beta.fetch, now: () => new Date('2026-10-04T03:30:00') }, t.ctx)
    const { lastRun } = await readSyncState(t.vault, t.env, 'linux')
    expect(describeLastRun(lastRun, new Date('2026-10-04T08:00:00'))).toMatch(/^Last backup today .* · \d+ boards?$/)
  })
})

describe('describeLastRun', () => {
  it('reads like one quiet line', () => {
    const now = new Date('2026-10-04T08:00:00')
    expect(describeLastRun(null)).toBe('No backup yet.')
    const line = describeLastRun({ at: new Date('2026-10-04T03:30:00').toISOString(), created: 2, updated: 1, sideCopies: 1, errors: 0 }, now)
    expect(line).toMatch(/^Last backup today .* · 3 boards · 1 side copy$/)
    expect(describeLastRun({ at: now.toISOString(), errors: 1, firstError: 'Sign-in expired.' }, now)).toMatch(/nothing new\. Sign-in expired\.$/)
  })
})

describe('describeProgress', () => {
  it('names the board being sent and how far along the run is', () => {
    expect(describeProgress(null)).toBe('Checking what changed…')
    expect(describeProgress({ done: 2, total: 12, current: 'Kiln Firings' })).toBe('Backing up 3 of 12 · Kiln Firings')
    expect(describeProgress({ done: 12, total: 12, current: null })).toBe('Backing up 12 of 12')
    expect(progressFraction({ done: 6, total: 12 })).toBe(0.5)
    expect(progressFraction(null)).toBeGreaterThan(0)
  })
})
