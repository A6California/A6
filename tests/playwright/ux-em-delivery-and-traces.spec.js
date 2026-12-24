import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2 })

async function scriptEm(page, { status = { muse: 'ready' } } = {}) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const sources = []
    class FakeEventSource {
      constructor(url) {
        this.url = url
        this.onmessage = null
        sources.push(this)
      }
      close() {
        const at = sources.indexOf(this)
        if (at >= 0) sources.splice(at, 1)
      }
    }
    window.EventSource = FakeEventSource
    window.__emitEmEvent = (event) => {
      for (const source of [...sources]) source.onmessage?.({ data: JSON.stringify(event) })
    }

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

  await page.route('**/api/muse/status', (route) => route.fulfill({ json: status }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route((url) => url.pathname === '/api/muse/jobs', (route) => route.fulfill({ json: { running: [], ready: [] } }))
  await page.route((url) => url.pathname === '/api/muse/jobs/ready', (route) => route.fulfill({ json: { boards: [], reminder: null } }))
}

const push = (page, turnIdx, event) => page.evaluate(([idx, e]) => window.__emTurns[idx].push(e), [turnIdx, event])
const endTurn = (page, turnIdx) => page.evaluate((idx) => window.__emTurns[idx].end(), turnIdx)

async function openBoardAndEm(page) {
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-panel')).toBeVisible()
}

test('queued task bar, live trace ARIA, expandable missed edits, and 2x proof screenshot', async ({ page }) => {
  await scriptEm(page)
  await openBoardAndEm(page)

  // Turn 1: finished turn with no traces and a missed edit renders expandable disclosure.
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('Add a budget note')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await push(page, 0, {
    type: 'board_check',
    attempted: 1,
    landed: 0,
    missing: [{ text: '"Budget" not added', reason: 'timed out' }],
  })
  await push(page, 0, { type: 'content', content: 'The budget note timed out before landing.' })
  await push(page, 0, { type: 'done', toolsUsed: [] })
  await endTurn(page, 0)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)

  const missedToggle = page.getByTestId('em-trace-missed')
  await expect(missedToggle).toHaveAttribute('aria-expanded', 'false')
  await missedToggle.click()
  await expect(missedToggle).toHaveAttribute('aria-expanded', 'true')
  const missedListId = await missedToggle.getAttribute('aria-controls')
  expect(missedListId).toBeTruthy()
  await expect(page.locator(`[id="${missedListId}"]`)).toContainText('"Budget" not added (timed out)')

  // Turn 2: active turn with traces and a queued research task bar.
  await input.fill('Line up the next research step')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(2)
  await push(page, 1, { type: 'thinking', text: 'Checking board context.' })
  await push(page, 1, { type: 'thinking', text: 'Preparing research queue.' })

  const task = {
    taskId: 'mt_queued_proof',
    goal: 'Research two propulsion concepts',
    title: 'Research: Propulsion',
    status: 'active',
    steps: [
      { description: 'Compare ion thrusters', status: 'waiting', note: 'Up next', jobId: 'mj_ion' },
      { description: 'Summarize trade-offs', status: 'pending' },
    ],
  }
  await push(page, 1, { type: 'task', task })
  await page.evaluate(() => window.__emitEmEvent({
    type: 'job_progress',
    surfaceId: 'home',
    jobId: 'mj_ion',
    status: 'queued',
    phase: 'queued',
    label: 'Up next',
    queued: true,
  }))

  // Queued step shows pause icon (not spinner), Stop stays visible while busy, toggle exposes title + aria-controls.
  const toggle = page.getByTestId('em-task-toggle')
  await expect(toggle).toContainText('Research: Propulsion')
  await expect(toggle).toContainText('Up next')
  expect(await toggle.getAttribute('aria-label')).toBeNull()
  await expect(page.locator('.em-task__spin')).toHaveCount(0)
  await expect(page.getByTestId('em-task-stop')).toBeVisible()

  await toggle.click()
  const stepsId = await toggle.getAttribute('aria-controls')
  expect(stepsId).toBeTruthy()
  await expect(page.locator(`[id="${stepsId}"]`)).toContainText('Compare ion thrusters')

  // Live trace scopes aria-live to .em-traces__text and hides elapsed timer from live region.
  const liveLine = page.getByTestId('em-trace-live-line').last()
  await expect(liveLine).toContainText('Preparing research queue')
  await expect(page.getByTestId('em-board-actions').last()).not.toHaveAttribute('aria-live', 'polite')
  await expect(liveLine.locator('.em-traces__text')).toHaveAttribute('aria-live', 'polite')
  const elapsed = liveLine.getByTestId('em-trace-elapsed')
  await expect(elapsed).toHaveText(/^· \d+s$/, { timeout: 5_000 })
  expect(await elapsed.evaluate((el) => Boolean(el.closest('[aria-hidden="true"]')))).toBe(true)

  // Capture crisp 2x proof screenshot of the Em panel showing queued task bar, live trace, and expanded missed edits.
  await page.getByTestId('em-panel').screenshot({ path: proofPath('ux-em-delivery-and-traces-after.png') })
})

test('EmConnect guards double-click, keeps ChatGPT error on key typing, and submits autofilled key', async ({ page }) => {
  let signInCalls = 0
  let releaseStart
  const startGate = new Promise((resolve) => { releaseStart = resolve })
  await page.route('**/api/muse/chatgpt/sign-in', async (route) => {
    signInCalls += 1
    await startGate
    await route.fulfill({ json: { error: 'OAuth temporarily unavailable' } })
  })
  let savedKeyBody = null
  await page.route('**/api/muse/keys', async (route) => {
    savedKeyBody = route.request().postDataJSON()
    await route.fulfill({ json: { muse: 'ready', provider: 'openai' } })
  })

  await scriptEm(page, { status: { muse: 'needs-key', chatGpt: { signedIn: false } } })
  await openBoardAndEm(page)

  const signInBtn = page.getByTestId('em-connect-chatgpt')
  await expect(signInBtn).toBeEnabled()
  await signInBtn.click()
  await expect(signInBtn).toBeDisabled()
  await expect(signInBtn).toHaveText('Opening ChatGPT…')
  expect(signInCalls).toBe(1)

  releaseStart()
  await expect(page.getByTestId('em-connect-error')).toContainText('OAuth temporarily unavailable')

  // Typing in key field leaves ChatGPT error visible.
  const keyInput = page.getByTestId('em-connect-key')
  await keyInput.fill('sk-test-123')
  await expect(page.getByTestId('em-connect-error')).toContainText('OAuth temporarily unavailable')

  // Simulate password manager DOM autofill bypassing React state, then submit.
  await keyInput.evaluate((el) => { el.value = 'sk-autofill-999' })
  await page.getByTestId('em-connect-key-save').click()
  await expect.poll(() => savedKeyBody).toEqual({ openai: 'sk-autofill-999' })
})

test('EmTanks keeps arrows and Escape working after button clicks and restores focus on Fire', async ({ page }) => {
  await scriptEm(page)
  await openBoardAndEm(page)

  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('/play')
  await input.press('Enter')

  const game = page.getByTestId('em-play')
  await expect(game).toBeVisible()
  const readout = game.locator('.em-play__readout').first()
  const before = await readout.textContent()

  await game.getByRole('button', { name: 'Aim higher left' }).click()
  const afterClick = await readout.textContent()
  expect(afterClick).not.toBe(before)

  await page.keyboard.press('ArrowLeft')
  expect(await readout.textContent()).not.toBe(afterClick)

  await game.getByTestId('em-play-fire').click()
  await expect(game).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(game).toBeHidden()
})
