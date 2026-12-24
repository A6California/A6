import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { appDataPaths } from '../src/lib/paths.js'
import { buildStoreState } from '../src/runtime/store-state.js'
import {
  resolveApproval,
  summarizeBatch,
  summarizeOperations,
  withBulkApproval,
} from '../src/runtime/bulk-approval.js'
import {
  bugReportsPath,
  fileBugFollowUp,
  fileBugReport,
  followUpPath,
  INGEST_PATH,
  readBugReports,
  retryPendingBugReports,
} from '../src/sync/bug-reports.js'
import { finishConnect, startConnect } from '../src/sync/cloud-auth.js'
import {
  CHATGPT_MODELS_URL,
  CHATGPT_REVOKE_URL,
  CHATGPT_TOKEN_URL,
  chatGptSession,
  finishChatGptSignIn,
  signOutChatGpt,
  startChatGptSignIn,
} from '../src/runtime/byok/chatgpt-auth.js'
import { acceptCleanup, localCleanup } from '../src/runtime/dictation/cleanup.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  while (clean.length) await clean.pop()()
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeNotes(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i + 1}`,
    type: 'note',
    x: 100 + i * 220,
    y: 100,
    w: 200,
    h: 200,
    props: { content: `Idea ${i + 1}` },
  }))
}

function jwt(claims) {
  const header = Buffer.from('{"alg":"RS256"}').toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.sig`
}

function jsonResponse(status, body) {
  return { ok: status < 300, status, json: async () => body }
}

async function setupConnectedBugVault(fetchImpl) {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = 'https://beta.test'
  await initVault(t.vault, t.ctx)
  const { authorizeUrl } = await startConnect(
    t.vault,
    { redirectUri: 'http://127.0.0.1:7340/api/cloud/callback', fetchImpl },
    t.ctx,
  )
  await finishConnect(
    t.vault,
    { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl },
    t.ctx,
  )
  return t
}

