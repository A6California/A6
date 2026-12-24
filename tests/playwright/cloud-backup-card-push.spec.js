/**
 * Card-by-card cloud backup (sync v2, PR #397) proven end to end in the browser.
 *
 * Stands up a 100% local in-process mock sync-v2 server on 127.0.0.1:0 and an
 * isolated A6 runtime pointed at it via A6_BETA_ORIGIN, so nothing ever talks
 * to hosted A6, Vercel, Redis, or Blob.
 *
 * Covers:
 * 1. Connecting via Settings -> Backup (OAuth PKCE + callback), flushing a
 *    waiting bug report, creating/editing/deleting real cards on a board,
 *    verifying incremental sync-v2 card pushes (put / patch / delete, no
 *    whole-board fallback), verifying unchanged runs send nothing, surfacing a
 *    server error in Settings -> Backup, and recovering cleanly on retry
 *    without reusing mutation IDs.
 * 2. Merging a concurrent server field edit with a browser move on the same
 *    card without creating a "(from Mac)" side copy, and falling back to
 *    whole-board push (/api/sync/push-board) when the server returns
 *    409 SYNC_V2_OFF.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { atomicWriteJson } from '../../src/lib/atomic-write.js'
import { canvasFile } from '../../src/lib/paths.js'
import { startServer } from './helpers/ownServer.js'
import { bugReportsPath } from '../../src/sync/bug-reports.js'
import { readCardState } from '../../src/sync/card-push.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

test.skip(true, 'Settings → Backup (hosted A6 Beta) is hidden in public A6 per A6-658 Decision 2.')

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST_DIR = join(REPO, 'dist')

function setPath(data, path, value) {
  const [head, sub] = path.split('.')
  if (sub === undefined) data[head] = value
  else data[head] = { ...(data[head] || {}), [sub]: value }
}

function unsetPath(data, path) {
  const [head, sub] = path.split('.')
  if (sub === undefined) delete data[head]
  else if (data[head]) {
    data[head] = { ...data[head] }
    delete data[head][sub]
  }
}

async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Local in-process stand-in for A6 Beta (OAuth PKCE, bug reports, whole-board
 * fallback, and sync v2 card-by-card push).
 */
