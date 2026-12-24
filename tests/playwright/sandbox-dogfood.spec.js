/**
 * Sandbox dogfood — fresh local vault, product chrome, three canvases.
 *
 * Gated so the default Playwright run does not write Home/project/daily
 * shapes into the shared ./tmp-vault. Run against an isolated `a6 serve`
 * with keys unset on the server; pass the OpenRouter key only so Settings
 * can save it through the UI:
 *
 *   A6_SANDBOX_DOGFOOD=1 A6_PORT=7355 \
 *   A6_SANDBOX_OPENROUTER_KEY=$OPENROUTER_API_KEY \
 *     npx playwright test tests/playwright/sandbox-dogfood.spec.js
 */
import { expect, test } from '@playwright/test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openNav } from './helpers/nav.js'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/sandbox-swatch.png')
const OPENROUTER_KEY = process.env.A6_SANDBOX_OPENROUTER_KEY || ''
const ENABLED = process.env.A6_SANDBOX_DOGFOOD === '1' || Boolean(OPENROUTER_KEY)

test.describe.configure({ mode: 'serial' })
test.skip(!ENABLED, 'Set A6_SANDBOX_DOGFOOD=1 (and optional A6_SANDBOX_OPENROUTER_KEY) to run this suite')

let page
let projectCanvasId
let dailyCanvasId

async function waitForCanvas(target = page) {
  await target.waitForSelector('.nce-root', { timeout: 20_000 })
  await target.waitForFunction(() => Boolean(window.__canvasStore), { timeout: 20_000 })
}

const TOOL_KEY = { Pointer: 'v', Hand: 'h', Pen: 'd', Card: 'n', Sticky: 's', Document: 'w', Text: 't' }

async function placeTool(label, xFrac, yFrac) {
  if (TOOL_KEY[label]) {
    await page.keyboard.press(TOOL_KEY[label])
  } else {
    await page.locator(`button.nce-toolbar__btn[aria-label="${label}"]`).click()
  }
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + box.width * xFrac, box.y + box.height * yFrac)
}

async function typeInOpenEditor(text) {
  const editor = page.locator('.ProseMirror').last()
  await expect(editor).toBeVisible({ timeout: 8_000 })
  await editor.click()
  await page.keyboard.type(text, { delay: 12 })
  await page.keyboard.press('Escape')
  await expect(page.locator('.nce-shape--editing')).toHaveCount(0, { timeout: 8_000 })
}

async function inventory() {
  return page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes)
    return {
      sticky: shapes.filter((s) => s.type === 'note' && s.props?.variant === 'sticky').length,
      card: shapes.filter((s) => s.type === 'note' && s.props?.variant !== 'sticky').length,
      document: shapes.filter((s) => s.type === 'document').length,
      image: shapes.filter((s) => s.type === 'image').length,
      texts: shapes.map((s) => String(s.props?.content || s.props?.title || s.props?.alt || '')),
    }
  })
}

function productCanvasIdFromUrl(url) {
  const parsed = new URL(url)
  if (parsed.pathname === '/home') return 'home'
  const project = parsed.pathname.match(/^\/project\/([^/]+)/)
  if (project) return `project-${project[1]}`
  const daily = parsed.pathname.match(/^\/canvas\/(\d{4}-\d{2}-\d{2})/)
  if (daily) return `daily-${daily[1]}`
  return null
}

async function vaultTexts(canvasId) {
  const data = await page.request.get(`/api/canvas/load?canvasId=${encodeURIComponent(canvasId)}`).then((r) => r.json())
  const shapes = Object.values(data?.snapshot?.shapes || {})
  return shapes.map((s) => String(s.props?.content || s.props?.title || s.props?.alt || '')).join('\n')
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
})

test.afterAll(async () => {
  await page?.close()
})

test('opens the local Home interface without a hosted login', async () => {
  await page.goto('/home')
  await waitForCanvas()
  await openNav(page)
  await expect(page.locator('[data-testid="persistent-sidebar"]')).toBeVisible()
  await expect(page.locator('[data-testid="sidebar-home"]')).toContainText('Inbox')
  await expect(page.locator('[data-testid="sidebar-profile"]')).toHaveCount(0)
  await page.locator('[data-testid="em-toggle"]').click()
  await expect(page.locator('.agent-header__title')).toContainText('Em')
  await expect(page.locator('[data-testid="em-needs-key"], .em-panel__ok')).toBeVisible()
})

test('saves the OpenRouter key through Settings', async () => {
  test.skip(!OPENROUTER_KEY, 'No A6_SANDBOX_OPENROUTER_KEY in this environment')
  await page.locator('[data-testid="settings-toggle"]').click()
  await expect(page.locator('[data-testid="settings-page"]')).toBeVisible()
  await page.getByTestId('settings-nav-em').click()
  await page.getByTestId('em-api-key').fill(OPENROUTER_KEY)
  await page.getByTestId('em-api-key-save').click()
  await expect(page.getByTestId('settings-em-ready')).toContainText('Em is ready', { timeout: 10_000 })
  const health = await page.request.get('/health').then((r) => r.json())
  expect(health.muse).toBe('ready')
  expect(health.hasOpenRouter).toBe(true)
})

