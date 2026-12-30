import { expect, test } from '@playwright/test'

/**
 * Text picked in Em's reply gets a small pill: Put on board hands it to Em with the
 * quote, Reply holds it above the text box. Em's stream is scripted in the page.
 */

const PHRASE = 'ideation as an extended process'
const REPLY = `The part you highlighted, *${PHRASE}*, is where a canvas differs from a chat.`

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.__emAsks = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      try { window.__emAsks.push(JSON.parse(init.body).userMessage) } catch { window.__emAsks.push('') }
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
}

async function finishTurn(page, index, text) {
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBeGreaterThan(index)
  await page.evaluate(([i, t]) => {
    const turn = window.__emTurns[i]
    turn.push({ type: 'content', content: t })
    turn.push({ type: 'done', toolsUsed: [] })
    turn.end()
  }, [index, text])
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText(text.replace(/\*/g, ''), { timeout: 15_000 })
}

async function pickPhrase(page) {
  const box = await page.evaluate((phrase) => {
    const root = [...document.querySelectorAll('[data-testid="em-message-assistant"]')].pop()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const i = node.data.indexOf(phrase)
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(node, i)
      range.setEnd(node, i + 1)
      const a = range.getBoundingClientRect()
      range.setStart(node, i + phrase.length - 1)
      range.setEnd(node, i + phrase.length)
      const z = range.getBoundingClientRect()
      return { x1: a.left + 1, y1: a.top + a.height / 2, x2: z.right - 0.5, y2: z.top + z.height / 2 }
    }
    return null
  }, PHRASE)
  expect(box).not.toBeNull()
  await page.mouse.move(box.x1, box.y1)
  await page.mouse.down()
  await page.mouse.move(box.x2, box.y2, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByTestId('em-pick-actions')).toBeVisible()
}

async function openWithReply(page) {
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
}

test('Reply quotes the picked text in the next message', async ({ page }) => {
  await scriptEm(page)
  await openWithReply(page)
  await page.getByTestId('em-input').fill('What could A6 learn?')
  await page.getByTestId('em-input').press('Enter')
  await finishTurn(page, 0, REPLY)

  await pickPhrase(page)
  await page.getByTestId('em-pick-reply').click()
  await expect(page.getByTestId('em-pick-actions')).toHaveCount(0)
  await expect(page.getByTestId('em-composer-quote')).toHaveText(PHRASE)
  await expect(page.getByTestId('em-input')).toBeFocused()

  await page.keyboard.type('Say more?')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emAsks[1])).toBe(`> ${PHRASE}\n\nSay more?`)
  await expect(page.getByTestId('em-composer-quote')).toHaveCount(0)
  await expect(page.getByTestId('em-message-quote')).toHaveText(PHRASE)
})

test('⌘B hands the picked text to Em to put on the board', async ({ page }) => {
  await scriptEm(page)
  await openWithReply(page)
  await page.getByTestId('em-input').fill('What could A6 learn?')
  await page.getByTestId('em-input').press('Enter')
  await finishTurn(page, 0, REPLY)

  await pickPhrase(page)
  await page.keyboard.press('ControlOrMeta+b')
  await expect.poll(() => page.evaluate(() => window.__emAsks[1])).toBe(`> ${PHRASE}\n\nPut this on the board.`)
})