describe('UX-163: bulk-approval failure gating, concurrent isolation, and config.id', () => {
  const updates = (ids) => ({
    operations: ids.map((id) => ({ actionType: 'update', params: { id, config: { color: 'red' } } })),
  })

  it('does not advance step.done when a batch returns confirmed: false, success: false, or errors without .error', async () => {
    const failures = [
      { confirmed: false, applied: 0, errors: ['timeout'] },
      { success: false, applied: 0 },
      { errors: ['partial failure'] },
    ]
    for (const failResult of failures) {
      const events = []
      const storeState = buildStoreState({ shapes: makeNotes(12) })
      let call = 0
      const bridge = {
        async applyCanvasBatch(batch) {
          call += 1
          return call === 1 ? failResult : { success: true, confirmed: true, applied: batch.operations.length }
        },
      }
      const toolCtx = { getStoreState: () => storeState }
      const execute = withBulkApproval(async (tc) => tc.write(toolCtx.clientBridge), {
        toolCtx,
        sseWriter: {
          write: (event) => {
            events.push(event)
            if (event.type === 'approval_request') queueMicrotask(() => resolveApproval(event.approvalId, false))
          },
        },
      })
      toolCtx.clientBridge = execute.guardBridge(bridge)

      await execute({ name: 'change_board', write: (b) => b.applyCanvasBatch(updates(['n1', 'n2', 'n3', 'n4', 'n5'])) })
      await execute({ name: 'change_board', write: (b) => b.applyCanvasBatch(updates(['n6', 'n7', 'n8', 'n9', 'n10'])) })
      expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(0)
    }
  })

  it('does not advance step.done when a single-shape tool returns success: false or confirmed: false without .error', async () => {
    for (const failResult of [{ success: false }, { confirmed: false }]) {
      const events = []
      let call = 0
      const execute = withBulkApproval(async () => {
        call += 1
        return call <= 5 ? failResult : { ok: true }
      }, {
        toolCtx: { getStoreState: () => buildStoreState({ shapes: makeNotes(12) }) },
        sseWriter: {
          write: (event) => {
            events.push(event)
            if (event.type === 'approval_request') queueMicrotask(() => resolveApproval(event.approvalId, false))
          },
        },
      })

      for (let i = 1; i <= 10; i += 1) {
        await execute({ name: 'update_shape', arguments: { id: `n${i}`, props: { x: 0 } } })
      }
      expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(0)
    }
  })

  it('isolates decline tracking across concurrent execute() calls', async () => {
    const events = []
    const callAEntered = deferred()
    const releaseCallB = deferred()
    let pendingApprovalId = null
    const storeState = buildStoreState({ shapes: makeNotes(12) })
    const bridge = {
      async applyCanvasBatch(batch) {
        await releaseCallB.promise
        return { success: true, confirmed: true, applied: batch.operations.length }
      },
    }
    const toolCtx = { getStoreState: () => storeState }
    const execute = withBulkApproval(async (tc) => tc.write(toolCtx.clientBridge), {
      toolCtx,
      sseWriter: {
        write: (event) => {
          events.push(event)
          if (event.type === 'approval_request') {
            pendingApprovalId = event.approvalId
            callAEntered.resolve()
          }
        },
      },
    })
    toolCtx.clientBridge = execute.guardBridge(bridge)

    const callA = execute({
      name: 'change_board',
      write: (b) => b.applyCanvasBatch(updates(makeNotes(10).map((n) => n.id))),
    })
    await callAEntered.promise

    const callB = execute({
      name: 'change_board',
      write: (b) => b.applyCanvasBatch(updates(['n1', 'n2'])),
    })

    resolveApproval(pendingApprovalId, false)
    const outA = await callA
    releaseCallB.resolve()
    const outB = await callB

    expect(outA).toMatchObject({ declined: true, applied: 0 })
    expect(outB).toMatchObject({ success: true, confirmed: true, applied: 2 })
    expect(outB.declined).toBeUndefined()
  })

  it('keeps Call A declined when concurrent Call B starts after Call A is declined', async () => {
    const events = []
    const callAApproval = deferred()
    const callAPaused = deferred()
    const releaseCallA = deferred()
    let approvalId = null
    const storeState = buildStoreState({ shapes: makeNotes(12) })
    const bridge = {
      async applyCanvasBatch(batch) {
        return { success: true, confirmed: true, applied: batch.operations.length }
      },
    }
    const toolCtx = { getStoreState: () => storeState }
    const execute = withBulkApproval(async (tc) => {
      const res = await tc.write(toolCtx.clientBridge)
      if (tc.pauseAfter) {
        callAPaused.resolve()
        await releaseCallA.promise
      }
      return res
    }, {
      toolCtx,
      sseWriter: {
        write: (event) => {
          events.push(event)
          if (event.type === 'approval_request') {
            approvalId = event.approvalId
            callAApproval.resolve()
          }
        },
      },
    })
    toolCtx.clientBridge = execute.guardBridge(bridge)

    const callA = execute({
      name: 'change_board',
      pauseAfter: true,
      write: async (b) => {
        await b.applyCanvasBatch(updates(makeNotes(10).map((n) => n.id)))
        return { ok: true, wrapped: true }
      },
    })
    await callAApproval.promise
    resolveApproval(approvalId, false)
    await callAPaused.promise

    const callB = await execute({
      name: 'change_board',
      write: (b) => b.applyCanvasBatch(updates(['n1'])),
    })
    releaseCallA.resolve()
    const outA = await callA

    expect(callB).toMatchObject({ success: true, confirmed: true, applied: 1 })
    expect(outA).toMatchObject({ declined: true, applied: 0 })
  })

  it('reads params.config.id for update operations in summarizeOperations and summarizeBatch', () => {
    const storeState = buildStoreState({ shapes: makeNotes(2) })
    const opsSummary = summarizeOperations(
      [
        { actionType: 'update', params: { config: { id: 'n1', color: 'blue' } } },
        { actionType: 'update', params: { config: { id: 'own-1', color: 'green' } } },
      ],
      storeState,
      { isOwn: (id) => id === 'own-1' },
    )
    expect(opsSummary.counts).toEqual({ create: 0, update: 1, move: 0, delete: 0 })
    expect(opsSummary.labels).toEqual(['Idea 1'])

    const batchSummary = summarizeBatch(
      {
        operations: [
          { actionType: 'create', params: { type: 'note', config: { id: 'new-1', content: 'Fresh' } } },
          { actionType: 'update', params: { config: { id: 'new-1', color: 'blue' } } },
        ],
      },
      storeState,
    )
    expect(batchSummary.total).toBe(0)
    expect(batchSummary.counts.create).toBe(1)
  })
})

