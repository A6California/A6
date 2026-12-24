import { expect, test } from '@playwright/test'

/**
 * The panel loads the saved thread from the vault asynchronously. A message
 * sent before that load lands must keep its streamed reply, and the older
 * history must still show up above it.
 */

const VAULT_THREAD = [
  { role: 'user', content: 'Older question from the vault' },
  { role: 'assistant', content: 'Older answer from the vault.' },
]

test('a send before the vault thread loads keeps the reply and the older history', async ({ page }) => {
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
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))

  let releaseLoad
  const loadGate = new Promise((resolve) => { releaseLoad = resolve })
  let loadRequested = false
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', async (route) => {
    loadRequested = true
    await loadGate
    await route.fulfill({ json: { messages: VAULT_THREAD } }).catch(() => {})
  })

  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (await page.getByTestId('em-panel').count() === 0) await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toBeEnabled()
  await expect.poll(() => loadRequested).toBe(true)

  const input = page.getByTestId('em-input')
  await input.fill('New question sent before the load')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  // The vault load resolves mid-turn, while the assistant row is still empty.
  releaseLoad()
  await expect(page.locator('[data-testid="em-message-user"]').first()).toContainText('Older question from the vault')

  await page.evaluate(() => {
    window.__emTurns[0].push({ type: 'content', content: 'Here is the streamed reply.' })
    window.__emTurns[0].push({ type: 'done' })
    window.__emTurns[0].end()
  })

  const users = page.locator('[data-testid="em-message-user"]')
  const replies = page.locator('[data-testid="em-message-assistant"]')
  await expect(users).toHaveCount(2)
  await expect(users.nth(0)).toContainText('Older question from the vault')
  await expect(users.nth(1)).toContainText('New question sent before the load')
  await expect(replies).toHaveCount(2)
  await expect(replies.nth(0)).toContainText('Older answer from the vault.')
  await expect(replies.nth(1)).toContainText('Here is the streamed reply.')
})
