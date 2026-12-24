/**
 * End-to-end browser proof for the 7 promises under "Privacy and what leaves your Mac"
 * (docs/code-health/promises.json: mac-17, mac-19, wrong-10, wrong-11, wrong-12, wrong-13, wrong-14).
 *
 * Uses 100% local in-process 127.0.0.1:0 servers:
 *  - one local stub acting as both the configured OpenAI-compatible model provider
 *    (A6_BASE_URL) and the A6_BETA_ORIGIN telemetry/diagnostics/traces/backup sink;
 *  - one local foreign-origin page on localhost:0 opened in a real browser tab
 *    to verify cross-origin browser requests cannot mutate A6;
 *  - one isolated A6 runtime with its own temp vault and temp app-data.
 *
 * Nothing ever contacts hosted A6, OpenRouter, Vercel, Redis, or Blob.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { resetErrorJournal } from '../../src/lib/error-journal.js'
import { appDataPaths, canvasFile } from '../../src/lib/paths.js'
import { checkRedactedErrorReport } from '../../src/runtime/outbound-egress.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST_DIR = join(REPO, 'dist')

const SECRET_BOARD_TEXT = 'SECRET_BOARD_NOTE_KILN_42 private kiln schedule'
const SECRET_CHAT_BEFORE = 'SECRET_CHAT_MESSAGE_ALPHA_99 check my board'
const SECRET_CHAT_AFTER = 'SECRET_POST_OPTIN_CHAT_77 tell me a quick word'
const SECRET_EM_REPLY = 'SECRET_EM_REPLY_OMEGA_55 acknowledged'
const SECRET_API_KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef'
const SECRET_EMAIL = 'ava@private.example'

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return { raw }
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Local stub acting as both:
 *  - local OpenAI-compatible model provider (/v1/chat/completions)
 *  - A6_BETA_ORIGIN sink (/api/diagnostics/ingest, /api/traces/ingest, /api/sync/*, etc.)
 */
async function startStubProviderAndSink() {
  const modelCalls = []
  const sinkCalls = []

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const body = await readJson(req)

    if (url.pathname === '/v1/chat/completions') {
      modelCalls.push({ method: req.method, path: url.pathname, body })
      sendJson(res, 200, {
        id: `chatcmpl-local-${modelCalls.length}`,
        object: 'chat.completion',
        choices: [{
          index: 0,
          message: { role: 'assistant', content: SECRET_EM_REPLY },
          finish_reason: 'stop',
        }],
        usage: { prompt_tokens: 18, completion_tokens: 9, total_tokens: 27 },
      })
      return
    }

    sinkCalls.push({ method: req.method, path: url.pathname, headers: req.headers, body })

    if (url.pathname === '/api/diagnostics/ingest') {
      sendJson(res, 201, {
        success: true,
        turns: Array.isArray(body.turns) ? body.turns.length : 0,
        feedback: Array.isArray(body.feedback) ? body.feedback.length : 0,
        errors: Array.isArray(body.errors) ? body.errors.length : 0,
      })
      return
    }

    if (url.pathname === '/api/traces/ingest') {
      sendJson(res, 201, { success: true })
      return
    }

    sendJson(res, 200, { ok: true })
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
    origin: `http://127.0.0.1:${port}`,
    modelBaseUrl: `http://127.0.0.1:${port}/v1`,
    modelCalls,
    sinkCalls,
    close: () => new Promise((done, fail) => {
      server.closeAllConnections?.()
      server.close((err) => (err ? fail(err) : done()))
    }),
  }
}

/** Local "evil" web page served on localhost:<otherPort> to test real browser cross-origin blocks. */
async function startForeignSiteServer() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><title>Foreign Site</title></head><body><h1>Foreign Site</h1></body></html>')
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
    origin: `http://localhost:${port}`,
    close: () => new Promise((done, fail) => {
      server.closeAllConnections?.()
      server.close((err) => (err ? fail(err) : done()))
    }),
  }
}

