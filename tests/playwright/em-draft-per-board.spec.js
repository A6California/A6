import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Unsent text in Em's composer stays with its own board: it waits while you
 * look at another board, comes back when you return, never follows you, and
 * goes away once sent.
 */

// A6_DRAFT_PROOF=before runs only up to the return, to picture the old behavior.
const PROOF = process.env.A6_DRAFT_PROOF || 'after'

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    window.__emSends = 0
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      window.__emSends += 1
      return Promise.resolve(new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

// In-app navigation, like clicking a board in the sidebar.
const goInApp = (page, path) => page.evaluate((p) => {
  window.history.pushState({}, '', p)
  window.dispatchEvent(new PopStateEvent('popstate'))
}, path)

test('a half-written message waits on its own board', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill('Half a thought about the poster')
  const panel = page.getByTestId('em-panel')
  if (PROOF === 'after') await panel.screenshot({ path: proofPath('em-draft-typed.png') })

  await goInApp(page, '/canvas/2026-10-01')
  await expect(page).toHaveURL(/canvas\/2026-10-01/)
  await expect(page.getByTestId('em-input')).toHaveValue('')
  if (PROOF === 'after') await panel.screenshot({ path: proofPath('em-draft-other-board.png') })
  await page.getByTestId('em-input').fill('Something for this day')

  await goInApp(page, '/home')
  await expect(page).toHaveURL(/\/home/)
  await page.waitForTimeout(300)
  await panel.screenshot({ path: proofPath(`em-draft-returned-${PROOF}.png`) })
  if (PROOF === 'before') return
  await expect(page.getByTestId('em-input')).toHaveValue('Half a thought about the poster')

  // Survives a reload too.
  await page.reload()
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (!(await page.getByTestId('em-input').isVisible())) await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toHaveValue('Half a thought about the poster')

  // Sending clears it for good.
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emSends)).toBe(1)
  await expect(page.getByTestId('em-input')).toHaveValue('')
  await goInApp(page, '/canvas/2026-10-01')
  await expect(page.getByTestId('em-input')).toHaveValue('Something for this day')
  await goInApp(page, '/home')
  await expect(page.getByTestId('em-input')).toHaveValue('')
})
