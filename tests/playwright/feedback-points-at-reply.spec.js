/**
 * End-to-end browser proof for `trust-feedback-evolves-a6`:
 *   a) Thumbs-down on reply 2 of 3 emits a feedback report pointing at reply #2's
 *      turnId and traceId (not reply #3).
 *   b) Chat-filed bug report in turn 2 about Em's prior reply emits a report
 *      pointing at turn 1's turnId and traceId (not the filing turn 2).
 *
 * Uses a local in-process mock OpenAI-compatible model endpoint and local mock
 * A6 Beta ingest — no live API key, no hosted A6 traffic.
 */
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { closeDroppingSockets, startServer } from './helpers/ownServer.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { readTurnJournal } from '../../src/runtime/turn-journal.js'
import { finishConnect, startConnect } from '../../src/sync/cloud-auth.js'
import { INGEST_PATH } from '../../src/sync/bug-reports.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST_DIR = join(REPO, 'dist')
const BETA_ORIGIN = 'https://beta.test'
const REDIRECT_URI = 'http://127.0.0.1:7340/api/cloud/callback'

function startMockModelServer(handler) {
  let calls = 0
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      calls += 1
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      handler({ call: calls, body, req, res })
    })
  })
  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      resolveListen({
        port: server.address().port,
        close: () => closeDroppingSockets(server, () => new Promise((done) => server.close(done))),
      })
    })
  })
}

function replyJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function assistantMessage(content, toolCalls = undefined) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
    }],
  }
}

function createFakeBeta() {
  const beta = { ingest: [], traces: [] }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  beta.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/api/mcp/oauth/register') return json(201, { client_id: 'client-1' })
    if (path === '/api/mcp/oauth/token') {
      return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'boards:read boards:sync offline_access' })
    }
    if (path === INGEST_PATH) {
      beta.ingest.push(body)
      return json(201, { ok: true, status: 'filed', issue: { identifier: 'A6-901', url: 'https://linear.app/a6/issue/A6-901' } })
    }
    return json(404, {})
  }
  beta.traceFetch = async (url, init = {}) => {
    beta.traces.push({ url, body: init.body ? JSON.parse(init.body) : {} })
    return json(201, { ok: true })
  }
  return beta
}

