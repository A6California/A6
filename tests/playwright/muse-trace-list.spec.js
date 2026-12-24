import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Em's tool-call traces: while Em works the panel shows at most two live
 * lines; when the turn ends the whole trail folds into one quiet line that
 * expands on click. The Em stream is scripted in the page.
 */

const PROOF = process.env.A6_TRACE_PROOF || 'after'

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

const push = (page, event) => page.evaluate((e) => window.__emTurns[0].push(e), event)

// The founder's turn: "Adding shapes / Placing note" pairs, a scan, an edit.
const EVENTS = [
  { type: 'thinking', text: 'Adding shapes to the canvas.' },
  { type: 'action_request', actionType: 'create_shape', params: { type: 'note' } },
  { type: 'thinking', text: 'Adding shapes to the canvas.' },
  { type: 'action_request', actionType: 'create_shape', params: { type: 'note' } },
  { type: 'thinking', text: 'Adding shapes to the canvas.' },
  { type: 'action_request', actionType: 'create_shape', params: { type: 'note' } },
  { type: 'thinking', text: 'Scanning the canvas.' },
  { type: 'thinking', text: 'Editing canvas text.' },
  { type: 'thinking', text: 'Editing canvas text.' },
  { type: 'thinking', text: 'Using manipulate.' },
  { type: 'thinking', text: 'Scanning the canvas.' },
  { type: 'thinking', text: 'Checking the layout.' },
]

test('traces stay to two live lines, then fold into one expandable line', async ({ page }) => {
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('Put three notes on the board and tidy them up')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  for (const event of EVENTS) await push(page, event)
  const traces = page.getByTestId('em-board-actions').last()
  await expect(traces).toContainText('Checking the layout')
  await page.getByTestId('em-panel').screenshot({ path: proofPath(`em-trace-list-live-${PROOF}.png`) })

  await push(page, { type: 'content', content: 'Added three notes and lined them up under the heading.' })
  await push(page, { type: 'done', toolsUsed: [] })
  await page.evaluate(() => window.__emTurns[0].end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await page.getByTestId('em-panel').screenshot({ path: proofPath(`em-trace-list-done-${PROOF}.png`) })
  if (PROOF === 'before') return

  // During the turn only the live pair was on screen (checked via the live screenshot state above).
  const toggle = page.getByTestId('em-trace-toggle')
  await expect(toggle).toHaveCount(1)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('Checking the layout')
  await expect(toggle).toContainText('7 steps')
  await expect(page.getByTestId('em-trace-step')).toHaveCount(0)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const steps = page.getByTestId('em-trace-step')
  await expect(steps).toHaveCount(7)
  await expect(steps.nth(0)).toContainText('Adding shapes to the canvas')
  await expect(steps.nth(0)).toContainText('×3')
  await expect(steps.nth(1)).toContainText('Placing note')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-trace-list-expanded-after.png') })

  await toggle.click()
  await expect(page.getByTestId('em-trace-step')).toHaveCount(0)
})

test('while Em works, at most two trace lines are visible', async ({ page }) => {
  test.skip(PROOF === 'before', 'after-only assertion')
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('Tidy the board')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  const lines = page.getByTestId('em-trace-live-line')
  for (const [i, event] of EVENTS.entries()) {
    await push(page, event)
    if (i === 0) await expect(lines).toHaveCount(1)
    expect(await lines.count()).toBeLessThanOrEqual(2)
  }
  await expect(lines.last()).toContainText('Checking the layout')
  await expect(lines).toHaveCount(2)
  await expect(lines.first()).toContainText('Scanning the canvas')
  await expect(page.getByTestId('em-trace-toggle')).toHaveCount(0)
})

// A search turn, as the runtime sends it: a doing line when each call starts,
// then tool_invoked when it finishes, which adds what the search found.
const SEARCH_EVENTS = [
  { type: 'thinking', text: 'Searching your boards (bash): grep -rinE "pricing|what we charge" /canvases' },
  { type: 'tool_invoked', name: 'canvas_bash', success: true, result: { exitCode: 0, stdout: '/canvases/project-pricing.md:4:[p1 note] Pro is $12 a month\n/canvases/project-pricing.md:9:[d1 document] What we charge\n/canvases/notes/2026-11-02.md:3:- Pricing tiers for the beta\n' } },
  { type: 'thinking', text: 'Searching your boards for “annual plan”.' },
  { type: 'tool_invoked', name: 'search_workspace', success: true, result: { matches: [] } },
  { type: 'thinking', text: 'Reading the conversation on project-pricing.' },
  { type: 'tool_invoked', name: 'read_conversation', success: true, result: { messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] } },
  { type: 'thinking', text: 'Adding shapes to the canvas.' },
  { type: 'action_request', actionType: 'create_shape', params: { type: 'note' } },
]

test('search calls show what Em looked for and what it found', async ({ page }) => {
  test.skip(PROOF === 'before', 'after-only assertion')
  await scriptEm(page)
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('Where have I worked on pricing?')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  for (const event of SEARCH_EVENTS.slice(0, 2)) await push(page, event)
  const lines = page.getByTestId('em-trace-live-line')
  await expect(lines.first()).toContainText('Searching your boards (bash)')
  await expect(lines.last()).toContainText('Found 3 lines in 2 files')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-trace-search-live.png') })

  for (const event of SEARCH_EVENTS.slice(2)) await push(page, event)
  await push(page, { type: 'content', content: 'Pricing is on your Pricing board: Pro is $12 a month. Added a note.' })
  await push(page, { type: 'done', toolsUsed: ['canvas_bash', 'search_workspace', 'read_conversation', 'create_shape'] })
  await page.evaluate(() => window.__emTurns[0].end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)

  await page.getByTestId('em-trace-toggle').click()
  const steps = page.getByTestId('em-trace-step')
  await expect(steps.nth(0)).toContainText('Searching your boards (bash): grep -rinE')
  await expect(steps.nth(1)).toContainText('Found 3 lines in 2 files')
  await expect(steps.nth(2)).toContainText('Searching your boards for “annual plan”')
  await expect(steps.nth(3)).toContainText('No match')
  await expect(steps.nth(4)).toContainText('Reading the conversation on project-pricing')
  await expect(steps.nth(5)).toContainText('Read 2 messages')
  await expect(page.getByTestId('em-panel')).not.toContainText('Working on the board')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-trace-search-expanded.png') })
})
