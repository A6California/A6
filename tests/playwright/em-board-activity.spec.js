import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Unified board activity across board switches:
 * - While Em runs on Board A and you visit Board B, the nav sidebar shows a
 *   quiet working dot on Board A.
 * - When Board A's edit is ready to land (`board_wait`), it flips to a simple
 *   yellow attention dot (and shows on the collapsed sidebar toggle too), plus
 *   a quiet top-center notice with Open.
 * - Clicking Open returns to Board A, lands the edit, and clears the dot.
 */

const RUN = Date.now().toString(36)
const alphaSlug = `activity-alpha-${RUN}`
const betaSlug = `activity-beta-${RUN}`
const alphaPath = `/project/${alphaSlug}`
const betaPath = `/project/${betaSlug}`
const alphaSurface = `project-${alphaSlug}`

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:nav-sheet', 'true')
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
      init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route('**/api/muse/board-away', (route) => route.fulfill({ json: { held: true } }))
  await page.route('**/api/muse/action-result', (route) => route.fulfill({ json: { ok: true } }))
}

const push = (page, event) => page.evaluate((e) => window.__emTurns.at(-1).push(e), event)
const boardTexts = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).map((s) => s.props?.content || ''))

async function boardReady(page, path) {
  await expect(page).toHaveURL(new RegExp(`${path}$`))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
}

async function openEm(page) {
  if (!(await page.getByTestId('em-input').isVisible())) await page.getByTestId('em-toggle').click()
}

test('nav sidebar shows working dot then yellow attention dot when changes wait on another board', async ({ page }) => {
  await scriptEm(page)
  // Seed both project boards in the vault so the sidebar lists them.
  const boards = [
    { id: alphaSlug, kind: 'project', title: 'Alpha Strategy', canvasId: alphaSurface, href: alphaPath, updatedAt: Date.now() },
    { id: betaSlug, kind: 'project', title: 'Beta Notes', canvasId: `project-${betaSlug}`, href: betaPath, updatedAt: Date.now() - 1000 },
  ]
  await page.route('**/api/canvas/list', (route) => route.fulfill({ json: { boards } }))

  await page.goto(alphaPath)
  await boardReady(page, alphaPath)
  await openEm(page)

  // Start a turn on Alpha Strategy.
  await page.getByTestId('em-input').fill('Add a Mars note')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  await push(page, { type: 'thinking', text: 'Planning changes.' })

  // Switch to Beta Notes while Alpha is still running.
  await page.getByTestId(`sidebar-board-${betaSlug}`).click()
  await boardReady(page, betaPath)

  // Alpha shows a quiet working dot in the nav sidebar.
  const alphaRow = page.getByTestId(`sidebar-board-${alphaSlug}`)
  await expect(alphaRow.getByTestId('sidebar-working-dot')).toBeVisible()
  await page.getByTestId('persistent-sidebar').screenshot({ path: proofPath('sidebar-working-dot.png') })

  // Alpha's edit arrives while we are on Beta: flips to the simple yellow attention dot.
  await push(page, { type: 'action_request', actionId: 'a-1', actionType: 'create', params: { type: 'note', config: { content: 'Mars' } } })
  await expect(alphaRow.getByTestId('sidebar-ready-badge')).toBeVisible()
  await expect(alphaRow.getByTestId('sidebar-ready-badge')).toHaveAttribute('data-reason', 'board_wait')
  await page.getByTestId('persistent-sidebar').screenshot({ path: proofPath('sidebar-yellow-attention-dot.png') })

  // Collapsing the sidebar surfaces the same yellow dot on the top-bar sidebar toggle.
  await page.getByTestId('sidebar-toggle').click()
  await expect(page.getByTestId('sidebar-toggle-dot')).toBeVisible()
  await page.getByTestId('app-chrome').screenshot({ path: proofPath('chrome-collapsed-yellow-dot.png') })

  // Reopen sidebar and switch back to Alpha: the waiting edit lands and the turn completes cleanly.
  await page.getByTestId('sidebar-toggle').click()
  await alphaRow.click()
  await boardReady(page, alphaPath)
  await expect.poll(() => boardTexts(page)).toEqual(['Mars'])
  await push(page, { type: 'content', content: 'Added a Mars note.' })
  await push(page, { type: 'done', toolsUsed: ['create_shape'] })
  await page.evaluate(() => window.__emTurns.at(-1).end())

  await expect(alphaRow.getByTestId('sidebar-ready-badge')).toHaveCount(0)
  await expect(alphaRow.getByTestId('sidebar-working-dot')).toHaveCount(0)
})
