import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Dual-lane Em conversation: while a long board task runs in the background
 * (with or without a task checklist), the person can keep talking freely about
 * an unrelated topic, get an immediate reply, and see the running work stay
 * visible in the top bar before landing cleanly at the bottom.
 */

async function scriptDualLaneEm(page) {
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
        body: JSON.parse(init.body || '{}'),
        aborted: false,
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      }
      init.signal?.addEventListener('abort', () => {
        turn.aborted = true
        try { controller.error(new DOMException('Aborted', 'AbortError')) } catch { /* closed */ }
      })
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route('**/api/muse/stop', (route) => route.fulfill({ json: { stopped: true, task: null } }))
}

const push = (page, index, event) => page.evaluate(([i, e]) => window.__emTurns[i].push(e), [index, event])
const end = (page, index) => page.evaluate((i) => window.__emTurns[i].end(), index)
const turnCount = (page) => page.evaluate(() => window.__emTurns.length)

test('chat freely on an unrelated topic while long work runs without a checklist, then land cleanly', async ({ page }) => {
  await scriptDualLaneEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()

  // Start long work on the board (no manage_task checklist created yet).
  await input.fill('Build a visual timeline of Nordic design')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'thinking', text: 'Gathering timeline milestones', state: 'working' })

  // Ask an unrelated question immediately while work runs.
  await input.fill('By the way, what is the difference between tracking and kerning?')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  expect(await page.evaluate(() => window.__emTurns[1].body.lane)).toBe('chat')

  // The top running bar appears cleanly for the detached background work with live activity + Stop.
  const bar = page.getByTestId('em-task')
  await expect(bar).toBeVisible()
  await expect(bar).toHaveAttribute('data-state', 'running')
  await expect(page.getByTestId('em-task-title')).toContainText('Build a visual timeline of Nordic design')
  await expect(page.getByTestId('em-task-meta')).toHaveText('Gathering timeline milestones')
  await expect(page.getByTestId('em-task-stop')).toBeVisible()

  // Chat-lane reply arrives right away while work keeps running.
  await push(page, 1, {
    type: 'content',
    content: 'Kerning adjusts the space between a single pair of letters; tracking adjusts spacing evenly across a whole word or line.',
  })
  await push(page, 1, { type: 'done', toolsUsed: [] })
  await end(page, 1)

  await expect(page.getByTestId('em-message-assistant')).toHaveCount(1)
  await expect(page.getByTestId('em-message-assistant').first()).toContainText('across a whole word or line.')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-dual-lane-mid-chat.png') })

  // Background work continues updating its live activity in the top bar, then finishes cleanly below.
  await push(page, 0, { type: 'thinking', text: 'Placing timeline cards', state: 'working' })
  await expect(page.getByTestId('em-task-meta')).toHaveText('Placing timeline cards')

  await push(page, 0, { type: 'content', content: 'Placed the 1950–2020 Nordic design timeline on the board.' })
  await push(page, 0, { type: 'done', toolsUsed: ['change_board'] })
  await end(page, 0)

  await expect(page.getByTestId('em-task')).toHaveCount(0)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByTestId('em-work-finished')).toContainText('Build a visual timeline')
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(2)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Placed the 1950–2020 Nordic design timeline')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-dual-lane-finished.png') })
})

test('a finished concurrent chat reply settles cleanly and never turns back into a live work bubble', async ({ page }) => {
  await scriptDualLaneEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()

  await input.fill('Make a double diamond graphic')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'thinking', text: 'Working on the board', state: 'working' })

  await input.fill('for color, apply it to the Mermaid diagram instead')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  await push(page, 1, { type: 'thinking', text: 'Updating the running work.', state: 'working' })
  await push(page, 1, { type: 'content', content: 'Got it — passed that along to the running work.' })
  await push(page, 1, { type: 'done', toolsUsed: ['manage_running_work'] })
  await end(page, 1)

  const chatReply = page.getByTestId('em-message-assistant').first()
  await expect(chatReply).toContainText('Got it — passed that along to the running work.')
  // While work is still running in the top bar, the finished chat reply stays settled (collapsed trace, no live spinner/timer).
  await expect(page.getByTestId('em-task')).toBeVisible()
  await expect(chatReply.getByTestId('em-trace-toggle')).toBeVisible()
  await expect(chatReply.getByTestId('em-trace-live-line')).toHaveCount(0)

  await push(page, 0, { type: 'content', content: 'Updated the Mermaid colors.' })
  await push(page, 0, { type: 'done', toolsUsed: ['change_board'] })
  await end(page, 0)
  await expect(page.getByTestId('em-task')).toHaveCount(0)
})