async function startMockSyncServer() {
  const state = {
    v2: true,
    failNextCardPush: null,
    calls: [],
    boards: {},
    cards: {},
    bugReports: [],
    oauthChallenges: new Map(),
    nextTime: 1,
  }

  const ensureBoard = (cid) => (state.cards[cid] ||= { seq: 0, records: new Map(), lastMid: {} })

  function applyCardMutations(board, clientId, mutations) {
    const fresh = (mutations || []).filter((m) => m.mid > (board.lastMid[clientId] || 0))
    if (!fresh.length) return null
    board.seq += 1
    for (const m of fresh) {
      const key = `${m.kind}:${m.id}`
      const existing = board.records.get(key)
      if (m.op === 'delete') {
        if (existing && !existing.deleted) Object.assign(existing, { deleted: true, rev: board.seq })
        continue
      }
      if (m.op === 'restore') {
        board.records.set(key, {
          kind: m.kind,
          id: m.id,
          rev: board.seq,
          deleted: false,
          data: { ...(existing?.data || {}), ...(m.data || {}) },
        })
        continue
      }
      if (existing?.deleted) continue
      if (m.op === 'put') {
        board.records.set(key, { kind: m.kind, id: m.id, rev: board.seq, deleted: false, data: { ...m.data } })
        continue
      }
      if (!existing) continue
      const next = { ...existing.data }
      for (const [p, v] of Object.entries(m.set || {})) setPath(next, p, v)
      for (const p of m.unset || []) unsetPath(next, p)
      Object.assign(existing, { data: next, rev: board.seq })
    }
    const lastMid = fresh[fresh.length - 1].mid
    board.lastMid[clientId] = lastMid
    return lastMid
  }

  function handleOAuth(req, res, url, body) {
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      sendJson(res, 404, { error: 'Not found' })
      return true
    }
    if (req.method === 'POST' && url.pathname === '/api/mcp/oauth/register') {
      sendJson(res, 201, { client_id: 'mock-client-1', redirect_uris: body.redirect_uris })
      return true
    }
    if (req.method === 'GET' && url.pathname === '/api/mcp/oauth/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri')
      const stateParam = url.searchParams.get('state')
      const challenge = url.searchParams.get('code_challenge')
      const method = url.searchParams.get('code_challenge_method')
      const scope = url.searchParams.get('scope') || ''
      if (!redirectUri || !stateParam || method !== 'S256' || !scope.includes('boards:sync')) {
        sendJson(res, 400, { error: 'Invalid authorize params' })
        return true
      }
      const code = `mock-code-${state.oauthChallenges.size + 1}`
      state.oauthChallenges.set(code, challenge)
      const dest = new URL(redirectUri)
      dest.searchParams.set('code', code)
      dest.searchParams.set('state', stateParam)
      res.writeHead(302, { location: dest.toString() })
      res.end()
      return true
    }
    if (req.method === 'POST' && url.pathname === '/api/mcp/oauth/token') {
      if (body.grant_type === 'authorization_code') {
        const expected = state.oauthChallenges.get(body.code)
        const actual = createHash('sha256').update(String(body.code_verifier || '')).digest('base64url')
        if (!expected || expected !== actual) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verifier mismatch' })
          return true
        }
      }
      sendJson(res, 200, {
        access_token: 'mock-at-1',
        expires_in: 3600,
        refresh_token: 'mock-rt-1',
        scope: 'boards:read boards:sync offline_access',
      })
      return true
    }
    return false
  }

  function handleSyncRoute(res, pathname, body) {
    if (pathname === '/api/bug-reports/ingest') {
      state.bugReports.push(body)
      sendJson(res, 201, { status: 'created', issue: { identifier: 'A6-999', url: 'http://127.0.0.1/issues/A6-999' } })
      return true
    }
    if (pathname === '/api/sync/push-board') {
      const updatedAt = `t${state.nextTime++}`
      const existing = state.boards[body.canvasId]
      if (!existing || (body.baseUpdatedAt && body.baseUpdatedAt === existing.updatedAt)) {
        state.boards[body.canvasId] = { snapshot: body.snapshot, updatedAt }
        sendJson(res, 200, {
          success: true,
          status: existing ? 'updated' : 'created',
          canvasId: body.canvasId,
          updatedAt,
          listed: true,
        })
        return true
      }
      const side = `project-from-mac-${body.canvasId}`
      state.boards[side] = { snapshot: body.snapshot, updatedAt }
      sendJson(res, 200, { success: true, status: 'side-copy', canvasId: side, updatedAt, listed: true })
      return true
    }
    if (pathname === '/api/sync/push-cards') {
      if (!state.v2) {
        sendJson(res, 409, { error: 'Card sync is not on for this account', code: 'SYNC_V2_OFF' })
        return true
      }
      if (state.failNextCardPush && !state.failNextCardPush.afterApply) {
        const failure = state.failNextCardPush
        state.failNextCardPush = null
        sendJson(res, failure.status || 503, { error: failure.error || 'Sync v2 temporary outage' })
        return true
      }
      const board = ensureBoard(body.canvasId)
      const lastMutationId = applyCardMutations(board, body.clientId, body.mutations)
      if (state.failNextCardPush && state.failNextCardPush.afterApply) {
        const failure = state.failNextCardPush
        state.failNextCardPush = null
        sendJson(res, failure.status || 500, { error: failure.error || 'Answer lost after apply' })
        return true
      }
      const since = body.sinceSeq || 0
      const records = [...board.records.values()]
        .filter((r) => r.rev > since)
        .map((r) => (r.deleted
          ? { kind: r.kind, id: r.id, rev: r.rev, deleted: true }
          : { kind: r.kind, id: r.id, rev: r.rev, data: r.data }))
      sendJson(res, 200, {
        success: true,
        status: 'pushed',
        canvasId: body.canvasId,
        seq: board.seq,
        full: since === 0,
        records,
        lastMutationId,
        rejected: [],
        conflicts: 0,
        listed: true,
      })
      return true
    }
    return false
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const body = req.method === 'POST' ? await readJsonBody(req) : null
    state.calls.push({ method: req.method, path: url.pathname, body, auth: req.headers.authorization || null })

    if (handleOAuth(req, res, url, body)) return

    if (req.headers.authorization !== 'Bearer mock-at-1') {
      sendJson(res, 401, { error: 'Unauthorized' })
      return
    }
    if (handleSyncRoute(res, url.pathname, body)) return
    sendJson(res, 404, { error: 'Not found' })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const { port } = server.address()
  return {
    state,
    origin: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    pushes: (pathname) => state.calls.filter((c) => c.path === pathname),
    view: (cid) => {
      const out = {}
      for (const r of ensureBoard(cid).records.values()) {
        if (!r.deleted && r.kind === 'shape') out[r.id] = r.data
      }
      return out
    },
    record: (cid, kind, id) => ensureBoard(cid).records.get(`${kind}:${id}`) || null,
    webEdit: (cid, mutate) => {
      const board = ensureBoard(cid)
      board.seq += 1
      mutate(board.records, board.seq)
    },
    close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
  }
}