describe('UX-164: bug-reports durable pending writes and serialized updates', () => {
  it('persists new pending report before HTTP finishes and retries abandoned reports after timeout', async () => {
    const hold = deferred()
    const started = deferred()
    const fetchImpl = async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/mcp/oauth/register') return jsonResponse(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return jsonResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) {
        started.resolve()
        await hold.promise
        return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-100', url: 'https://linear.app/a6/issue/A6-100' } })
      }
      return jsonResponse(404, {})
    }
    const t = await setupConnectedBugVault(fetchImpl)
    const createdAt = new Date('2026-12-20T10:00:00.000Z')
    const filing = fileBugReport(
      t.vault,
      { title: 'Crash mid-send', description: 'Quit while sending', severity: 'major' },
      { fetchImpl, now: createdAt },
      t.ctx,
    )
    await started.promise

    const onDisk = await readBugReports(t.vault, t.ctx)
    expect(onDisk).toHaveLength(1)
    expect(onDisk[0]).toMatchObject({ status: 'pending', reason: null, attempts: 0 })

    // Simulate a process that quit mid-send: retry picks up the abandoned entry after SEND_TIMEOUT_MS.
    const abandonedVault = await setupConnectedBugVault(async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/mcp/oauth/register') return jsonResponse(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return jsonResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-101', url: 'u' } })
      return jsonResponse(404, {})
    })
    const file = bugReportsPath(abandonedVault.vault, abandonedVault.env, abandonedVault.ctx.platform)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({
      reports: [{
        id: 'local-abandoned',
        hash: 'h-abandoned',
        createdAt: createdAt.toISOString(),
        status: 'pending',
        reason: null,
        attempts: 0,
        report: { title: 'Abandoned', description: 'Left pending' },
      }],
    }))
    const retryResult = await retryPendingBugReports(
      abandonedVault.vault,
      {
        fetchImpl: async (url) => {
          const path = new URL(url).pathname
          if (path === INGEST_PATH) return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-101', url: 'u' } })
          return jsonResponse(404, {})
        },
        now: new Date(createdAt.getTime() + 10 * 60 * 1000),
      },
      abandonedVault.ctx,
    )
    expect(retryResult).toEqual({ tried: 1, sent: 1 })
    expect((await readBugReports(abandonedVault.vault, abandonedVault.ctx))[0]).toMatchObject({ status: 'sent', issue: { identifier: 'A6-101' } })

    hold.resolve()
    const sent = await filing
    expect(sent).toMatchObject({ status: 'sent', issue: { identifier: 'A6-100' } })
  })

  it('preserves both entries when two concurrent fileBugReport calls finish out of order', async () => {
    const slowStarted = deferred()
    const releaseSlow = deferred()
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path === '/api/mcp/oauth/register') return jsonResponse(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return jsonResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) {
        const body = JSON.parse(init.body)
        if (body.report.title === 'Report A') {
          slowStarted.resolve()
          await releaseSlow.promise
          return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-201', url: 'u1' } })
        }
        return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-202', url: 'u2' } })
      }
      return jsonResponse(404, {})
    }
    const t = await setupConnectedBugVault(fetchImpl)

    const pA = fileBugReport(t.vault, { title: 'Report A', description: 'First slow' }, { fetchImpl }, t.ctx)
    await slowStarted.promise
    const resB = await fileBugReport(t.vault, { title: 'Report B', description: 'Second fast' }, { fetchImpl }, t.ctx)
    expect(resB.status).toBe('sent')

    releaseSlow.resolve()
    const resA = await pA
    expect(resA.status).toBe('sent')

    const saved = await readBugReports(t.vault, t.ctx)
    expect(saved.map((r) => [r.report.title, r.status])).toEqual([
      ['Report A', 'sent'],
      ['Report B', 'sent'],
    ])
  })

  it('keeps concurrent retryPendingBugReports, fileBugReport, and fileBugFollowUp writes intact', async () => {
    const retryStarted = deferred()
    const releaseRetry = deferred()
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path === '/api/mcp/oauth/register') return jsonResponse(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return jsonResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) {
        const body = JSON.parse(init.body)
        if (body.report.title === 'Report 1') {
          retryStarted.resolve()
          await releaseRetry.promise
          return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-301', url: 'u1' } })
        }
        return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-302', url: 'u2' } })
      }
      if (/^\/api\/bug-reports\/[^/]+\/comments$/.test(path)) {
        return jsonResponse(201, { ok: true, status: 'commented', comment: { id: 'c1', url: 'u#c1' } })
      }
      return jsonResponse(404, {})
    }
    const t = await setupConnectedBugVault(fetchImpl)
    const file = bugReportsPath(t.vault, t.env, t.ctx.platform)
    await mkdir(dirname(file), { recursive: true })
    const oldAt = new Date(Date.now() - 20 * 60 * 1000).toISOString()
    await writeFile(file, JSON.stringify({
      reports: [{
        id: 'local-r1',
        hash: 'h-r1',
        createdAt: oldAt,
        lastAttemptAt: oldAt,
        status: 'pending',
        reason: 'offline',
        attempts: 1,
        report: { title: 'Report 1', description: 'Original report' },
      }],
    }))

    const retryPromise = retryPendingBugReports(t.vault, { fetchImpl }, t.ctx)
    await retryStarted.promise

    const r2 = await fileBugReport(t.vault, { title: 'Report 2', description: 'Second report' }, { fetchImpl }, t.ctx)
    const fu = await fileBugFollowUp(t.vault, { ref: 'local-r1', text: 'Happens on stickies too' }, { fetchImpl }, t.ctx)
    expect(r2.status).toBe('sent')
    expect(fu.followUp).toMatchObject({ status: 'pending', reason: 'report_not_sent' })

    releaseRetry.resolve()
    const retried = await retryPromise
    // Retry delivers Report 1 and then sees the concurrently saved follow-up in the same pass.
    expect(retried).toEqual({ tried: 2, sent: 2 })

    const saved = await readBugReports(t.vault, t.ctx)
    expect(saved).toHaveLength(2)
    expect(saved.find((r) => r.id === 'local-r1')).toMatchObject({
      status: 'sent',
      issue: { identifier: 'A6-301' },
      followUps: [expect.objectContaining({ text: 'Happens on stickies too', status: 'sent' })],
    })
    expect(saved.find((r) => r.report.title === 'Report 2')).toMatchObject({ status: 'sent' })
  })

  it('persists concurrent fileBugFollowUp calls without losing either follow-up and removes the lock file', async () => {
    const fuAStarted = deferred()
    const releaseFuA = deferred()
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path === '/api/mcp/oauth/register') return jsonResponse(201, { client_id: 'client-1' })
      if (path === '/api/mcp/oauth/token') return jsonResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
      if (path === INGEST_PATH) {
        return jsonResponse(201, { ok: true, status: 'filed', issue: { identifier: 'A6-401', url: 'u' } })
      }
      if (path === followUpPath('local-fu-test') || /^\/api\/bug-reports\/[^/]+\/comments$/.test(path)) {
        const body = JSON.parse(init.body)
        if (body.comment === 'Follow-up A') {
          fuAStarted.resolve()
          await releaseFuA.promise
          return jsonResponse(201, { ok: true, status: 'commented', comment: { id: 'c1', url: 'u#c1' } })
        }
        return jsonResponse(201, { ok: true, status: 'commented', comment: { id: 'c2', url: 'u#c2' } })
      }
      return jsonResponse(404, {})
    }
    const t = await setupConnectedBugVault(fetchImpl)
    const report = await fileBugReport(t.vault, { title: 'Follow up host', description: 'Parent report' }, { fetchImpl }, t.ctx)

    const pA = fileBugFollowUp(t.vault, { ref: report.id, text: 'Follow-up A' }, { fetchImpl }, t.ctx)
    await fuAStarted.promise
    const resB = await fileBugFollowUp(t.vault, { ref: report.id, text: 'Follow-up B' }, { fetchImpl }, t.ctx)
    expect(resB.followUp.status).toBe('sent')

    const mid = await readBugReports(t.vault, t.ctx)
    expect(mid[0].followUps).toHaveLength(2)
    expect(mid[0].followUps.find((f) => f.text === 'Follow-up A').status).toBe('pending')

    releaseFuA.resolve()
    const resA = await pA
    expect(resA.followUp.status).toBe('sent')

    const finalReports = await readBugReports(t.vault, t.ctx)
    expect(finalReports[0].followUps.map((f) => [f.text, f.status])).toEqual([
      ['Follow-up A', 'sent'],
      ['Follow-up B', 'sent'],
    ])
    expect(existsSync(`${bugReportsPath(t.vault, t.env, t.ctx.platform)}.lock`)).toBe(false)
  })
})

