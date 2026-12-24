/**
 * Em sidebar sticky auto-scroll proof.
 *
 * Keeps the bottom of the thread in view while sending, streaming, or when the
 * composer grows (multi-line draft / selection chip), while immediately yielding
 * when the user scrolls up to read earlier messages.
 *
 * Run: npx playwright test tests/playwright/em-sidebar-sticky-scroll.spec.js
 */
import { expect, test } from '@playwright/test'

function buildSeededHistory(pairs = 10) {
  const rows = []
  for (let i = 1; i <= pairs; i++) {
    rows.push({
      role: 'user',
      content: `Turn ${i}: review the policy cards and add a structured summary below.`,
      at: `2026-12-19T12:${String(i).padStart(2, '0')}:00.000Z`,
    })
    rows.push({
      role: 'assistant',
      content: `Added row ${i} beneath the matrix with four cross-cutting angles: profile management, fractured age signals, service classification, and content versus time limits.`,
      at: `2026-12-19T12:${String(i).padStart(2, '0')}:15.000Z`,
    })
  }
  return rows
}

async function scriptEm(page, history) {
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
  await page.route('**/api/muse/surface-conversation*', (route) => route.fulfill({
    json: { messages: history },
  }))
}

async function distanceFromBottom(page) {
  return page.locator('.agent-chat-scroll').evaluate((el) => (
    Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
  ))
}

test('stays pinned to bottom across send, streaming growth, and composer resize; yields on scroll-up', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 })
  await scriptEm(page, buildSeededHistory(12))

  const vaultLoaded = page.waitForResponse((r) => r.url().includes('/api/muse/surface-conversation'))
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await vaultLoaded

  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-panel')).toBeVisible()
  const scroller = page.locator('.agent-chat-scroll')
  await expect(scroller).toBeVisible()

  // Must overflow so scroll position is meaningful.
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true)
  // 1. Starts pinned to the bottom of the seeded conversation.
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)

  // 2. Composer grows (multi-line draft + canvas selection chip) -> scroller shrinks -> stays pinned!
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'sel-card',
      type: 'note',
      pageId: store.currentPageId,
      parentId: null,
      rotation: 0,
      x: 120,
      y: 120,
      w: 220,
      h: 120,
      props: { content: 'YOUTH + TECH / EXPERIENCE' },
    })
    store.setSelection(['sel-card'])
  })
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('line 1\nline 2\nline 3\nline 4\nline 5')
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)

  // 3. Send a new message and stream multiple steps + a tall multi-paragraph reply -> stays pinned!
  await input.fill('awh - cool - on the latest row of cards, make the headers bold and add dates')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)

  await page.evaluate(() => {
    const turn = window.__emTurns[0]
    turn.push({ type: 'thinking', text: 'Inspecting the latest row of cards on the board.' })
    turn.push({ type: 'action_request', actionType: 'update_shape', params: { id: 'sel-card' } })
    turn.push({ type: 'thinking', text: 'Updating headers and adding effective dates.' })
  })
  await expect(page.getByTestId('em-trace-live-line').last()).toContainText('Updating headers')
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)

  await page.evaluate(() => {
    const turn = window.__emTurns[0]
    turn.push({
      type: 'content',
      content: 'Updated every card in the bottom row:\n\n1. Bolded all four section headers.\n2. Added effective dates under each statute.\n3. Kept spacing consistent with the upper matrix.',
    })
    turn.push({ type: 'done', toolsUsed: [] })
    turn.end()
  })
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)

  // Verify the bottom of the last message is actually visible above the composer.
  const clipped = await page.evaluate(() => {
    const scrollerRect = document.querySelector('.agent-chat-scroll').getBoundingClientRect()
    const rows = document.querySelectorAll('.agent-chat-scroll .chat-message')
    const lastRect = rows[rows.length - 1].getBoundingClientRect()
    return lastRect.bottom > scrollerRect.bottom + 1
  })
  expect(clipped).toBe(false)

  // 4. User scrolls up to read earlier messages -> new streaming content must NOT yank them back down.
  const box = await scroller.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -320)
  await expect.poll(() => distanceFromBottom(page)).toBeGreaterThan(150)
  const scrollTopBefore = await scroller.evaluate((el) => el.scrollTop)

  // Trigger a second turn while scrolled up — wait: handleSend explicitly re-pins!
  // First verify that DOM content growth while scrolled up does NOT yank scrollTop down.
  await page.evaluate(() => {
    const content = document.querySelector('.em-messages-content')
    const spacer = document.createElement('div')
    spacer.setAttribute('data-testid', 'stream-growth-probe')
    spacer.style.height = '180px'
    content.appendChild(spacer)
  })
  await expect(page.getByTestId('stream-growth-probe')).toBeAttached()
  // Let ResizeObserver / rAF settle before checking that scrollTop did not move.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const scrollTopAfterGrowth = await scroller.evaluate((el) => el.scrollTop)
  expect(Math.abs(scrollTopAfterGrowth - scrollTopBefore)).toBeLessThanOrEqual(2)

  // Clean up probe and verify sending a new message re-pins to bottom immediately.
  await page.evaluate(() => document.querySelector('[data-testid="stream-growth-probe"]')?.remove())
  await input.fill('Great, thanks!')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(2)
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)
})
