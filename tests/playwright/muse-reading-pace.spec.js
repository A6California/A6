import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Em's answer appears at a reading pace. A thinking model (or a held round)
 * sends the whole answer in one event; the panel used to show it at once,
 * which read as an abrupt block. It now flows in over a few seconds.
 * The Em stream is scripted in the page.
 */

const PROOF = process.env.A6_PACE_PROOF || ''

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
const end = (page) => page.evaluate(() => window.__emTurns[0].end())

const ANSWER = [
  'Messaging changes the entire center of gravity. Without it, family tools easily become passive oversight dashboards: things parents set up once, check during a scare, and otherwise forget.',
  'With messaging, you are in the daily cadence of how parents and teens actually talk, which makes proactive notifications and summaries feel like living context rather than surveillance reports. The technical and privacy bar is brutal, but if it works, it earns everyday retention.',
  'Prototypes are the only honest way to sort what parents will love, because parent sentiment splits fast between defensive peace of mind and relational ease. Putting interactive prototypes in front of them will tell you whether messaging is an intrusive layer or the thing that makes the whole product feel indispensable.',
].join('\n\n')

test('a long answer that arrives in one piece flows in at a reading pace', async ({ page }) => {
  await scriptEm(page)
  const vaultLoaded = page.waitForResponse((r) => r.url().includes('/api/muse/surface-conversation'))
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await vaultLoaded
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('is it worth including messaging?')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  const panel = page.getByTestId('em-panel')
  const reply = page.getByTestId('em-message-assistant').last()
  const words = async () => ((await reply.innerText()).match(/\S+/g) || []).length
  const total = (ANSWER.match(/\S+/g) || []).length

  // The whole answer and `done` arrive together, as after a held round.
  await push(page, { type: 'content', content: ANSWER })
  await push(page, { type: 'done', toolsUsed: [], conversationPersisted: false })
  await end(page)

  await page.waitForTimeout(600)
  const early = await words()
  expect(early).toBeGreaterThan(0)
  expect(early).toBeLessThan(total * 0.6)
  if (PROOF) await panel.screenshot({ path: proofPath(`em-reading-pace-1-${PROOF}.png`) })


  await expect(reply).toContainText('feel indispensable.', { timeout: 8_000 })
  if (PROOF) await panel.screenshot({ path: proofPath(`em-reading-pace-3-${PROOF}.png`) })
  // The turn ends only after the words finish appearing.
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
})

test('Stop while the words are still pacing in shows the rest at once', async ({ page }) => {
  await scriptEm(page)
  const vaultLoaded = page.waitForResponse((r) => r.url().includes('/api/muse/surface-conversation'))
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await vaultLoaded
  await page.route('**/api/muse/stop**', (route) => route.fulfill({ json: { ok: true } }))
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('is it worth including messaging?')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)

  await push(page, { type: 'content', content: ANSWER })
  await push(page, { type: 'done', toolsUsed: [], conversationPersisted: false })
  await end(page)
  await page.waitForTimeout(400)

  const reply = page.getByTestId('em-message-assistant').last()
  await expect(reply).not.toContainText('feel indispensable.')
  await page.getByTestId('em-stop-button').click()
  await expect(reply).toContainText('feel indispensable.', { timeout: 1_000 })
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
})
