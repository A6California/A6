import { expect, test } from '@playwright/test'
import { createNod, NOD_FIXED_LINE as NOD } from '../../server/agent-v2/nod.js'

/** Real wait controller replayed into the chat panel; no live model calls. */
const PROOF = process.env.A6_NOD_PROOF || ''
const EM = 'The plan covers product and team readiness. Go-to-market and policy ownership are still missing.'
const ASK = 'What is missing from the launch plan?'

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

// Timing is accelerated here; fake-clock units verify the real ten-second default.
async function nodStream({ emAtMs, longWait = false, quietMs = 150, line = null, answer = EM }) {
  const startedAt = Date.now()
  const events = []
  const nod = createNod({
    out: { write: (event) => events.push({ at: Date.now() - startedAt, event }) },
    startedAt, afterMs: 100, quietMs,
    composeLine: line ? async () => line : null,
  })
  nod.noteEffort(longWait ? 'deep_research' : 'deliberate')
  await new Promise((resolve) => setTimeout(resolve, emAtMs))
  nod.writer.write({ type: 'content', content: answer })
  nod.writer.write({ type: 'done', toolsUsed: [], conversationPersisted: false })
  return { events, summary: nod.summary() }
}

async function openPanel(page, ask = ASK) {
  await scriptEm(page)
  const vaultLoaded = page.waitForResponse((r) => r.url().includes('/api/muse/surface-conversation'))
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await vaultLoaded
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill(ask)
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await page.evaluate(() => window.__emTurns[0].push({ type: 'thinking', text: 'Reading the mind-map', state: 'working', transient: true }))
}

/** Replays the stream with its timing; `onEvent` runs after each event lands. */
async function replay(page, events, onEvent = async () => {}) {
  const t0 = Date.now()
  for (const { at, event } of events) {
    const wait = at - (Date.now() - t0)
    if (wait > 0) await page.waitForTimeout(wait)
    await page.evaluate((e) => window.__emTurns[0].push(e), event)
    await onEvent(event)
  }
  await page.evaluate(() => window.__emTurns[0].end())
}

const shot = async (page, name) => {
  if (PROOF) await page.getByTestId('em-panel').screenshot({ path: `${PROOF}/${name}.png` })
}

test('ordinary reflective turn: only the actual answer, even past the nod threshold', async ({ page }) => {
  const { events, summary } = await nodStream({ emAtMs: 400 })
  expect(summary.status).toBe('discarded')
  await openPanel(page)
  await replay(page, events)
  const reply = page.getByTestId('em-message-assistant').last()
  await expect(reply).toContainText(EM)
  await expect(reply).not.toContainText(NOD)
  await shot(page, 'em-direct-answer')
})

test('known long work: retract the nod if the actual answer follows immediately', async ({ page }) => {
  const { events, summary } = await nodStream({ emAtMs: 200, longWait: true })
  expect(summary.status).toBe('retracted')
  expect(events.map((e) => e.event.type)).toEqual(['content', 'content_set', 'done'])
  await openPanel(page)
  await replay(page, events)
  const reply = page.getByTestId('em-message-assistant').last()
  await expect(reply).toContainText(EM)
  await expect(reply).not.toContainText(NOD)
})

test('known long work: keep one delayed nod when it fills a real pause', async ({ page }) => {
  const { events, summary } = await nodStream({ emAtMs: 450, longWait: true })
  expect(summary.status).toBe('shown')
  await openPanel(page)
  await replay(page, events)
  const reply = page.getByTestId('em-message-assistant').last()
  await expect(reply).toContainText(EM)
  await expect(reply).toContainText(NOD)
  await shot(page, 'em-long-wait')
})

const PAPER_ASK = 'Hi Em — find 10 additional arXiv papers less than 6 months old that intersect with what A6 knows about my projects and interests.'
const PAPER_LINE = "I'll look for 10 more arXiv papers from the last six months, using your current projects as the relevance filter. I'll compare against the earlier recommendations to avoid repeats."
const PAPER_ANSWER = 'The paper search is complete. This is a scripted preview of the transition into the final answer.'

test('paper search: show a contextual update during the wait and retain it above the answer', async ({ page }) => {
  const { events, summary } = await nodStream({ emAtMs: 450, longWait: true, line: PAPER_LINE, answer: PAPER_ANSWER })
  expect(summary).toMatchObject({ status: 'shown', source: 'model' })
  await openPanel(page, PAPER_ASK)
  await page.evaluate(() => window.__emTurns[0].push({ type: 'thinking', text: 'Searching the web', state: 'working', transient: true }))
  await replay(page, events, async event => {
    if (event.type === 'content' && event.content === PAPER_LINE) {
      await expect(page.getByTestId('em-message-assistant').last()).toContainText(PAPER_LINE)
      await shot(page, 'em-paper-contextual-wait')
    }
  })
  const reply = page.getByTestId('em-message-assistant').last()
  await expect(reply).toContainText(PAPER_LINE)
  await expect(reply).toContainText(PAPER_ANSWER)
  await shot(page, 'em-paper-answer')
})

test('paper search before: the same request receives the generic waiting line', async ({ page }) => {
  await openPanel(page, PAPER_ASK)
  await page.evaluate(line => {
    window.__emTurns[0].push({ type: 'thinking', text: 'Searching the web', state: 'working', transient: true })
    window.__emTurns[0].push({ type: 'content', content: line })
  }, NOD)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText(NOD)
  await shot(page, 'em-paper-generic-wait')
})

test('before: the former routine nod and tool preamble repeated the opening', async ({ page }) => {
  await openPanel(page)
  await replay(page, [
    { at: 0, event: { type: 'content', content: 'Got it — thinking this through.' } },
    { at: 10, event: { type: 'content', content: '\n\nLet me look at your notes first so the questions are real ones.' } },
    { at: 20, event: { type: 'content', content: `\n\n${EM}` } },
    { at: 30, event: { type: 'done', toolsUsed: [], conversationPersisted: false } },
  ])
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Got it — thinking this through.')
  await shot(page, 'em-before-extra-openings')
})
