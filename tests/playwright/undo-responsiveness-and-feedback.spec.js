/**
 * "One undo" responsiveness, quiet feedback, and coalesced backup-safe saves (A6-651).
 *
 * Proves promise board-20 in the real app:
 * 1. On a heavy board (150+ shapes including multi-KB computed SVGs), Cmd/Ctrl+Z
 *    reverts an Em turn in under 500 ms and shows a quiet single-slot notice
 *    naming what was undone with a working Redo pill.
 * 2. Rapid consecutive undos update that single notice in place (no toast pile-up)
 *    and coalesce into ONE /api/canvas/save POST so the pre-burst .bak survives.
 * 3. A single undo still persists to the vault across a full page reload.
 */
import { join } from 'node:path'
import { test, expect } from '@playwright/test'

const SHOTS = process.env.A6_PROOF_DIR || 'test-results'
const UNDO_BUDGET_MS = 500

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
  await page.route((url) => url.pathname === '/api/muse/action-result', (route) => route.fulfill({ json: { ok: true } }))
}

/** Seed a heavy board (~160 shapes + 12 multi-KB SVG cards) resembling a real working session. */
async function seedHeavyBoard(page) {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const svgBody = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 524 320">${'<path d="M10 10 L500 300 L20 290 Z" fill="#1A1A1A"/>'.repeat(55)}</svg>`
    for (let i = 0; i < 140; i += 1) {
      store.addShape({
        id: `seed-note-${i}`,
        type: 'note',
        x: (i % 14) * 240,
        y: Math.floor(i / 14) * 180,
        w: 200,
        h: 140,
        props: { content: `Background item ${i} — ${'context words '.repeat(12)}`, color: 'yellow', variant: 'card' },
      })
    }
    for (let i = 0; i < 12; i += 1) {
      store.addShape({
        id: `seed-svg-${i}`,
        type: 'computed',
        x: 3600 + (i % 4) * 560,
        y: Math.floor(i / 4) * 360,
        w: 524,
        h: 320,
        props: { renderer: 'svg', rendererVersion: '1', source: svgBody, lastGoodOutput: svgBody, sourceRevision: 1, renderedRevision: 1 },
      })
    }
  })
}

test('undo on a heavy board reverts Em turn in < 500 ms with quiet single-slot feedback and Redo', async ({ page }) => {
  await scriptEm(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const slug = `undo-speed-${Date.now()}-${test.info().workerIndex}`
  await page.goto(`/project/${slug}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await seedHeavyBoard(page)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(152)

  // Run an Em turn that creates 3 shapes in one undo group.
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('add three cards')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBeGreaterThan(0)
  for (const event of [
    { type: 'action_request', actionId: 'c1', actionType: 'create', params: { type: 'note', config: { id: 'em-1', x: 200, y: 200, text: 'Alpha' } } },
    { type: 'action_request', actionId: 'c2', actionType: 'create', params: { type: 'note', config: { id: 'em-2', x: 460, y: 200, text: 'Beta' } } },
    { type: 'action_request', actionId: 'c3', actionType: 'create', params: { type: 'note', config: { id: 'em-3', x: 720, y: 200, text: 'Gamma' } } },
    { type: 'content', content: 'Added three cards.' },
    { type: 'done', toolsUsed: ['change_board'] },
  ]) {
    await page.evaluate((e) => window.__emTurns.at(-1).push(e), event)
  }
  await page.evaluate(() => window.__emTurns.at(-1).end())
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(155)

  // Measure wall-clock time from Ctrl+Z to store revert + toast appearing.
  const startedAt = Date.now()
  await page.keyboard.press('Control+Z')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(152)
  const toast = page.getByTestId('a6-toast')
  await expect(toast).toBeVisible()
  const elapsedMs = Date.now() - startedAt
  expect(elapsedMs).toBeLessThan(UNDO_BUDGET_MS)
  await expect(toast).toContainText('Undid Em’s changes')
  await expect(toast).toHaveCSS('opacity', '1')
  await page.screenshot({ path: join(SHOTS, 'undo-feedback-toast.png') })

  // Clicking Redo brings the entire Em turn back and flips the single-slot notice.
  await page.getByTestId('undo-toast-redo').click()
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(155)
  await expect(page.getByTestId('a6-toast')).toHaveCount(1)
  await expect(page.getByTestId('a6-toast')).toContainText('Redid Em’s changes')
})

test('rapid undo burst updates one notice in place, coalesces to one vault save, and persists across reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const slug = `undo-coalesce-${Date.now()}-${test.info().workerIndex}`
  await page.goto(`/project/${slug}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  // Track every /api/canvas/save POST from the start.
  let saveCalls = 0
  let savedShapeCounts = []
  await page.route('**/api/canvas/save', async (route) => {
    const body = route.request().postDataJSON?.() || {}
    saveCalls += 1
    savedShapeCounts.push(Object.keys(body.snapshot?.shapes || {}).length)
    await route.continue()
  })

  // Seed 1 note and duplicate it 3 times via real Cmd/Ctrl+D so each lands as its own undo step.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'seed-1',
      type: 'note',
      x: 240,
      y: 240,
      w: 220,
      h: 140,
      props: { content: 'Keep me', color: 'yellow', variant: 'card' },
    })
    store.setSelection(['seed-1'])
  })
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(1)

  await page.locator('.nce-root').focus()
  await page.keyboard.press('Control+D')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(2)
  await page.keyboard.press('Control+D')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(3)
  await page.keyboard.press('Control+D')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(4)

  // Wait for the debounced save of the 4-shape board to settle before measuring the undo burst.
  await expect.poll(() => savedShapeCounts.at(-1), { timeout: 10_000 }).toBe(4)
  saveCalls = 0
  savedShapeCounts = []

  // Fire 3 rapid Ctrl+Z presses back-to-back (well inside the 300 ms coalesce window).
  await page.keyboard.press('Control+Z')
  await page.keyboard.press('Control+Z')
  await page.keyboard.press('Control+Z')

  // All 3 undo steps revert immediately, and only ONE toast is shown (replaced in place, no stack).
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(1)
  await expect(page.getByTestId('a6-toast')).toHaveCount(1)
  await expect(page.getByTestId('a6-toast')).toContainText('Undid paste')

  // Wait for the coalesced save to land: exactly ONE /api/canvas/save POST with the final 1-shape state.
  await expect.poll(() => saveCalls, { timeout: 5_000 }).toBe(1)
  expect(savedShapeCounts).toEqual([1])

  // Confirm it survives a full reload.
  await page.unroute('**/api/canvas/save')
  await page.reload()
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(1)
})
