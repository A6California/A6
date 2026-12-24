import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * The hover row under every message in Em's chat: React (six ink glyphs,
 * 👍 / 👎 double as the rating), Put on board, Copy, and the time; Em's ✓ on your message; reactions stay as pills;
 * 👎 asks for an optional note; a divider marks the day.
 * The Em stream and the reaction endpoint are scripted in the page.
 */

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.__reactions = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/api/muse/reaction')) {
        const body = JSON.parse(init.body || '{}')
        window.__reactions.push(body)
        return Promise.resolve(new Response(JSON.stringify({ ok: true, reactions: window.__nextReactions?.(body) ?? null }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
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
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', (route) => route.fulfill({ json: { messages: [] } }))
}

async function turn(page, ask, reply, extra = []) {
  const before = await page.evaluate(() => window.__emTurns.length)
  const input = page.getByTestId('em-input')
  await input.fill(ask)
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(before + 1)
  await page.evaluate(([n, text, more]) => {
    const t = window.__emTurns[n]
    t.push({ type: 'content', content: text })
    for (const e of more) t.push(e)
    t.push({ type: 'done', toolsUsed: [] })
    t.end()
  }, [before, reply, extra])
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
}

test('hover row on every message, ink reactions, rating, note, time and day divider', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toBeEnabled()

  await turn(page, 'Move the sync notes next to the roadmap card.', 'Done. The three sync notes now sit to the right of the roadmap card.', [
    { type: 'em_reaction', on: 'user', reaction: 'done' },
  ])
  await turn(page, 'Can you make the headline shorter?', 'Shortened it to "Sync, then ship".')
  const panel = page.getByTestId('em-panel')

  // Em's ✓ sits on the message whose board change landed, and only that one.
  await expect(page.getByTestId('em-message-user').first().getByTestId('em-reaction-done')).toBeVisible()
  await expect(page.getByTestId('em-reaction-done')).toHaveCount(1)

  // Every message has a row, not just the latest reply.
  await expect(page.getByTestId('em-message-actions')).toHaveCount(4)
  await expect(page.getByTestId('em-react-open')).toHaveCount(2) // Em's replies only
  await expect(page.getByTestId('em-message-time')).toHaveCount(4)
  await expect(page.getByTestId('em-message-time').first()).toHaveText(/^\d{1,2}:\d{2}\s?(AM|PM)$/)
  await expect(page.getByTestId('em-day-divider')).toHaveText(['Today'])

  // At rest the row is hidden; hover shows it.
  const first = page.getByTestId('em-message-assistant').first()
  const row = first.getByTestId('em-message-actions')
  await page.mouse.move(0, 0)
  await expect(row).toHaveCSS('opacity', '0')
  await panel.screenshot({ path: proofPath('em-overlay-rest.png') })
  await first.hover()
  await expect(row).toHaveCSS('opacity', '1')
  await panel.screenshot({ path: proofPath('em-overlay-hover.png') })

  // React opens five crisp duotone glyphs.
  await first.getByTestId('em-react-open').click()
  const tray = first.getByTestId('em-reaction-tray')
  await expect(tray.locator('button')).toHaveCount(5)
  // It floats above the row, aligned with React, clear of the composer.
  const trayBox = await tray.boundingBox()
  const rowBox = await row.boundingBox()
  const composerBox = await page.getByTestId('em-input').boundingBox()
  expect(trayBox.y + trayBox.height).toBeLessThanOrEqual(rowBox.y + 1)
  expect(Math.abs((trayBox.x + trayBox.width) - (rowBox.x + rowBox.width))).toBeLessThanOrEqual(2)
  expect(trayBox.y + trayBox.height).toBeLessThan(composerBox.y)
  await panel.screenshot({ path: proofPath('em-overlay-tray.png') })
  // React again closes it.
  await first.getByTestId('em-react-open').click()
  await expect(tray).toHaveCount(0)
  await first.getByTestId('em-react-open').click()
  await tray.getByTestId('em-react-heart').click()
  await expect(tray).toHaveCount(0)
  const heart = first.getByTestId('em-reaction-heart')
  await expect(heart).toBeVisible()
  // The landed heart is a crimson duotone glyph inside a grounded paper capsule under the left edge of Em's text.
  await expect(heart).toHaveCSS('color', 'rgb(163, 38, 31)')
  await expect(heart).toHaveCSS('border-top-width', '1px')
  await expect(heart).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  const heartBox = await heart.boundingBox()
  const replyBox = await first.boundingBox()
  expect(heartBox.x).toBeGreaterThanOrEqual(replyBox.x - 2)
  expect(heartBox.x).toBeLessThan(replyBox.x + 24)
  await panel.screenshot({ path: proofPath('em-overlay-landed.png') })

  // 👍 is the rating; 👎 replaces it and asks for an optional note.
  await first.hover()
  await first.getByTestId('em-react-open').click()
  await first.getByTestId('em-react-up').click()
  await expect(first.getByTestId('em-reaction-up')).toBeVisible()
  await first.hover()
  await first.getByTestId('em-react-open').click()
  await first.getByTestId('em-react-down').click()
  await expect(first.getByTestId('em-reaction-up')).toHaveCount(0)
  await expect(first.getByTestId('em-reaction-down')).toBeVisible()
  const note = first.getByTestId('em-down-note')
  await expect(note).toBeVisible()
  await panel.screenshot({ path: proofPath('em-overlay-down-note.png') })
  await note.getByTestId('em-down-note-input').fill('Wrong column')
  await note.getByTestId('em-down-note-send').click()
  await expect(note).toHaveCount(0)

  const sent = await page.evaluate(() => window.__reactions)
  expect(sent.map((r) => [r.reaction, r.on, r.note || null])).toEqual([
    ['heart', true, null],
    ['up', true, null],
    ['down', true, null],
    ['down', true, 'Wrong column'],
  ])
  expect(sent[0]).toMatchObject({ surfaceId: 'home', role: 'assistant', content: expect.stringContaining('sync notes') })
  expect(sent[0].at).toBeGreaterThan(0)

  // A pill of yours comes off with a click.
  await first.getByTestId('em-reaction-heart').click()
  await expect(first.getByTestId('em-reaction-heart')).toHaveCount(0)

  // Put on board: the reply becomes a card on the board, selected.
  const shapes = () => page.evaluate(() => Object.keys(window.__canvasStore?.()?.shapes || {}).length)
  const before = await shapes()
  await first.hover()
  await first.getByTestId('em-put-on-board').click()
  await expect.poll(shapes).toBe(before + 1)
  await expect(first.getByTestId('em-put-on-board')).toHaveAttribute('aria-label', 'On the board')
  await page.screenshot({ path: proofPath('em-put-on-board.png') })
  const card = await page.evaluate(() => {
    const st = window.__canvasStore()
    const id = [...st.selectedIds][0]
    return st.shapes[id] ? { type: st.shapes[id].type, variant: st.shapes[id].props?.variant, content: st.shapes[id].props?.content } : null
  })
  expect(card).toMatchObject({ type: 'note', variant: 'card', content: expect.stringContaining('sync notes') })

  // Times and reactions survive a reload (saved with the local conversation).
  await page.reload()
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (!(await page.getByTestId('em-panel').isVisible())) await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-message-time')).toHaveCount(4)
  await expect(page.getByTestId('em-message-assistant').first().getByTestId('em-reaction-down')).toBeVisible()
  await expect(page.getByTestId('em-message-user').first().getByTestId('em-reaction-done')).toBeVisible()
})

test('Em expressive reactions render as grounded paper capsules on user messages and survive reload', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toBeEnabled()

  await turn(page, 'What if we split onboarding into two tiny steps?', 'Splitting onboarding into two tiny steps keeps it light.', [
    { type: 'em_reaction', on: 'user', reaction: 'idea' },
  ])
  await turn(page, 'Love that direction, add it as a note.', 'Added it to the board.', [
    { type: 'em_reaction', on: 'user', reaction: 'heart' },
    { type: 'em_reaction', on: 'user', reaction: 'done' },
  ])

  const firstUser = page.getByTestId('em-message-user').nth(0)
  const secondUser = page.getByTestId('em-message-user').nth(1)

  const idea = firstUser.getByTestId('em-reaction-idea')
  await expect(idea).toBeVisible()
  await expect(idea).toHaveAttribute('aria-label', 'Good idea (Em)')
  await expect(idea).toBeDisabled()
  await expect(idea).toHaveCSS('border-top-width', '1px')
  await expect(idea).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(firstUser.getByTestId('em-reaction-done')).toHaveCount(0)

  // Grounded capsule sits overlapped cleanly on the user bubble corner.
  const bubbleBox = await firstUser.locator('.chat-message-content').boundingBox()
  const ideaBox = await idea.boundingBox()
  expect(ideaBox.y).toBeLessThan(bubbleBox.y + bubbleBox.height)

  // Expressive reaction and board ✓ coexist on the second user bubble.
  const heart = secondUser.getByTestId('em-reaction-heart')
  const done = secondUser.getByTestId('em-reaction-done')
  await expect(heart).toBeVisible()
  await expect(heart).toHaveAttribute('aria-label', 'Love it (Em)')
  await expect(heart).toBeDisabled()
  await expect(done).toBeVisible()
  await expect(done).toHaveAttribute('aria-label', 'Done on the board (Em)')

  // Em's expressive reactions survive a reload.
  await page.reload()
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (!(await page.getByTestId('em-panel').isVisible())) await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-message-user').nth(0).getByTestId('em-reaction-idea')).toBeVisible()
  await expect(page.getByTestId('em-message-user').nth(1).getByTestId('em-reaction-heart')).toBeVisible()
  await expect(page.getByTestId('em-message-user').nth(1).getByTestId('em-reaction-done')).toBeVisible()
})