async function startIsolatedRuntime(mockOrigin) {
  const t = await tempCtx()
  const env = {
    ...t.env,
    A6_BETA_ORIGIN: mockOrigin,
    A6_CLOUD_BACKUP: '0',
    A6_DIAGNOSTICS: '0',
    A6_JEV_PREFLIGHT: '0',
    A6_NOD: '0',
    A6_PORT: '',
  }
  const ctx = { env, platform: t.ctx.platform }
  await initVault(t.vault, ctx)
  const staticRoot = existsSync(join(DIST_DIR, 'index.html')) ? DIST_DIR : ''
  const started = await startServer(t.vault, {
    ...ctx,
    host: '127.0.0.1',
    port: 0,
    staticRoot,
    jobRunner: false,
  })
  return {
    baseUrl: `http://127.0.0.1:${started.port}`,
    vault: t.vault,
    env,
    ctx,
    close: async () => {
      await started.close()
      await rmTempRoot(t.root)
    },
  }
}

async function waitForCanvasReady(page) {
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function', null, { timeout: 15_000 })
}

async function readBoardShapesFromVault(vault, boardId) {
  const raw = await readFile(canvasFile(vault, 'project', boardId), 'utf8').catch(() => null)
  if (!raw) return null
  const doc = JSON.parse(raw)
  return doc.shapes || doc.snapshot?.shapes || {}
}

async function connectViaSettingsUi(page, app, mockHost) {
  await page.goto(`${app.baseUrl}/settings/backup`)
  const connectBtn = page.getByTestId('cloud-connect')
  await expect(connectBtn).toBeVisible({ timeout: 15_000 })

  const popupPromise = page.context().waitForEvent('page')
  await connectBtn.click()
  const popup = await popupPromise
  await expect(popup.locator('h1')).toHaveText('Connected to A6 Beta', { timeout: 15_000 })
  await popup.close()

  await expect(page.getByText('Connected to A6 Beta')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(mockHost)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('cloud-sync-now')).toBeEnabled({ timeout: 15_000 })
  await expect(page.getByTestId('cloud-last-run')).toContainText('Last backup today', { timeout: 15_000 })
}

async function triggerBackupNow(page) {
  const syncBtn = page.getByTestId('cloud-sync-now')
  await expect(syncBtn).toBeEnabled({ timeout: 15_000 })
  const syncDone = page.waitForResponse(
    (res) => res.url().endsWith('/api/cloud/sync-now') && res.request().method() === 'POST',
    { timeout: 20_000 },
  )
  await syncBtn.click()
  const res = await syncDone
  expect(res.status()).toBe(200)
  await expect(syncBtn).toBeEnabled({ timeout: 15_000 })
  await expect(page.getByTestId('cloud-last-run')).toBeVisible({ timeout: 15_000 })
  return res.json()
}

