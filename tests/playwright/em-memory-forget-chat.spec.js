/**
 * Real-browser proof for `em-memory-transparent`:
 * asking Em in conversation to forget a saved memory invokes the real
 * `memory` tool (`action: "forget"`), removes the entry from
 * `memory/facts.jsonl` on disk in the vault, and reflects immediately in
 * Settings → Em → Memory and after a full page reload while leaving unrelated
 * memories intact.
 *
 * Runs against a real isolated local runtime (`startServer` on port 0) with a
 * local `127.0.0.1:0` mock model endpoint. Zero external network calls.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

function startMockModelServer(handler) {
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      handler({ body, req, res })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => {
          server.closeAllConnections?.()
          return new Promise((done) => server.close(done))
        },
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

function lastToolResult(messages = []) {
  const toolMsg = [...messages].reverse().find((m) => m.role === 'tool')
  if (!toolMsg) return null
  const text = Array.isArray(toolMsg.content)
    ? toolMsg.content.find((part) => part?.type === 'text')?.text || ''
    : String(toolMsg.content || '')
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function seedFact(page, baseUrl, content) {
  const res = await page.request.post(`${baseUrl}/api/memory`, {
    data: { kind: 'facts', record: { content, type: 'preference', source: 'explicit_tool' } },
  })
  expect(res.ok()).toBe(true)
  const body = await res.json()
  return body.item.id
}

async function sendEmTurn(page, text) {
  const assistantMessages = page.getByTestId('em-message-assistant')
  const beforeCount = await assistantMessages.count()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled({ timeout: 15_000 })
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => assistantMessages.count(), { timeout: 25_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 25_000 })
  await expect(input).toBeEnabled({ timeout: 15_000 })
  return assistantMessages.last()
}

test('asking Em in chat to forget a memory removes it from the vault and Settings → Em → Memory while keeping other memories', async ({ page }) => {
  test.setTimeout(90_000)
  const t = await tempCtx()
  let round = 0
  let observedToolResult = null

  const mock = await startMockModelServer(({ body, res }) => {
    round += 1
    if (round === 1) {
      replyJson(res, 200, assistantMessage('', [{
        id: 'mem-forget-1',
        type: 'function',
        function: {
          name: 'memory',
          arguments: JSON.stringify({ action: 'forget', query: 'team name' }),
        },
      }]))
      return
    }
    observedToolResult = lastToolResult(body.messages)
    const reply = observedToolResult?.removed === 1
      ? 'Done — I forgot that your team name is Falcon.'
      : `Could not forget memory: ${JSON.stringify(observedToolResult)}`
    replyJson(res, 200, assistantMessage(reply))
  })

  let started = null
  try {
    await initVault(t.vault, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Memory forget' }, t.ctx)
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
    })

    const baseUrl = `http://127.0.0.1:${started.port}`
    const forgottenFact = 'Team name is Falcon.'
    const keptFact = 'Prefers short answers, two sentences at most.'

    await seedFact(page, baseUrl, forgottenFact)
    await seedFact(page, baseUrl, keptFact)

    // Precondition: both facts live on disk in memory/facts.jsonl.
    const factsFile = join(t.vault, 'memory', 'facts.jsonl')
    const beforeDisk = await readFile(factsFile, 'utf8')
    expect(beforeDisk).toContain(forgottenFact)
    expect(beforeDisk).toContain(keptFact)

    // Open the board and ask Em in chat to forget the team name.
    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${baseUrl}/project/${board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__canvasStore === 'function', { timeout: 20_000 })

    await page.getByTestId('em-toggle').click()
    const reply = await sendEmTurn(page, 'Please forget my team name.')
    await expect(reply).toContainText('Done — I forgot that your team name is Falcon.')

    // Real tool path ran and returned removed: 1 for the exact matching fact.
    expect(observedToolResult).toMatchObject({
      removed: 1,
      items: [forgottenFact],
    })

    // Vault file on disk no longer holds the forgotten fact, while the unrelated fact remains.
    const afterDisk = await readFile(factsFile, 'utf8')
    expect(afterDisk).not.toContain('Falcon')
    expect(afterDisk).not.toContain('Team name')
    expect(afterDisk).toContain(keptFact)

    // API agrees with the vault file.
    const apiFacts = await page.request.get(`${baseUrl}/api/memory?kind=facts`).then((r) => r.json())
    expect(apiFacts.items.map((item) => item.content)).toEqual([keptFact])

    // Open Settings → Em → Memory in the modal: forgotten memory is gone, unrelated memory remains.
    await page.getByTestId('settings-toggle').click()
    const modal = page.getByTestId('settings-modal')
    await modal.getByRole('button', { name: 'Em', exact: true }).click()
    const modalSection = modal.getByTestId('settings-em-memory')
    await expect(modalSection).toBeVisible({ timeout: 10_000 })
    await expect(modalSection.getByTestId('settings-memory-item').filter({ hasText: forgottenFact })).toHaveCount(0)
    await expect(modalSection.getByTestId('settings-memory-item').filter({ hasText: keptFact })).toHaveCount(1)

    // Navigate directly to Settings → Em and do a full page reload to prove persistence.
    await page.goto(`${baseUrl}/settings/em`)
    await page.reload()
    const pageSection = page.getByTestId('settings-em-memory')
    await expect(pageSection).toBeVisible({ timeout: 15_000 })
    const items = pageSection.getByTestId('settings-memory-item')
    await expect(items.filter({ hasText: forgottenFact })).toHaveCount(0)
    await expect(items.filter({ hasText: keptFact })).toHaveCount(1)
  } finally {
    started?.server?.closeAllConnections?.()
    await started?.close()
    await mock.close()
    await rmTempRoot(t.root)
  }
})