function rawHttpRequest({ port, path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolveReq({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', rejectReq)
    if (body != null) req.write(body)
    req.end()
  })
}

async function readErrorsJsonl(vault, env, platform) {
  const file = appDataPaths(vault, env, platform).errors
  const raw = await readFile(file, 'utf8').catch(() => '')
  return raw.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
}

async function readTurnsJsonl(vault, env, platform) {
  const file = appDataPaths(vault, env, platform).turns
  const raw = await readFile(file, 'utf8').catch(() => '')
  return raw.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
}

async function readBoardShapes(vault, boardId) {
  const raw = await readFile(canvasFile(vault, 'project', boardId), 'utf8').catch(() => null)
  if (!raw) return null
  const doc = JSON.parse(raw)
  return doc.shapes || doc.snapshot?.shapes || {}
}

async function waitForCanvasReady(page) {
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function', null, { timeout: 15_000 })
}

async function sendEmMessage(page, text) {
  const input = page.getByTestId('em-input')
  if (!(await input.isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
    await expect(input).toBeVisible({ timeout: 15_000 })
  }
  const beforeCount = await page.getByTestId('em-message-assistant').count()
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => page.getByTestId('em-message-assistant').count(), { timeout: 25_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText(SECRET_EM_REPLY, { timeout: 25_000 })
}

test('Privacy and egress boundary: local-only bind, cross-origin block, zero default egress, redacted/deduped errors, and opt-in diagnostics', async ({ page, context }) => {
  test.setTimeout(120_000)
  resetErrorJournal()

  const stub = await startStubProviderAndSink()
  const foreignSite = await startForeignSiteServer()
  const t = await tempCtx()
  let runtime = null
  let foreignPage = null

  try {
    const env = {
      ...t.env,
      A6_BETA_ORIGIN: stub.origin,
      A6_BASE_URL: stub.modelBaseUrl,
      A6_DICTATION_ENGINE: 'fake',
      A6_JEV_PREFLIGHT: '0',
      A6_NOD: '0',
      A6_PORT: '',
    }
    delete env.OPENROUTER_API_KEY
    delete env.A6_OPENROUTER_API_KEY
    delete env.A6_LANGSMITH_API_KEY
    delete env.A6_BETA_TESTER
    delete env.A6_TRACE_DIR

    const ctx = { env, platform: t.ctx.platform }
    await initVault(t.vault, ctx)
    const board = await createProjectBoard(t.vault, { title: 'Private Kiln Plan' }, ctx)

    const staticRoot = existsSync(join(DIST_DIR, 'index.html')) ? DIST_DIR : ''
    runtime = await startServer(t.vault, {
      ...ctx,
      host: '127.0.0.1',
      port: 0,
      staticRoot,
      jobRunner: false,
    })
    const baseUrl = `http://127.0.0.1:${runtime.port}`

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })

    // ── 1. Nothing leaves by default (mac-17, wrong-11) ────────────────────
    // Open the board, add a private note, talk to Em (against the local model stub),
    // and trigger a browser error while "Help improve A6" and Beta tester mode are OFF.
    await page.goto(`${baseUrl}/project/${board.id}`)
    await waitForCanvasReady(page)

    await page.evaluate((noteText) => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'private-note-1',
        type: 'note',
        x: 140,
        y: 160,
        w: 260,
        h: 180,
        props: { content: noteText, variant: 'sticky', color: 'yellow' },
      })
    }, SECRET_BOARD_TEXT)

    await expect.poll(async () => {
      const shapes = await readBoardShapes(t.vault, board.id)
      return shapes?.['private-note-1']?.props?.content || null
    }, { timeout: 15_000 }).toBe(SECRET_BOARD_TEXT)

    await sendEmMessage(page, SECRET_CHAT_BEFORE)
    expect(stub.modelCalls).toHaveLength(1)
    expect(JSON.stringify(stub.modelCalls[0].body)).toContain(SECRET_CHAT_BEFORE)
    await expect.poll(async () => (await readTurnsJsonl(t.vault, env, ctx.platform)).length, { timeout: 10_000 }).toBe(1)

    // Trigger a real browser window error carrying private vault path, key, email, and board text.
    const dirtyMessage = `Board error at ${t.vault}/canvases/projects/${board.id}.json for ${SECRET_EMAIL} key ${SECRET_API_KEY} "${SECRET_BOARD_TEXT}"`
    await page.evaluate((msg) => {
      setTimeout(() => {
        const err = new TypeError(msg)
        err.stack = `TypeError: ${msg}\n    at BoardView (${location.origin}/assets/index-privacy.js:42:7)`
        throw err
      }, 0)
    }, dirtyMessage)

    await expect.poll(async () => (await readErrorsJsonl(t.vault, env, ctx.platform)).length, { timeout: 15_000 }).toBe(1)

    // Explicitly try diagnostics send-now and cloud sync-now while off/disconnected: nothing leaves.
    const offSend = await (await page.request.post(`${baseUrl}/api/diagnostics/send-now`, {
      headers: { 'content-type': 'application/json' },
      data: {},
    })).json()
    expect(offSend).toEqual({ sent: false, reason: 'off' })
    const offCloud = await (await page.request.post(`${baseUrl}/api/cloud/sync-now`, {
      headers: { 'content-type': 'application/json' },
      data: {},
    })).json()
    expect(offCloud.ok).toBe(false)

    // Zero requests reached A6_BETA_ORIGIN sink (zero diagnostics, zero traces, zero cloud backup).
    expect(stub.sinkCalls).toHaveLength(0)

    // Local error report on disk is redacted (wrong-11, wrong-12).
    const preOptInErrors = await readErrorsJsonl(t.vault, env, ctx.platform)
    expect(preOptInErrors).toHaveLength(1)
    expect(checkRedactedErrorReport(preOptInErrors[0], {
      vaultRoot: t.vault,
      home: t.root,
      secrets: [SECRET_API_KEY],
      emails: [SECRET_EMAIL],
      boardTexts: [SECRET_BOARD_TEXT],
    })).toEqual({ ok: true, leaks: [] })

    // ── 2. Local-only bind & cross-origin block (mac-19, wrong-10) ─────────
    expect(runtime.host).toBe('127.0.0.1')

    // DNS rebinding guard: foreign Host header is refused with 421.
    const rebind = await rawHttpRequest({
      port: runtime.port,
      path: '/api/canvas/list',
      method: 'GET',
      headers: { host: `attacker.example:${runtime.port}` },
    })
    expect(rebind.status).toBe(421)

    // Framing and sniffing protection on own host.
    const ownHealth = await rawHttpRequest({
      port: runtime.port,
      path: '/health',
      method: 'GET',
      headers: { host: `127.0.0.1:${runtime.port}` },
    })
    expect(ownHealth.status).toBe(200)
    expect(ownHealth.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(ownHealth.headers['content-security-policy']).toContain("frame-ancestors 'self'")

    // Direct cross-origin mutating requests with Origin: https://evil.example are 403'd.
    const crossOriginTargets = [
      { path: '/api/canvas/save', body: { canvasId: `project-${board.id}`, snapshot: { shapes: {} } } },
      { path: '/api/muse/v2', body: { canvasId: `project-${board.id}`, message: 'hijack' } },
      { path: '/api/dictation/model', body: {} },
      { path: '/api/diagnostics', body: { enabled: true } },
      { path: '/api/diagnostics/settings', body: { enabled: true } },
      { path: '/mcp', body: { jsonrpc: '2.0', id: 1, method: 'ping' } },
    ]
    for (const target of crossOriginTargets) {
      const blocked = await rawHttpRequest({
        port: runtime.port,
        path: target.path,
        method: 'POST',
        headers: {
          host: `127.0.0.1:${runtime.port}`,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify(target.body),
      })
      expect(blocked.status, `${target.path} with foreign Origin`).toBe(403)
    }

    // Sec-Fetch-Site: cross-site is also rejected even if Origin is absent.
    const secFetchBlocked = await rawHttpRequest({
      port: runtime.port,
      path: '/api/diagnostics/settings',
      method: 'POST',
      headers: {
        host: `127.0.0.1:${runtime.port}`,
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ enabled: true }),
    })
    expect(secFetchBlocked.status).toBe(403)

    // Real second browser tab on another website (localhost:<otherPort>) fires
    // simple no-cors cross-origin POSTs at A6's runtime.
    foreignPage = await context.newPage()
    await foreignPage.goto(foreignSite.origin)
    await foreignPage.evaluate(async ({ targetBase, canvasId }) => {
      await fetch(`${targetBase}/api/canvas/save`, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ canvasId, snapshot: { shapes: {} } }),
      }).catch(() => {})
      await fetch(`${targetBase}/api/diagnostics/settings`, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ enabled: true }),
      }).catch(() => {})
      await fetch(`${targetBase}/api/dictation/model`, {
        method: 'POST',
        mode: 'no-cors',
      }).catch(() => {})
      await fetch(`${targetBase}/mcp`, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }).catch(() => {})
    }, { targetBase: baseUrl, canvasId: `project-${board.id}` })
    await foreignPage.close()
    foreignPage = null

    // Verify board, diagnostics, and dictation model are completely unchanged.
    const shapesAfterAttack = await readBoardShapes(t.vault, board.id)
    expect(shapesAfterAttack?.['private-note-1']?.props?.content).toBe(SECRET_BOARD_TEXT)
    const diagAfterAttack = await (await page.request.get(`${baseUrl}/api/diagnostics/status`)).json()
    expect(diagAfterAttack.enabled).toBe(false)
    const dictAfterAttack = await (await page.request.get(`${baseUrl}/api/dictation/status`)).json()
    expect(dictAfterAttack.model.state).toBe('missing')

    // ── 3. Opt-in Diagnostics ("Help improve A6"): counts/timings only, redacted & deduped errors, stops when OFF (wrong-12, wrong-13, wrong-14) ──
    const preOptInDiag = await (await page.request.get(`${baseUrl}/api/diagnostics/status`)).json()
    expect(preOptInDiag.enabled).toBe(false)
    const preOptInEm = await (await page.request.get(`${baseUrl}/api/muse/status`)).json()
    expect(preOptInEm.betaTester).toBe(false)

    // Turn "Help improve A6" ON via local diagnostics settings API.
    const optInRes = await page.request.post(`${baseUrl}/api/diagnostics/settings`, {
      headers: { 'content-type': 'application/json' },
      data: { enabled: true },
    })
    expect(optInRes.status()).toBe(200)
    expect((await optInRes.json()).enabled).toBe(true)
    await expect.poll(async () => (await (await page.request.get(`${baseUrl}/api/diagnostics/status`)).json()).enabled).toBe(true)

    // Back to board: run one post-opt-in Em turn with private chat text.
    await page.goto(`${baseUrl}/project/${board.id}`)
    await waitForCanvasReady(page)
    await sendEmMessage(page, SECRET_CHAT_AFTER)
    expect(stub.modelCalls).toHaveLength(2)
    await expect.poll(async () => (await readTurnsJsonl(t.vault, env, ctx.platform)).length, { timeout: 10_000 }).toBe(2)

    // Post the exact same error 6 times in a burst from the app's own origin:
    // proves deduplication (wrong-13) and redaction (wrong-12) in both errors.jsonl and the sent report.
    const repeatedError = {
      name: 'RangeError',
      message: `Duplicate crash in ${t.vault}/canvases/projects/${board.id}.json for ${SECRET_EMAIL} with ${SECRET_API_KEY} "${SECRET_BOARD_TEXT}"`,
      stack: `RangeError: dup\n    at RenderCard (${baseUrl}/assets/index-dup.js:88:12)`,
      handled: false,
      breadcrumbs: [{ at: new Date().toISOString(), kind: 'click', label: 'native-toolbar-style' }],
    }
    await page.evaluate(async (report) => {
      for (let i = 0; i < 6; i += 1) {
        const res = await fetch('/api/diagnostics/error', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(report),
        })
        if (res.status !== 204) throw new Error(`Expected 204, got ${res.status}`)
      }
    }, repeatedError)

    // Only 1 new row was appended to errors.jsonl (total 2: 1 pre-opt-in + 1 deduped post-opt-in).
    await expect.poll(async () => (await readErrorsJsonl(t.vault, env, ctx.platform)).length, { timeout: 10_000 }).toBe(2)

    // Trigger diagnostics send-now via local API.
    const sendNowRes = await page.request.post(`${baseUrl}/api/diagnostics/send-now`, {
      headers: { 'content-type': 'application/json' },
      data: {},
    })
    expect(sendNowRes.status()).toBe(200)
    const sendNowJson = await sendNowRes.json()
    expect(sendNowJson.sent).toBe(true)

    // Sink received exactly 1 diagnostics ingest call (still 0 traces, 0 cloud pushes).
    expect(stub.sinkCalls).toHaveLength(1)
    expect(stub.sinkCalls[0].path).toBe('/api/diagnostics/ingest')
    const ingested = stub.sinkCalls[0].body

    // Contains post-opt-in turn timing/counts and exactly 1 deduped error (never pre-opt-in records).
    expect(ingested.turns).toHaveLength(1)
    expect(ingested.turns[0]).toMatchObject({ ok: true, surface: 'project' })
    expect(typeof ingested.turns[0].ms).toBe('number')
    expect(ingested.errors).toHaveLength(1)
    expect(ingested.errors[0].name).toBe('RangeError')

    // Zero private leaks anywhere in the entire diagnostics payload.
    const serializedIngest = JSON.stringify(ingested)
    for (const secret of [SECRET_BOARD_TEXT, SECRET_CHAT_BEFORE, SECRET_CHAT_AFTER, SECRET_EM_REPLY, SECRET_API_KEY, SECRET_EMAIL, t.vault, t.root, board.id]) {
      expect(serializedIngest).not.toContain(secret)
    }
    expect(checkRedactedErrorReport(ingested.errors[0], {
      vaultRoot: t.vault,
      home: t.root,
      secrets: [SECRET_API_KEY],
      emails: [SECRET_EMAIL],
      boardTexts: [SECRET_BOARD_TEXT],
    })).toEqual({ ok: true, leaks: [] })

    // Turn "Help improve A6" OFF via local API -> verify sending stops immediately.
    const optOutRes = await page.request.post(`${baseUrl}/api/diagnostics/settings`, {
      headers: { 'content-type': 'application/json' },
      data: { enabled: false },
    })
    expect(optOutRes.status()).toBe(200)
    expect((await optOutRes.json()).enabled).toBe(false)
    await expect.poll(async () => (await (await page.request.get(`${baseUrl}/api/diagnostics/status`)).json()).enabled).toBe(false)

    // Record another brand-new error after turning sharing OFF.
    await page.evaluate(async () => {
      await fetch('/api/diagnostics/error', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'ReferenceError',
          message: 'Post-opt-out error should stay local',
          stack: `ReferenceError: local\n    at AfterOff (${location.origin}/assets/index-off.js:12:3)`,
        }),
      })
    })
    await expect.poll(async () => (await readErrorsJsonl(t.vault, env, ctx.platform)).length, { timeout: 10_000 }).toBe(3)

    // Attempting send-now after turning OFF refuses immediately and sends nothing to the sink.
    const afterOff = await (await page.request.post(`${baseUrl}/api/diagnostics/send-now`, {
      headers: { 'content-type': 'application/json' },
      data: {},
    })).json()
    expect(afterOff).toEqual({ sent: false, reason: 'off' })
    expect(stub.sinkCalls).toHaveLength(1)
  } finally {
    if (foreignPage) await foreignPage.close().catch(() => {})
    if (runtime) await runtime.close().catch(() => {})
    await foreignSite.close().catch(() => {})
    await stub.close().catch(() => {})
    await rmTempRoot(t.root).catch(() => {})
  }
})