test('card-by-card backup pushes real board edits, deletes, skips unchanged, surfaces errors, and recovers on retry', async ({ page }) => {
  test.setTimeout(120_000)
  const mock = await startMockSyncServer()
  const app = await startIsolatedRuntime(mock.origin)
  try {
    // Seed a waiting bug report to prove Connect flushes it and clears the UI note.
    const reportFile = bugReportsPath(app.vault, app.env, app.ctx.platform)
    await atomicWriteJson(reportFile, {
      reports: [{
        id: 'local-waiting-1',
        hash: 'h-waiting-1',
        createdAt: new Date().toISOString(),
        status: 'pending',
        reason: 'not_connected',
        attempts: 1,
        report: { title: 'Waiting report', description: 'Saved before connect' },
      }],
    }, { keepBak: false })

    // 1. Open Settings -> Backup, verify waiting report notice, then connect via real OAuth flow.
    await page.goto(`${app.baseUrl}/settings/backup`)
    await expect(page.getByTestId('cloud-waiting-reports')).toHaveText(
      '1 report for the A6 team is waiting on this Mac. Connect and A6 sends it.',
    )

    await connectViaSettingsUi(page, app, mock.host)

    await expect.poll(() => mock.state.bugReports.length, { timeout: 15_000 }).toBe(1)
    await expect(page.getByTestId('cloud-waiting-reports')).toHaveCount(0)
    const connectedStatus = await (await page.request.get(`${app.baseUrl}/api/cloud/status`)).json()
    expect(connectedStatus.connected).toBe(true)
    expect(connectedStatus.waitingReports).toBe(0)
    expect(connectedStatus.lastRun?.ok).toBe(true)

    // 2. Create two real cards on a project board in the browser and wait for them to save to the vault.
    const boardId = 'card-sync-e2e'
    const cloudId = `project-${boardId}`
    await page.goto(`${app.baseUrl}/project/${boardId}`)
    await waitForCanvasReady(page)

    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'card-alpha',
        type: 'note',
        x: 120,
        y: 140,
        w: 220,
        h: 180,
        props: { content: 'Alpha card from browser', variant: 'sticky', color: 'yellow' },
      })
      store.addShape({
        id: 'card-beta',
        type: 'note',
        x: 400,
        y: 140,
        w: 220,
        h: 180,
        props: { content: 'Beta card to remove', variant: 'sticky', color: 'blue' },
      })
    })

    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, boardId)
      return [shapes?.['card-alpha']?.props?.content, shapes?.['card-beta']?.props?.content]
    }, { timeout: 15_000 }).toEqual(['Alpha card from browser', 'Beta card to remove'])

    // 3. Back up via Settings -> Backup and verify sync v2 card pushes (no whole-board fallback).
    await page.goto(`${app.baseUrl}/settings/backup`)
    const firstRun = await triggerBackupNow(page)
    expect(firstRun.ok).toBe(true)
    expect(firstRun.lastRun.errors).toBe(0)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · 1 board$/)

    expect(mock.pushes('/api/sync/push-board')).toHaveLength(0)
    const cardPushesAfterCreate = mock.pushes('/api/sync/push-cards')
      .filter((c) => c.body?.canvasId === cloudId && Array.isArray(c.body?.mutations))
    expect(cardPushesAfterCreate.length).toBeGreaterThanOrEqual(1)
    expect(cardPushesAfterCreate.every((c) => c.auth === 'Bearer mock-at-1')).toBe(true)

    const initialMutations = cardPushesAfterCreate.flatMap((c) => c.body.mutations)
    expect(initialMutations).toEqual(expect.arrayContaining([
      expect.objectContaining({ op: 'put', kind: 'shape', id: 'card-alpha' }),
      expect.objectContaining({ op: 'put', kind: 'shape', id: 'card-beta' }),
    ]))
    expect(mock.view(cloudId)['card-alpha']).toMatchObject({
      x: 120,
      props: expect.objectContaining({ content: 'Alpha card from browser' }),
    })
    expect(mock.view(cloudId)['card-beta']).toMatchObject({
      x: 400,
      props: expect.objectContaining({ content: 'Beta card to remove' }),
    })

    // 4. Edit one card and delete the other in the browser, then verify incremental patch + delete.
    await page.goto(`${app.baseUrl}/project/${boardId}`)
    await waitForCanvasReady(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      const current = store.shapes['card-alpha']
      store.updateShape('card-alpha', {
        x: 260,
        props: { ...current.props, content: 'Alpha card updated' },
      })
      store.deleteShape('card-beta')
    })

    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, boardId)
      return {
        alphaX: shapes?.['card-alpha']?.x,
        alphaText: shapes?.['card-alpha']?.props?.content,
        hasBeta: Boolean(shapes?.['card-beta']),
      }
    }, { timeout: 15_000 }).toEqual({
      alphaX: 260,
      alphaText: 'Alpha card updated',
      hasBeta: false,
    })

    await page.goto(`${app.baseUrl}/settings/backup`)
    const pushesBeforeIncremental = mock.pushes('/api/sync/push-cards').length
    const incrementalRun = await triggerBackupNow(page)
    expect(incrementalRun.ok).toBe(true)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · 1 board$/)

    const incrementalPushes = mock.pushes('/api/sync/push-cards').slice(pushesBeforeIncremental)
    expect(incrementalPushes).toHaveLength(1)
    expect(incrementalPushes[0].body.canvasId).toBe(cloudId)
    expect(incrementalPushes[0].body.mutations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        op: 'patch',
        kind: 'shape',
        id: 'card-alpha',
        set: expect.objectContaining({ x: 260, 'props.content': 'Alpha card updated' }),
      }),
      expect.objectContaining({ op: 'delete', kind: 'shape', id: 'card-beta' }),
    ]))
    expect(mock.pushes('/api/sync/push-board')).toHaveLength(0)
    expect(Object.keys(mock.view(cloudId))).toEqual(['card-alpha'])
    expect(mock.view(cloudId)['card-alpha']).toMatchObject({
      x: 260,
      props: expect.objectContaining({ content: 'Alpha card updated' }),
    })
    expect(mock.record(cloudId, 'shape', 'card-beta')?.deleted).toBe(true)

    // 5. Unchanged board sends nothing.
    const pushesBeforeNoop = mock.pushes('/api/sync/push-cards').length
    const noopRun = await triggerBackupNow(page)
    expect(noopRun.ok).toBe(true)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · nothing new$/)
    expect(mock.pushes('/api/sync/push-cards')).toHaveLength(pushesBeforeNoop)

    // 6. Edit again, simulate a server 503 outage, verify error surfaces in UI, then recover cleanly on retry.
    await page.goto(`${app.baseUrl}/project/${boardId}`)
    await waitForCanvasReady(page)
    await page.evaluate(() => {
      const store = window.__canvasStore()
      const current = store.shapes['card-alpha']
      store.updateShape('card-alpha', {
        x: 340,
        props: { ...current.props, content: 'Alpha after outage' },
      })
    })

    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, boardId)
      return shapes?.['card-alpha']?.props?.content
    }, { timeout: 15_000 }).toBe('Alpha after outage')

    mock.state.failNextCardPush = { status: 503, error: 'Sync v2 temporary outage' }

    await page.goto(`${app.baseUrl}/settings/backup`)
    const failedRun = await triggerBackupNow(page)
    expect(failedRun.ok).toBe(false)
    expect(failedRun.lastRun.errors).toBe(1)
    expect(failedRun.lastRun.firstError).toContain('Sync v2 temporary outage')
    await expect(page.getByTestId('cloud-last-run')).toContainText('nothing new')
    await expect(page.getByTestId('cloud-last-run')).toContainText('Sync v2 temporary outage')

    const failedStatus = await (await page.request.get(`${app.baseUrl}/api/cloud/status`)).json()
    expect(failedStatus.lastRun.ok).toBe(false)
    expect(failedStatus.lastRun.errors).toBe(1)

    const failedPush = mock.pushes('/api/sync/push-cards').at(-1)
    const failedMid = failedPush.body.mutations.at(-1).mid
    expect(mock.view(cloudId)['card-alpha'].props.content).toBe('Alpha card updated')

    // Retry once server is healthy again — UI clears error and uses a fresh mutation ID.
    const recoveredRun = await triggerBackupNow(page)
    expect(recoveredRun.ok).toBe(true)
    expect(recoveredRun.lastRun.errors).toBe(0)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · 1 board$/)
    await expect(page.getByTestId('cloud-last-run')).not.toContainText('Sync v2 temporary outage')

    const retryPush = mock.pushes('/api/sync/push-cards').at(-1)
    const retryMid = retryPush.body.mutations[0].mid
    expect(retryMid).toBeGreaterThan(failedMid)
    expect(mock.view(cloudId)['card-alpha']).toMatchObject({
      x: 340,
      props: expect.objectContaining({ content: 'Alpha after outage' }),
    })

    const savedState = await readCardState(app.vault, cloudId, app.env, app.ctx.platform)
    expect(savedState?.nextMid).toBeGreaterThan(retryMid)
  } finally {
    await app.close()
    await mock.close()
  }
})

