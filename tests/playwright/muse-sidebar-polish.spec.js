import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Three small things ported from hosted beta's Em sidebar:
 *  1. Em's flower fading right after send, before the first event (no words);
 *  2. an elapsed timer on the live line and on the folded summary;
 *  3. a quiet copy button under each message.
 * The Em stream is scripted in the page; the clipboard is stubbed.
 */

const PROOF = process.env.A6_SIDEBAR_PROOF || 'after'

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.__copied = []
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (text) => { window.__copied.push(text); return Promise.resolve() } },
      })
    } catch { /* ignore */ }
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

const push = (page, event) => page.evaluate((e) => window.__emTurns[0].push(e), event)

const REPLY = 'Added three notes and lined them up under the heading.'

test('pulse before the first event, live timer, timed summary, copy reply', async ({ page }) => {
  await scriptEm(page)
  // Let the panel's vault catch-up land first so it cannot race the send.
  const vaultLoaded = page.waitForResponse((r) => r.url().includes('/api/muse/surface-conversation'))
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await vaultLoaded
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('Put three notes on the board and tidy them up')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  const panel = page.getByTestId('em-panel')
  const lines = page.getByTestId('em-trace-live-line')

  // 1. No blank gap: Em's flower fades before any event arrives, without words.
  if (PROOF === 'after') {
    await expect(lines).toHaveCount(1)
    await expect(lines.first()).toHaveText('')
    await expect(lines.first().getByTestId('em-signal')).toHaveCount(1)
  }
  await panel.screenshot({ path: proofPath(`em-sidebar-pulse-${PROOF}.png`) })

  // 2. The live line carries a ticking timer.
  await push(page, { type: 'thinking', text: 'Adding shapes to the canvas.' })
  await push(page, { type: 'action_request', actionType: 'create_shape', params: { type: 'note' } })
  await push(page, { type: 'thinking', text: 'Checking the layout.' })
  await expect(lines.last()).toContainText('Checking the layout')
  if (PROOF === 'after') {
    await expect(page.getByTestId('em-signal')).toHaveCount(1)
    const elapsed = lines.last().getByTestId('em-trace-elapsed')
    await expect(elapsed).toHaveText(/^· \d+s$/, { timeout: 5_000 })
    const first = Number((await elapsed.textContent()).match(/\d+/)[0])
    await expect.poll(async () => Number((await elapsed.textContent()).match(/\d+/)[0]), { timeout: 5_000 })
      .toBeGreaterThan(first)
  } else {
    await page.waitForTimeout(2_500)
  }
  await panel.screenshot({ path: proofPath(`em-sidebar-live-${PROOF}.png`) })

  await push(page, { type: 'content', content: REPLY })
  // Em's own words take over from the flower.
  if (PROOF === 'after') await expect(page.getByTestId('em-signal')).toHaveCount(0)
  await push(page, { type: 'done', toolsUsed: [] })
  await page.evaluate(() => window.__emTurns[0].end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)

  // 3. The folded summary keeps the turn's duration.
  const toggle = page.getByTestId('em-trace-toggle')
  await expect(toggle).toContainText('Checking the layout')
  if (PROOF === 'after') {
    await expect(toggle).toContainText('3 steps')
    await expect(toggle.getByTestId('em-trace-duration')).toHaveText(/^\d+s$/)
  }
  await panel.screenshot({ path: proofPath(`em-sidebar-done-${PROOF}.png`) })
  if (PROOF === 'before') return

  // 4. Copy sits quietly in the reply's hover row and copies its text.
  const reply = page.getByTestId('em-message-assistant').last()
  const copy = reply.getByTestId('em-copy-reply')
  const row = reply.getByTestId('em-message-actions')
  await expect(copy).toHaveCount(1)
  await page.mouse.move(0, 0)
  await expect(row).toHaveCSS('opacity', '0')
  await reply.hover()
  await expect(row).toHaveCSS('opacity', '1')
  await panel.screenshot({ path: proofPath('em-sidebar-copy-hover-after.png') })
  await copy.click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toEqual([REPLY])
  await expect(copy).toContainText('Copied')
  await expect(copy).toHaveAttribute('aria-label', 'Copied')
  await panel.screenshot({ path: proofPath('em-sidebar-copied-after.png') })
  await expect(copy).not.toContainText('Copied', { timeout: 4_000 })

  // Every message gets one: your message and Em's reply.
  await expect(page.getByTestId('em-copy-reply')).toHaveCount(2)

  // Reopened chats keep the time (it is saved with the local conversation).
  await page.reload()
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (!(await page.getByTestId('em-panel').isVisible())) await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-trace-toggle').getByTestId('em-trace-duration')).toHaveText(/^\d+s$/)
})