test('Home: sticky, card, document, and uploaded image', async () => {
  await page.locator('[data-testid="sidebar-home"]').click()
  await page.waitForURL(/\/home/, { timeout: 10_000 })
  await waitForCanvas()

  await placeTool('Sticky', 0.28, 0.38)
  await typeInOpenEditor('Sandbox sticky')

  await placeTool('Card', 0.48, 0.38)
  await typeInOpenEditor('Sandbox card note')

  await placeTool('Document', 0.68, 0.42)
  const title = page.locator('.nce-document__title-input, .nce-document__title-label').first()
  if (await title.count()) {
    await title.click()
    await page.keyboard.type('Sandbox brief', { delay: 12 })
  }
  await typeInOpenEditor('A short document from the sandbox dogfood.')
  await page.keyboard.press('Escape')

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('button.nce-toolbar__btn[aria-label="Image"]').click(),
  ])
  await chooser.setFiles(FIXTURE)
  await expect.poll(async () => (await inventory()).image, { timeout: 15_000 }).toBeGreaterThan(0)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      type: 'image',
      x: 720,
      y: 520,
      w: 220,
      h: 140,
      props: {
        src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Fronalpstock_big.jpg/320px-Fronalpstock_big.jpg',
        alt: 'URL landscape',
      },
    })
  })

  const home = await inventory()
  expect(home.sticky).toBeGreaterThan(0)
  expect(home.card).toBeGreaterThan(0)
  expect(home.document).toBeGreaterThan(0)
  expect(home.image).toBeGreaterThan(1)
  expect(home.texts.join('\n')).toMatch(/Sandbox sticky/)
  await page.screenshot({ path: '/tmp/a6-sandbox-home.png', fullPage: true })
})

test('Em conversation on Home sees the board', async () => {
  test.skip(!OPENROUTER_KEY, 'No A6_SANDBOX_OPENROUTER_KEY in this environment')
  await page.locator('[data-testid="em-toggle"]').click()
  await expect(page.locator('[data-testid="em-needs-key"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="em-input"]')).toBeEnabled()
  const token = `sandbox-${Date.now()}`
  await page.locator('[data-testid="em-input"]').fill(
    `Look at this Home board. Name the sticky and the document in one short sentence, then end with ${token}.`,
  )
  await page.locator('[data-testid="em-send-button"]').click()
  await expect(page.locator('[data-testid="em-message-user"]')).toContainText(token, { timeout: 15_000 })
  await expect(page.locator('[data-testid="em-message-assistant"]').last()).toContainText(token, { timeout: 90_000 })
  const reply = (await page.locator('[data-testid="em-message-assistant"]').allTextContents()).join('\n')
  expect(reply.toLowerCase()).toMatch(/sticky|document|brief|sandbox/)
  await page.screenshot({ path: '/tmp/a6-sandbox-muse.png', fullPage: true })
})

test('New Board: sticky + card stay on the project canvas', async () => {
  await page.locator('[data-testid="sidebar-new-board"]').click()
  const titleInput = page.locator('[data-testid="sidebar-board-title-input"]')
  if (await titleInput.count()) {
    await titleInput.fill('Sandbox project')
    await titleInput.press('Enter')
  }
  await page.waitForURL(/\/project\//, { timeout: 10_000 })
  await waitForCanvas()
  await page.locator('[data-testid="em-toggle"]').click()
  await expect(page.locator('.agent-header__title')).toContainText('Em')

  await placeTool('Sticky', 0.32, 0.4)
  await typeInOpenEditor('Project sticky')
  await placeTool('Card', 0.52, 0.4)
  await typeInOpenEditor('Project card')

  const project = await inventory()
  expect(project.sticky).toBeGreaterThan(0)
  expect(project.texts.join('\n')).toMatch(/Project sticky/)
  expect(project.texts.join('\n')).not.toMatch(/Sandbox sticky/)
  projectCanvasId = productCanvasIdFromUrl(page.url())
  await page.screenshot({ path: '/tmp/a6-sandbox-project.png', fullPage: true })
})

test('Daily canvas: document + sticky, then Home still has its own work', async () => {
  await page.locator('.persistent-sidebar__calendar-day.today').click()
  await page.waitForURL(/\/canvas\/\d{4}-\d{2}-\d{2}/, { timeout: 10_000 })
  await waitForCanvas()
  await expect(page.locator('[data-testid="canvas-place"]')).toBeVisible()
  dailyCanvasId = productCanvasIdFromUrl(page.url())

  if (projectCanvasId) {
    await expect.poll(async () => vaultTexts(projectCanvasId), { timeout: 15_000 })
      .toMatch(/Project sticky/)
  }

  await placeTool('Sticky', 0.3, 0.4)
  await typeInOpenEditor('Daily sticky')
  await placeTool('Document', 0.55, 0.42)
  await typeInOpenEditor('Daily note for the sandbox.')
  await page.keyboard.press('Escape')

  const daily = await inventory()
  expect(daily.sticky).toBeGreaterThan(0)
  expect(daily.document).toBeGreaterThan(0)

  await page.locator('[data-testid="sidebar-home"]').click()
  await page.waitForURL(/\/home/, { timeout: 10_000 })
  await waitForCanvas()
  await expect.poll(async () => (await inventory()).texts.join('\n'), { timeout: 15_000 })
    .toMatch(/Sandbox sticky/)
  const home = await inventory()
  expect(home.texts.join('\n')).not.toMatch(/Daily sticky/)
  expect(home.image).toBeGreaterThan(0)

  if (dailyCanvasId) {
    await expect.poll(async () => vaultTexts(dailyCanvasId), { timeout: 15_000 })
      .toMatch(/Daily sticky/)
  }
  await expect.poll(async () => vaultTexts('home'), { timeout: 15_000 })
    .toMatch(/Sandbox sticky/)
  await page.screenshot({ path: '/tmp/a6-sandbox-back-home.png', fullPage: true })
})
