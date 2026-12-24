/**
 * Real-browser proof for "Recovering when things go wrong" against a local
 * OpenAI-compatible mock model endpoint (127.0.0.1:0).
 *
 * Complements em-provider-error.spec.js (which stubs ctx.llm directly for 402)
 * and muse-edit-check.spec.js (which scripts SSE directly in window.fetch):
 * here every turn flows through the real browser panel, /api/muse/v2,
 * completeOpenAiCompatible, runAgentLoop, tool validation, and clientBridge.
 */
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard, saveCanvas } from '../../src/storage/store.js'
import { readTurnJournal } from '../../src/runtime/turn-journal.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

function startMockModelServer(handler) {
  let calls = 0
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      calls += 1
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      requests.push(body)
      handler({ call: calls, body, req, res })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        close: () => new Promise((done) => server.close(done)),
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

async function openRecoveryBoard(page, { mockHandler, shapes = [], serverOpts = {} }) {
  const t = await tempCtx()
  const mock = await startMockModelServer(mockHandler)
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Recovery check' }, t.ctx)
    if (shapes.length) {
      await saveCanvas(t.vault, {
        kind: 'project',
        id: board.id,
        title: 'Recovery check',
        expectedRev: board.rev ?? 1,
        snapshot: { shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) },
      }, t.ctx)
    }
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: {
        ...t.env,
        A6_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        A6_JEV_PREFLIGHT: '0',
        A6_NOD: '0',
        A6_PORT: '',
      },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      ...serverOpts,
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    await expect(page.getByTestId('em-input')).toBeEnabled({ timeout: 15_000 })
    return {
      t,
      mock,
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

test('model failures (401, 429, network drop) show plain-English guidance and panel recovers on next turn', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await openRecoveryBoard(page, {
    mockHandler({ call, res }) {
      if (call === 1) {
        replyJson(res, 401, { error: { message: 'Invalid API key (401 Unauthorized)' } })
        return
      }
      if (call === 2) {
        replyJson(res, 429, { error: { message: 'Rate limit exceeded (429 Too Many Requests)' } })
        return
      }
      if (call === 3) {
        res.destroy()
        return
      }
      replyJson(res, 200, assistantMessage('Back online and ready to help.'))
    },
  })

  try {
    // 1. 401 rejected key: actionable Settings guidance, no stack trace.
    const reply401 = await sendMessageAndWait(page, 'First try with bad key')
    await expect(reply401).toContainText('key was rejected')
    await expect(reply401).toContainText('Settings → Em')
    await expect(reply401).not.toContainText('completeOpenAiCompatible')

    // 2. 429 rate limit: plain-English rate-limit message.
    const reply429 = await sendMessageAndWait(page, 'Second try while rate limited')
    await expect(reply429).toContainText('rate-limited')
    await expect(reply429).toContainText('try again')
    await expect(reply429).not.toContainText('Error:')

    // 3. Network drop: plain-English unreachable message, no hang.
    const replyDrop = await sendMessageAndWait(page, 'Third try with dropped connection')
    await expect(replyDrop).toContainText("couldn't reach the model")
    await expect(replyDrop).toContainText('check your connection')

    // 4. Recovery: the very next message succeeds cleanly.
    const replyOk = await sendMessageAndWait(page, 'Fourth try once recovered')
    await expect(replyOk).toContainText('Back online and ready to help.')

    // Turn journal records the three failed model rounds as ok:false and the recovery as ok:true.
    const rows = await readTurnJournal(harness.t.vault, harness.t.ctx)
    expect(rows.slice(-4).map((row) => row.ok)).toEqual([false, false, false, true])
  } finally {
    await harness.cleanup()
  }
})

test('invalid tool arguments are rejected before paid work or board mutation, and Em recovers', async ({ page }) => {
  test.setTimeout(90_000)
  let searchCalls = 0
  const seedShapes = [
    { id: 'seed-note', type: 'note', x: 120, y: 120, w: 220, h: 160, props: { content: 'Keep untouched', color: 'yellow' } },
  ]
  const harness = await openRecoveryBoard(page, {
    shapes: seedShapes,
    serverOpts: {
      search: async () => {
        searchCalls += 1
        return { results: [] }
      },
    },
    mockHandler({ call, body, res }) {
      if (call === 1) {
        replyJson(res, 200, assistantMessage('', [
          {
            id: 'bad-search',
            type: 'function',
            function: { name: 'web_search', arguments: JSON.stringify({ query: '   ' }) },
          },
          {
            id: 'bad-board',
            type: 'function',
            function: { name: 'change_board', arguments: JSON.stringify({ changes: [{ op: 'create', type: 'note' }] }) },
          },
        ]))
        return
      }
      const toolResults = (body.messages || [])
        .filter((m) => m.role === 'tool')
        .map((m) => { try { return JSON.parse(m.content) } catch { return { raw: m.content } } })
      const sawSearchError = toolResults.some((r) => r.error === 'Validation failed' && r.errors?.includes('query must be a non-empty string'))
      const sawBoardError = toolResults.some((r) => r.code === 'invalid_changes' && r.confirmed === false && r.problems?.[0]?.problem?.includes('a new note needs "text"'))
      replyJson(res, 200, assistantMessage(
        sawSearchError && sawBoardError
          ? 'Both invalid tool calls were caught — nothing was searched or changed.'
          : `Missing expected validation feedback: ${JSON.stringify(toolResults)}`,
      ))
    },
  })

  try {
    const reply = await sendMessageAndWait(page, 'Look something up and add a note')
    await expect(reply).toContainText('Both invalid tool calls were caught — nothing was searched or changed.')

    // Paid web search was never invoked.
    expect(searchCalls).toBe(0)
    expect(harness.mock.requests).toHaveLength(2)

    // The existing board stayed completely untouched.
    const shapesAfter = await page.evaluate(() => Object.values(window.__canvasStore?.()?.shapes || {}))
    expect(shapesAfter).toHaveLength(1)
    expect(shapesAfter[0].id).toBe('seed-note')
    expect(shapesAfter[0].props?.content).toBe('Keep untouched')
  } finally {
    await harness.cleanup()
  }
})

test('unconfirmed board edit timeout tells Em it did not land and surfaces honest miss in the panel', async ({ page }) => {
  test.setTimeout(90_000)
  let sawTimeoutToolResult = false
  let sawBoardCheckLine = false
  let toolResultSnapshot = ''

  const harness = await openRecoveryBoard(page, {
    serverOpts: {
      emActionTimeoutMs: 250,
      emBatchTimeoutMs: 250,
    },
    mockHandler({ call, body, res }) {
      if (call === 1) {
        replyJson(res, 200, assistantMessage('', [
          {
            id: 'create-note-1',
            type: 'function',
            function: {
              name: 'change_board',
              arguments: JSON.stringify({ changes: [{ op: 'create', type: 'note', x: 180, y: 180, text: 'Budget deadline' }] }),
            },
          },
        ]))
        return
      }
      const messages = body.messages || []
      const toolText = messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n')
      const userText = messages.filter((m) => m.role === 'user').map((m) => String(m.content || '')).join('\n')
      toolResultSnapshot = toolText
      sawTimeoutToolResult = toolText.includes('"landed":false')
        && toolText.includes('"confirmed":false')
        && toolText.includes('timed out waiting for the board')
      sawBoardCheckLine = userText.includes('[Board check]')
        && userText.includes('0 of 1 edit landed')
        && userText.includes('timed out')
      replyJson(res, 200, assistantMessage(
        sawTimeoutToolResult && sawBoardCheckLine
          ? 'I could not confirm that the Budget deadline note landed because the board timed out.'
          : 'Done! I added the Budget deadline note to the board.',
      ))
    },
  })

  try {
    // Drop board action confirmations so clientBridge times out waiting for the board.
    await page.route('**/api/muse/action-result', (route) => route.abort('failed'))

    const reply = await sendMessageAndWait(page, 'Add a note that says Budget deadline')
    expect(sawTimeoutToolResult, `tool result: ${toolResultSnapshot}`).toBe(true)
    expect(sawBoardCheckLine).toBe(true)
    await expect(reply).toContainText('could not confirm')
    await expect(reply).toContainText('timed out')
    await expect(reply).not.toContainText('Done! I added')

    // The panel's trace also surfaces the real server-emitted board_check miss,
    // so the user never relies on Em's words alone.
    const missed = page.getByTestId('em-trace-missed')
    await expect(missed).toHaveCount(1)
    await expect(missed).toContainText("1 edit didn't land: timed out")
    await page.getByTestId('em-trace-toggle').click()
    await expect(page.getByTestId('em-trace-missed-step')).toContainText('Budget deadline')
    await expect(page.getByTestId('em-trace-missed-step')).toContainText('timed out')
  } finally {
    await harness.cleanup()
  }
})