test('card-by-card sync merges concurrent web edits without a side copy and falls back on 409 SYNC_V2_OFF', async ({ page }) => {
  test.setTimeout(120_000)
  const mock = await startMockSyncServer()
  const app = await startIsolatedRuntime(mock.origin)
  try {
    await connectViaSettingsUi(page, app, mock.host)

    // 1. Create a board in the browser and back it up via card-by-card sync.
    const mergeBoardId = 'merge-field-e2e'
    const mergeCloudId = `project-${mergeBoardId}`
    await page.goto(`${app.baseUrl}/project/${mergeBoardId}`)
    await waitForCanvasReady(page)
    await page.evaluate(() => {
      window.__canvasStore().addShape({
        id: 'shared-card',
        type: 'note',
        x: 100,
        y: 120,
        w: 220,
        h: 180,
        props: { content: 'Original text', variant: 'sticky', color: 'yellow' },
      })
    })
    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, mergeBoardId)
      return shapes?.['shared-card']?.props?.content
    }, { timeout: 15_000 }).toBe('Original text')

    await page.goto(`${app.baseUrl}/settings/backup`)
    await triggerBackupNow(page)
    expect(mock.view(mergeCloudId)['shared-card']).toMatchObject({
      x: 100,
      props: expect.objectContaining({ content: 'Original text' }),
    })

    // 2. Concurrent web edit changes text; browser moves only x. Both must survive without a side copy.
    mock.webEdit(mergeCloudId, (records, seq) => {
      const rec = records.get('shape:shared-card')
      rec.data = { ...rec.data, props: { ...rec.data.props, content: 'Edited on the web' } }
      rec.rev = seq
    })

    await page.goto(`${app.baseUrl}/project/${mergeBoardId}`)
    await waitForCanvasReady(page)
    await page.evaluate(() => {
      window.__canvasStore().updateShape('shared-card', { x: 480 })
    })
    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, mergeBoardId)
      return shapes?.['shared-card']?.x
    }, { timeout: 15_000 }).toBe(480)

    await page.goto(`${app.baseUrl}/settings/backup`)
    const mergeRun = await triggerBackupNow(page)
    expect(mergeRun.ok).toBe(true)
    expect(mergeRun.lastRun.sideCopies).toBe(0)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · 1 board$/)
    await expect(page.getByTestId('cloud-last-run')).not.toContainText('side copy')

    expect(mock.pushes('/api/sync/push-board')).toHaveLength(0)
    expect(mock.view(mergeCloudId)['shared-card']).toMatchObject({
      x: 480,
      props: expect.objectContaining({ content: 'Edited on the web' }),
    })

    // 3. When the server returns 409 SYNC_V2_OFF, backup falls back cleanly to /api/sync/push-board.
    mock.state.v2 = false
    const fallbackBoardId = 'fallback-whole-e2e'
    const fallbackCloudId = `project-${fallbackBoardId}`
    await page.goto(`${app.baseUrl}/project/${fallbackBoardId}`)
    await waitForCanvasReady(page)
    await page.evaluate(() => {
      window.__canvasStore().addShape({
        id: 'fallback-card',
        type: 'note',
        x: 140,
        y: 160,
        w: 220,
        h: 180,
        props: { content: 'Whole board fallback', variant: 'sticky', color: 'green' },
      })
    })
    await expect.poll(async () => {
      const shapes = await readBoardShapesFromVault(app.vault, fallbackBoardId)
      return shapes?.['fallback-card']?.props?.content
    }, { timeout: 15_000 }).toBe('Whole board fallback')

    await page.goto(`${app.baseUrl}/settings/backup`)
    const fallbackRun = await triggerBackupNow(page)
    expect(fallbackRun.ok).toBe(true)
    expect(fallbackRun.lastRun.created).toBe(1)
    await expect(page.getByTestId('cloud-last-run')).toHaveText(/^Last backup today .* · 1 board$/)

    const boardPushes = mock.pushes('/api/sync/push-board')
    expect(boardPushes).toHaveLength(1)
    expect(boardPushes[0].body.canvasId).toBe(fallbackCloudId)
    expect(mock.state.boards[fallbackCloudId].snapshot.shapes['fallback-card'].props.content).toBe('Whole board fallback')
  } finally {
    await app.close()
    await mock.close()
  }
})
