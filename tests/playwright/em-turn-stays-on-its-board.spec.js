import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Em's turn belongs to the board it started on. Open another board while Em
 * works: its edits wait (they never land on the board you opened), its words
 * stay in the first board's chat, and the work lands when you come back.
 * Reloading mid-turn says so, instead of looking like you pressed Stop.
 * The stream is scripted; the board and the panel are real.
 */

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
        body: JSON.parse(init.body || '{}'),
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      }
      // Stop aborts the request, as a real stream would end.
      init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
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

// Fresh boards each run: a reused test vault keeps what earlier runs left.
const RUN = Date.now().toString(36)
const board = (name) => `/project/${name}-${RUN}`

const push = (page, event) => page.evaluate((e) => window.__emTurns.at(-1).push(e), event)
const boardTexts = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).map((s) => s.props?.content || ''))

async function boardReady(page, path) {
  await expect(page).toHaveURL(new RegExp(`${path}$`))
  // The URL changes before the board does, and the board you left still looks ready then:
  // ask the window which board it has open.
  await expect.poll(() => page.evaluate(async () => (await import('/src/services/emTurnBoard.js')).getOpenBoard()), { timeout: 20_000 })
    .toBe(path.slice(1).replace('project/', 'project-').replace('canvas/', 'daily-'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
}

async function openEm(page) {
  if (!(await page.getByTestId('em-input').isVisible())) await page.getByTestId('em-toggle').click()
}

test('Em\'s edits wait for their board and its reply stays in that board\'s chat', async ({ page }) => {
  await scriptEm(page)
  await page.goto(board('turn-alpha'))
  await boardReady(page, board('turn-alpha'))
  await openEm(page)
  await page.getByTestId('em-input').fill('Add a Mercury note')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  expect(await page.evaluate(() => window.__emTurns[0].body.surfaceId)).toBe(`project-turn-alpha-${RUN}`)
  await push(page, { type: 'thinking', text: 'Adding shapes to the canvas.' })

  // You open another board while Em works.
  await goInApp(page, board('turn-beta'))
  await boardReady(page, board('turn-beta'))
  const away = page.waitForRequest((req) => req.url().endsWith('/api/muse/board-away') && req.postDataJSON().away === true)
  await push(page, { type: 'action_request', actionId: 'a-1', actionType: 'create', params: { type: 'note', config: { content: 'Mercury' } } })
  await push(page, { type: 'content', content: 'Added a Mercury note.' })
  await away
  // Nothing of Em's lands here: not the note, not the reply, and the panel is free.
  expect(await boardTexts(page)).toEqual([])
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(0)
  await expect(page.getByTestId('em-message-user')).toHaveCount(0)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-turn-other-board.png') })

  // Back on the first board: the note lands there and the turn finishes there.
  await goInApp(page, board('turn-alpha'))
  await boardReady(page, board('turn-alpha'))
  await expect.poll(() => boardTexts(page)).toEqual(['Mercury'])
  await push(page, { type: 'done', toolsUsed: ['create_shape'] })
  await page.evaluate(() => window.__emTurns.at(-1).end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByTestId('em-message-user')).toHaveCount(1)
  await expect(page.getByTestId('em-message-user')).toContainText('Add a Mercury note')
  await expect(page.getByTestId('em-message-assistant')).toContainText('Added a Mercury note.')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-turn-back-on-its-board.png') })

  // The other board still has nothing of it.
  await goInApp(page, board('turn-beta'))
  await boardReady(page, board('turn-beta'))
  expect(await boardTexts(page)).toEqual([])
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(0)
})

test('the reply stays with its board across a route change (board to a day)', async ({ page }) => {
  await scriptEm(page)
  await page.goto(board('turn-gamma'))
  await boardReady(page, board('turn-gamma'))
  await openEm(page)
  await page.getByTestId('em-input').fill('What is on this board?')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  await goInApp(page, '/canvas/2026-10-02')
  await boardReady(page, '/canvas/2026-10-02')
  await openEm(page)
  await push(page, { type: 'content', content: 'Nothing yet: it is empty.' })
  await push(page, { type: 'done', toolsUsed: [] })
  await page.evaluate(() => window.__emTurns.at(-1).end())
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(0)

  await goInApp(page, board('turn-gamma'))
  await boardReady(page, board('turn-gamma'))
  await openEm(page)
  await expect(page.getByTestId('em-message-assistant')).toContainText('Nothing yet: it is empty.')
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
})

test('a reload mid-turn says the turn was interrupted, not stopped', async ({ page }) => {
  await scriptEm(page)
  await page.goto(board('turn-delta'))
  await boardReady(page, board('turn-delta'))
  await openEm(page)
  await page.getByTestId('em-input').fill('Plan a five day trip')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await push(page, { type: 'thinking', text: 'Adding shapes to the canvas.' })
  await expect(page.getByTestId('em-stop-button')).toBeVisible()

  // The runtime saves "(Stopped.)" for a turn whose window went away; the panel knows it was a reload.
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', (route) => route.fulfill({
    json: { messages: [{ role: 'user', content: 'Plan a five day trip' }, { role: 'assistant', content: '(Stopped.)' }] },
  }))
  await page.reload()
  await boardReady(page, board('turn-delta'))
  await openEm(page)
  await expect(page.getByTestId('em-turn-interrupted')).toHaveText('Interrupted: the page reloaded or closed before Em finished.')
  await expect(page.getByTestId('em-message-assistant')).not.toContainText('(Stopped.)')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-turn-interrupted.png') })
})

test('Stop is said once', async ({ page }) => {
  await scriptEm(page)
  await page.goto(board('turn-epsilon'))
  await boardReady(page, board('turn-epsilon'))
  await openEm(page)
  await page.getByTestId('em-input').fill('Draw a mind map')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await push(page, { type: 'thinking', text: 'Adding shapes to the canvas.' })
  await page.getByTestId('em-stop-button').click()
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByTestId('em-trace-toggle')).toContainText('Stopped')

  // After a reload the runtime's saved "(Stopped.)" joins the row; still one word on it.
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', (route) => route.fulfill({
    json: { messages: [{ role: 'user', content: 'Draw a mind map' }, { role: 'assistant', content: '(Stopped.)' }] },
  }))
  await page.reload()
  await boardReady(page, board('turn-epsilon'))
  await openEm(page)
  await expect(page.getByTestId('em-trace-toggle')).toContainText('Stopped')
  await expect(page.getByTestId('em-message-assistant')).not.toContainText('(Stopped.)')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-turn-stopped-once.png') })
})