async function setupHarness(page, { mockHandler, feedbackNoteWaitMs }) {
  const t = await tempCtx()
  const mock = await startMockModelServer(mockHandler)
  const beta = createFakeBeta()
  let started = null
  try {
    t.env.A6_BETA_ORIGIN = BETA_ORIGIN
    await initVault(t.vault, t.ctx)
    const { authorizeUrl } = await startConnect(t.vault, { redirectUri: REDIRECT_URI, fetchImpl: beta.fetch }, t.ctx)
    await finishConnect(t.vault, { code: 'c', state: new URL(authorizeUrl).searchParams.get('state'), fetchImpl: beta.fetch }, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Feedback target check' }, t.ctx)
    const staticRoot = existsSync(join(DIST_DIR, 'index.html')) ? DIST_DIR : undefined
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      ...(staticRoot ? { staticRoot } : {}),
      env: {
        ...t.env,
        A6_BETA_ORIGIN: BETA_ORIGIN,
        A6_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        A6_JEV_PREFLIGHT: '0',
        A6_NOD: '0',
        A6_PORT: '',
      },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      bugReportFetch: beta.fetch,
      traceFetch: beta.traceFetch,
      ...(feedbackNoteWaitMs ? { feedbackNoteWaitMs } : {}),
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })

    // Enable Beta tester mode via the local runtime settings API (Settings → Privacy is hidden in public A6).
    const baseUrl = `http://127.0.0.1:${started.port}`
    const enableRes = await page.request.post(`${baseUrl}/api/muse/keys`, { data: { betaTester: true } })
    expect(enableRes.ok()).toBe(true)
    await expect.poll(async () => (await page.request.get(`${baseUrl}/api/muse/status`).then((r) => r.json())).betaTester).toBe(true)

    await page.goto(`${baseUrl}/project/${board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    await expect(page.getByTestId('em-input')).toBeEnabled({ timeout: 15_000 })

    return {
      t,
      mock,
      beta,
      started,
      board,
      cleanup: async () => {
        await started?.close()
        await mock.close()
        await rmTempRoot(t.root)
      },
    }
  } catch (err) {
    await started?.close()
    await mock.close()
    await rmTempRoot(t.root)
    throw err
  }
}

async function sendMessageAndWait(page, text) {
  const assistantMessages = page.getByTestId('em-message-assistant')
  const beforeCount = await assistantMessages.count()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled({ timeout: 15_000 })
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => assistantMessages.count(), { timeout: 20_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 20_000 })
  await expect(input).toBeEnabled({ timeout: 15_000 })
  return assistantMessages.last()
}

test('thumbs-down on reply 2 of 3 emits a feedback report pointing at reply #2 turnId (not reply #3)', async ({ page }) => {
  test.setTimeout(90_000)
  const replies = [
    'Reply one: initial outline ready.',
    'Reply two: flowchart rendered with missing branch labels.',
    'Reply three: follow-up checklist ready.',
  ]
  const harness = await setupHarness(page, {
    mockHandler({ call, res }) {
      replyJson(res, 200, assistantMessage(replies[call - 1] || 'Extra reply.'))
    },
  })

  try {
    await sendMessageAndWait(page, 'Draft the outline')
    await sendMessageAndWait(page, 'Turn this into a mermaid flowchart')
    await sendMessageAndWait(page, 'Add a follow-up checklist')

    await expect(page.getByTestId('em-message-assistant')).toHaveCount(3)
    const turns = await readTurnJournal(harness.t.vault, harness.t.ctx)
    expect(turns).toHaveLength(3)
    const [turn1, turn2, turn3] = turns
    expect(new Set([turn1.turnId, turn2.turnId, turn3.turnId]).size).toBe(3)
    expect(new Set([turn1.traceId, turn2.traceId, turn3.traceId]).size).toBe(3)

    // Thumbs-down reply #2 (index 1) and submit a note so the beta-tester report files immediately.
    const secondReply = page.getByTestId('em-message-assistant').nth(1)
    await secondReply.hover()
    await secondReply.getByTestId('em-react-open').click()
    await secondReply.getByTestId('em-react-down').click()
    const noteBox = secondReply.getByTestId('em-down-note')
    await expect(noteBox).toBeVisible()
    await noteBox.getByTestId('em-down-note-input').fill('Branch labels were blank on reply two')
    await noteBox.getByTestId('em-down-note-send').click()
    await expect(noteBox).toHaveCount(0)

    await expect.poll(() => harness.beta.ingest.length, { timeout: 15_000 }).toBe(1)
    const { report } = harness.beta.ingest[0]
    expect(report.kind).toBe('feedback')
    expect(report.context.turnId).toBe(turn2.turnId)
    expect(report.context.turnId).not.toBe(turn3.turnId)
    expect(report.context.turnId).not.toBe(turn1.turnId)
    expect(report.context.langsmithRunId).toBe(turn2.traceId)
    expect(report.context.langsmithRunId).not.toBe(turn3.traceId)
    expect(report.description).toContain(`turn id: ${turn2.turnId}`)
    expect(report.description).toContain('Branch labels were blank on reply two')
  } finally {
    await harness.cleanup()
  }
})

test('taking a 👎 back before its note wait runs out cancels the report; a 👎 left on is filed without a note', async ({ page }) => {
  test.setTimeout(90_000)
  // Short note wait (3 minutes in the app) so both outcomes show in seconds.
  const WAIT_MS = 1500
  const replies = ['Reply one: outline ready.', 'Reply two: checklist ready.']
  const harness = await setupHarness(page, {
    feedbackNoteWaitMs: WAIT_MS,
    mockHandler({ call, res }) {
      replyJson(res, 200, assistantMessage(replies[call - 1] || 'Extra reply.'))
    },
  })

  try {
    await sendMessageAndWait(page, 'Draft the outline')
    await sendMessageAndWait(page, 'Add a checklist')
    const turns = await readTurnJournal(harness.t.vault, harness.t.ctx)
    expect(turns).toHaveLength(2)

    // Reply 1: 👎 with no note, then take it back by clicking your 👎.
    const first = page.getByTestId('em-message-assistant').nth(0)
    await first.hover()
    await first.getByTestId('em-react-open').click()
    await first.getByTestId('em-react-down').click()
    await expect(first.getByTestId('em-reaction-down')).toBeVisible()
    await first.getByTestId('em-reaction-down').click()
    await expect(first.getByTestId('em-reaction-down')).toHaveCount(0)

    // Reply 2: 👎 with no note, left on.
    const second = page.getByTestId('em-message-assistant').nth(1)
    await second.hover()
    await second.getByTestId('em-react-open').click()
    await second.getByTestId('em-react-down').click()
    await expect(second.getByTestId('em-reaction-down')).toBeVisible()

    // The one left on is filed once its wait runs out, without a note.
    await expect.poll(() => harness.beta.ingest.length, { timeout: 15_000 }).toBe(1)
    // Well past reply 1's wait too: still only the one report.
    await page.waitForTimeout(WAIT_MS * 2)
    expect(harness.beta.ingest).toHaveLength(1)
    const { report } = harness.beta.ingest[0]
    expect(report.kind).toBe('feedback')
    expect(report.context.turnId).toBe(turns[1].turnId)
    expect(report.description).toContain('without a note')
  } finally {
    await harness.cleanup()
  }
})

test('chat-filed bug report in turn 2 points at turn 1 reply/turnId (not the filing turn 2)', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await setupHarness(page, {
    mockHandler({ call, body, res }) {
      if (call === 1) {
        replyJson(res, 200, assistantMessage('Here is your mermaid flowchart on the board.'))
        return
      }
      if (call === 2) {
        replyJson(res, 200, assistantMessage('', [
          {
            id: 'rb-1',
            type: 'function',
            function: {
              name: 'report_bug',
              arguments: JSON.stringify({
                title: 'Mermaid branch labels blank',
                description: 'Your previous reply broke — the flowchart branch labels appeared blank.',
              }),
            },
          },
        ]))
        return
      }
      const toolResults = (body.messages || [])
        .filter((m) => m.role === 'tool')
        .map((m) => { try { return JSON.parse(typeof m.content === 'string' ? m.content : '') } catch { return {} } })
      const bugResult = toolResults.find((r) => typeof r.userMessage === 'string' && r.sentToA6Team !== undefined)
      replyJson(res, 200, assistantMessage(bugResult?.userMessage || 'Reported.'))
    },
  })

  try {
    const reply1 = await sendMessageAndWait(page, 'Turn this into a mermaid flowchart')
    await expect(reply1).toContainText('Here is your mermaid flowchart')

    const reply2 = await sendMessageAndWait(page, '#bug Your previous reply went wrong — the branch labels are blank, please report this')
    await expect(reply2).toContainText('A6-901')

    await expect.poll(() => harness.beta.ingest.length, { timeout: 15_000 }).toBe(1)
    const turns = await readTurnJournal(harness.t.vault, harness.t.ctx)
    expect(turns).toHaveLength(2)
    const [turn1, turn2] = turns
    expect(turn1.turnId).not.toBe(turn2.turnId)
    expect(turn1.traceId).not.toBe(turn2.traceId)

    const { report } = harness.beta.ingest[0]
    expect(report.context.turnId).toBe(turn1.turnId)
    expect(report.context.turnId).not.toBe(turn2.turnId)
    expect(report.context.langsmithRunId).toBe(turn1.traceId)
    expect(report.context.langsmithRunId).not.toBe(turn2.traceId)
  } finally {
    await harness.cleanup()
  }
})