describe('UX-165: chatgpt-auth token durability, sign-out race, and strict 400/403 expiry', () => {
  async function setupChatGptStore(initial) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const file = join(dirname(appDataPaths(t.vault, t.env, t.ctx.platform).secrets), 'chatgpt.json')
    await mkdir(dirname(file), { recursive: true })
    if (initial) await writeFile(file, JSON.stringify(initial))
    return { t, file }
  }

  const baseStore = (overrides = {}) => ({
    hostId: 'urn:uuid:host-1',
    clientId: 'oaiapp_a6test',
    redirectUri: 'http://127.0.0.1:7340/api/muse/chatgpt/callback',
    account: { sub: 'user-1', email: 'person@example.com', name: '' },
    accessToken: 'at-old',
    refreshToken: 'rt-old',
    expiresAt: Date.now() - 1000,
    models: ['gpt-old'],
    ...overrides,
  })

  it('persists rotated tokens and releases lock before /v1/models finishes, and merges models afterward', async () => {
    const modelsStarted = deferred()
    const releaseModels = deferred()
    const chatGptFetch = async (url) => {
      if (String(url) === CHATGPT_TOKEN_URL) {
        return new Response(JSON.stringify({ access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 }), { status: 200 })
      }
      if (String(url) === CHATGPT_MODELS_URL) {
        modelsStarted.resolve()
        await releaseModels.promise
        return new Response(JSON.stringify({ data: [{ id: 'gpt-new' }] }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }
    const { t, file } = await setupChatGptStore(baseStore())
    const sessionPromise = chatGptSession(t.vault, { ...t.ctx, chatGptFetch })
    await modelsStarted.promise

    const storedMid = JSON.parse(await readFile(file, 'utf8'))
    expect(storedMid.accessToken).toBe('at-2')
    expect(storedMid.refreshToken).toBe('rt-2')
    expect(existsSync(`${file}.lock`)).toBe(false)

    releaseModels.resolve()
    const session = await sessionPromise
    expect(session).toMatchObject({ signedIn: true, accessToken: 'at-2', models: ['gpt-new'] })
    expect(JSON.parse(await readFile(file, 'utf8')).models).toEqual(['gpt-new'])
  })

  it('does not revive tokens if signed out while /v1/models is in flight after refresh', async () => {
    const modelsStarted = deferred()
    const releaseModels = deferred()
    const chatGptFetch = async (url) => {
      if (String(url) === CHATGPT_TOKEN_URL) {
        return new Response(JSON.stringify({ access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 }), { status: 200 })
      }
      if (String(url) === CHATGPT_MODELS_URL) {
        modelsStarted.resolve()
        await releaseModels.promise
        return new Response(JSON.stringify({ data: [{ id: 'gpt-new' }] }), { status: 200 })
      }
      if (String(url) === CHATGPT_REVOKE_URL) return new Response('{}', { status: 200 })
      return new Response('{}', { status: 404 })
    }
    const { t, file } = await setupChatGptStore(baseStore())
    const sessionPromise = chatGptSession(t.vault, { ...t.ctx, chatGptFetch })
    await modelsStarted.promise

    await signOutChatGpt(t.vault, { ...t.ctx, chatGptFetch })
    releaseModels.resolve()
    await sessionPromise

    const stored = JSON.parse(await readFile(file, 'utf8'))
    expect(stored.refreshToken).toBeUndefined()
    expect(stored.accessToken).toBeUndefined()
  })

  it('rejects HTTP 200 refresh missing access_token while preserving any rotated refresh_token', async () => {
    let modelCalls = 0
    const emptyCtx = await setupChatGptStore(baseStore())
    const emptyFetch = async (url) => {
      if (String(url) === CHATGPT_MODELS_URL) modelCalls += 1
      return new Response(JSON.stringify({}), { status: 200 })
    }
    const emptyRes = await chatGptSession(emptyCtx.t.vault, { ...emptyCtx.t.ctx, chatGptFetch: emptyFetch })
    expect(emptyRes).toMatchObject({ signedIn: true, accessToken: '', problem: 'offline' })
    expect(JSON.parse(await readFile(emptyCtx.file, 'utf8')).refreshToken).toBe('rt-old')
    expect(JSON.parse(await readFile(emptyCtx.file, 'utf8')).accessToken).toBe('at-old')
    expect(modelCalls).toBe(0)

    const rotatedCtx = await setupChatGptStore(baseStore())
    const rotatedFetch = async (url) => {
      if (String(url) === CHATGPT_MODELS_URL) modelCalls += 1
      return new Response(JSON.stringify({ refresh_token: 'rt-rotated-only' }), { status: 200 })
    }
    const rotatedRes = await chatGptSession(rotatedCtx.t.vault, { ...rotatedCtx.t.ctx, chatGptFetch: rotatedFetch })
    expect(rotatedRes).toMatchObject({ signedIn: true, accessToken: '', problem: 'offline' })
    const saved = JSON.parse(await readFile(rotatedCtx.file, 'utf8'))
    expect(saved.refreshToken).toBe('rt-rotated-only')
    expect(saved.accessToken).toBe('')
    expect(saved.expiresAt).toBe(0)
    expect(modelCalls).toBe(0)
  })

  it('does not overwrite concurrent sign-out during finishChatGptSignIn and respects store lock', async () => {
    const modelsStarted = deferred()
    const releaseModels = deferred()
    let nonce = ''
    const revoked = []
    const chatGptFetch = async (url, init = {}) => {
      if (String(url) === CHATGPT_TOKEN_URL) {
        return new Response(JSON.stringify({
          access_token: 'at-cb',
          refresh_token: 'rt-cb',
          expires_in: 3600,
          scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
          id_token: jwt({
            iss: 'https://auth.openai.com',
            aud: 'oaiapp_a6test',
            sub: 'user-1',
            email: 'person@example.com',
            nonce,
            exp: Math.floor(Date.now() / 1000) + 600,
          }),
        }), { status: 200 })
      }
      if (String(url) === CHATGPT_MODELS_URL) {
        modelsStarted.resolve()
        await releaseModels.promise
        return new Response(JSON.stringify({ data: [{ id: 'gpt-plan' }] }), { status: 200 })
      }
      if (String(url) === CHATGPT_REVOKE_URL) {
        revoked.push(Object.fromEntries(new URLSearchParams(init.body)))
        return new Response('{}', { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }

    const { t, file } = await setupChatGptStore(baseStore({ accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: Date.now() + 60_000 }))
    const started = await startChatGptSignIn(t.vault, { origin: 'http://127.0.0.1:7340' }, t.ctx)
    nonce = new URL(started.url).searchParams.get('nonce')

    const finishPromise = finishChatGptSignIn(
      t.vault,
      { state: started.state, code: 'code-1', client_id: 'oaiapp_a6test' },
      { ...t.ctx, chatGptFetch },
    )
    await modelsStarted.promise
    await signOutChatGpt(t.vault, { ...t.ctx, chatGptFetch })
    releaseModels.resolve()
    const finishResult = await finishPromise

    expect(finishResult.ok).toBe(false)
    expect(revoked.some((r) => r.token === 'rt-cb')).toBe(true)
    const afterSignOut = JSON.parse(await readFile(file, 'utf8'))
    expect(afterSignOut.refreshToken).toBeUndefined()
    expect(afterSignOut.accessToken).toBeUndefined()

    // Lock contention delays finishChatGptSignIn's write until released and preserves hostId.
    const locked = await setupChatGptStore({ hostId: 'urn:uuid:initial-host' })
    let lockedNonce = ''
    const lockFetch = async (url) => {
      if (String(url) === CHATGPT_TOKEN_URL) {
        return new Response(JSON.stringify({
          access_token: 'at-lock',
          refresh_token: 'rt-lock',
          expires_in: 3600,
          scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
          id_token: jwt({
            iss: 'https://auth.openai.com',
            aud: 'oaiapp_lock',
            sub: 'user-2',
            email: 'lock@example.com',
            nonce: lockedNonce,
            exp: Math.floor(Date.now() / 1000) + 600,
          }),
        }), { status: 200 })
      }
      if (String(url) === CHATGPT_MODELS_URL) return new Response(JSON.stringify({ data: [] }), { status: 200 })
      return new Response('{}', { status: 404 })
    }
    const lockStart = await startChatGptSignIn(locked.t.vault, { origin: 'http://127.0.0.1:7340' }, locked.t.ctx)
    lockedNonce = new URL(lockStart.url).searchParams.get('nonce')
    await writeFile(`${locked.file}.lock`, 'other-process')
    let finished = false
    const pendingFinish = finishChatGptSignIn(
      locked.t.vault,
      { state: lockStart.state, code: 'code-2', client_id: 'oaiapp_lock' },
      { ...locked.t.ctx, chatGptFetch: lockFetch },
    ).then((res) => {
      finished = true
      return res
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(finished).toBe(false)
    await writeFile(locked.file, JSON.stringify({ hostId: 'urn:uuid:updated-host' }))
    await rm(`${locked.file}.lock`)
    expect(await pendingFinish).toEqual({ ok: true, email: 'lock@example.com' })
    expect(JSON.parse(await readFile(locked.file, 'utf8')).hostId).toBe('urn:uuid:updated-host')
  })

  it('wipes refreshToken only on HTTP 401 or invalid_grant, not transient 400/403', async () => {
    const keepCases = [
      { status: 400, body: JSON.stringify({ error: 'temporarily_unavailable' }) },
      { status: 403, body: JSON.stringify({ error: 'access_denied' }) },
      { status: 403, body: '<html>forbidden</html>' },
    ]
    for (const c of keepCases) {
      const { t, file } = await setupChatGptStore(baseStore())
      const res = await chatGptSession(t.vault, {
        ...t.ctx,
        chatGptFetch: async () => new Response(c.body, { status: c.status }),
      })
      expect(res).toMatchObject({ signedIn: true, accessToken: '', problem: 'offline' })
      expect(JSON.parse(await readFile(file, 'utf8')).refreshToken).toBe('rt-old')
    }

    const wipeCases = [
      { status: 400, body: JSON.stringify({ error: 'invalid_grant' }) },
      { status: 403, body: JSON.stringify({ error: 'invalid_grant' }) },
      { status: 401, body: JSON.stringify({}) },
    ]
    for (const c of wipeCases) {
      const { t, file } = await setupChatGptStore(baseStore())
      const res = await chatGptSession(t.vault, {
        ...t.ctx,
        chatGptFetch: async () => new Response(c.body, { status: c.status }),
      })
      expect(res).toMatchObject({ signedIn: false, accessToken: '', problem: 'expired' })
      expect(JSON.parse(await readFile(file, 'utf8')).refreshToken).toBeUndefined()
    }
  })
})

describe('UX-166: dictation cleanup suspended hyphens and punctuated "No, wait" guard', () => {
  it('keeps suspended-hyphen prefixes before coordinating conjunctions and drops cut-offs/fillers', () => {
    const kept = [
      ['two- or three-week', 'Two- or three-week.'],
      ['pre- and post-launch', 'Pre- and post-launch.'],
      ['short- and long-term', 'Short- and long-term.'],
      ['neither pre- nor post-launch', 'Neither pre- nor post-launch.'],
      ['low- to mid-range', 'Low- to mid-range.'],
      ['short-, medium-, and long-term', 'Short-, medium-, and long-term.'],
    ]
    for (const [raw, expected] of kept) {
      expect(localCleanup(raw)).toBe(expected)
      expect(localCleanup(expected)).toBe(expected)
    }
    expect(localCleanup('we could, um, th- the thing is okay')).toBe('We could the thing is okay.')
    expect(localCleanup('um- or something')).toBe('Or something.')
  })

  it('accepts punctuated "No, wait" self-corrections while still rejecting real negation drops', () => {
    const accepted = [
      ["Let's meet on Tuesday. No, wait, Wednesday at noon.", "Let's meet on Wednesday at noon."],
      ['The budget is 400. No, wait, 500 dollars.', 'The budget is 500 dollars.'],
      ['We can ship on Thursday; no; wait, Friday instead.', 'We can ship on Friday instead.'],
      ['Please move it left—no—wait, right instead.', 'Please move it right instead.'],
      ['Please move it left, no- wait, right instead.', 'Please move it right instead.'],
    ]
    for (const [raw, cleaned] of accepted) {
      expect(acceptCleanup(raw, cleaned)).toEqual({ ok: true })
    }

    const rejected = [
      ['No, wait, we really should not ship Tuesday', 'We really should ship Tuesday.'],
      ['I said no. Wait until Monday morning at nine sharp please.', 'I said wait until Monday morning at nine sharp please.'],
      ['We use a no-wait queue for urgent background jobs every day.', 'We use a wait queue for urgent background jobs every day.'],
    ]
    for (const [raw, cleaned] of rejected) {
      expect(acceptCleanup(raw, cleaned)).toEqual({ ok: false, reason: 'changed-negation' })
    }
  })
})
