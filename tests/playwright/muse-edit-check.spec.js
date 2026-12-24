import { expect, test } from '@playwright/test'
import { join } from 'node:path'

/**
 * When one of Em's board edits does not land, the finished turn shows a quiet
 * "1 edit didn't land" line under the trace, from the loop's board_check
 * event, so the user is not relying on Em's words alone. Stream is scripted.
 */

const SHOTS = process.env.A6_PROOF_DIR || 'test-results'

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      const turn = {
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      }
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

const push = (page, event) => page.evaluate((e) => window.__emTurns.at(-1).push(e), event)

async function sendTurn(page, text, events) {
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBeGreaterThan(0)
  for (const event of events) await push(page, event)
  await push(page, { type: 'done', toolsUsed: [] })
  await page.evaluate(() => window.__emTurns.at(-1).end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
}

test('a turn where one edit did not land shows a quiet line under the trace', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()

  await sendTurn(page, 'Add a budget note and a timeline note', [
    { type: 'thinking', text: 'Adding shapes to the canvas.' },
    { type: 'action_request', actionType: 'create', params: { type: 'note', config: { content: 'Budget' } } },
    { type: 'action_request', actionType: 'create', params: { type: 'note', config: { content: 'Timeline' } } },
    { type: 'board_check', attempted: 2, landed: 1, missing: [{ text: '"Timeline" not added', reason: 'timed out' }] },
    { type: 'content', content: 'I added the budget note. The timeline note timed out, so it is not on the board yet.' },
  ])

  const missed = page.getByTestId('em-trace-missed')
  await expect(missed).toHaveCount(1)
  await expect(missed).toHaveText("1 edit didn't land: timed out")
  await page.getByTestId('em-panel').screenshot({ path: join(SHOTS, 'em-edit-check-folded.png') })
  await page.getByTestId('em-trace-toggle').click()
  await expect(page.getByTestId('em-trace-missed-step')).toHaveText('"Timeline" not added (timed out)')
  await page.getByTestId('em-panel').screenshot({ path: join(SHOTS, 'em-edit-check-expanded.png') })
})

test('no line when every edit landed, or when a retry landed the missing one', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()

  await sendTurn(page, 'Add a budget note', [
    { type: 'action_request', actionType: 'create', params: { type: 'note', config: { content: 'Budget' } } },
    { type: 'content', content: 'Added.' },
  ])
  await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

  await sendTurn(page, 'Add a timeline note', [
    { type: 'action_request', actionType: 'create', params: { type: 'note', config: { content: 'Timeline' } } },
    { type: 'board_check', attempted: 1, landed: 0, missing: [{ text: '"Timeline" not added', reason: 'timed out' }] },
    { type: 'action_request', actionType: 'create', params: { type: 'note', config: { content: 'Timeline' } } },
    { type: 'board_check', attempted: 1, landed: 1, missing: [] },
    { type: 'content', content: 'Added on the second try.' },
  ])
  await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)
})
