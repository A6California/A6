import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { CHROMIUM_MISSING_MESSAGE } from '../../server/agent-v2/fetchers/capturePage.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * Em's capture_page tool on an open board. The model is scripted. No live
 * spend. One test captures a local fixture. The other captures two sites in
 * one call through the real browser path, served locally so CI does not
 * depend on third-party sites answering.
 */

async function frameBoard(page) {
  await page.locator('.nce-root').click({ position: { x: 12, y: 12 }, force: true })
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(800)
}

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/capture/page.html')

function heroPng() {
  const png = new PNG({ width: 500, height: 300 })
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (png.width * y + x) << 2
      png.data[i] = 31
      png.data[i + 1] = 77
      png.data[i + 2] = 58
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

// The two "public" sites in the second test, served here so the test does not
// hang on a third party's servers (itsnicethat.com stopped answering CI).
const SITE_HEADLINES = { '/design-milk/': 'Design Milk', '/nice-that/': 'It\'s Nice That' }

function startFixture() {
  const hero = heroPng()
  const htmlPromise = readFile(fixturePath)
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      if ((req.url || '').startsWith('/hero.png')) {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': hero.length })
        res.end(hero)
        return
      }
      let html = await htmlPromise
      const headline = SITE_HEADLINES[(req.url || '').split('?')[0]]
      if (headline) html = Buffer.from(String(html).replaceAll('Quiet editorial', headline).replaceAll('Fixture Press', headline))
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('fixture server did not bind'))
        return
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}/` })
    })
  })
}

test('Em capture_page lands the fold in the tray on an open board', async ({ page }) => {
  test.setTimeout(120_000)
  // A stuck load, click, or board shot must not burn the whole test cap.
  // Chrome's captureScreenshot can fail to return on a full-viewport layer,
  // and Playwright's own timeout waits on that same call.
  page.setDefaultTimeout(15_000)
  page.setDefaultNavigationTimeout(15_000)
  const t = await tempCtx()
  const fixture = await startFixture()
  let started = null
  let round = 0
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Capture live' }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_CAPTURE_PAGES: '1', A6_PORT: '' },
      emActionTimeoutMs: 20_000,
      allowLoopback: true,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        round += 1
        if (round === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'cap1',
              name: 'capture_page',
              arguments: { urls: [fixture.url], title: 'References' },
            }],
          }
        }
        return { content: 'The fold is on the board. Headline: Quiet editorial.', toolCalls: [] }
      },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/capture-live`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill(`Capture ${fixture.url}`)
    await input.press('Enter')

    const shot = page.getByRole('img', { name: /Quiet editorial/ })
    await expect(shot).toBeVisible({ timeout: 30_000 })
    const reply = page.getByTestId('em-message-assistant').last()
    await expect(reply).toContainText('Headline: Quiet editorial.')
    await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
    await reply.scrollIntoViewIfNeeded()
    await frameBoard(page)
    // The proof shot is not the assertion. A wedged board capture must not
    // hold the test open after the fold and the reply are already on screen.
    await Promise.race([
      page.screenshot({
        path: proofPath('capture-page-live.png'),
        fullPage: false,
        animations: 'disabled',
        timeout: 8_000,
      }).catch((error) => {
        if (!/timeout/i.test(error?.message || '')) throw error
      }),
      new Promise((resolve) => setTimeout(resolve, 9_000)),
    ])
    expect(round).toBeGreaterThanOrEqual(2)
  } finally {
    await Promise.race([
      started?.close?.() ?? Promise.resolve(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    fixture.server.closeAllConnections?.()
    await Promise.race([
      new Promise((resolve) => fixture.server.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    await rmTempRoot(t.root)
  }
})

const PUBLIC_REPLY = 'Both folds are on the board. Design Milk and It\'s Nice That.'

test('Em capture_page places two design sites in the tray', async ({ page }) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(15_000)
  page.setDefaultNavigationTimeout(15_000)
  const t = await tempCtx()
  const fixture = await startFixture()
  const PUBLIC_SITES = [`${fixture.url}design-milk/`, `${fixture.url}nice-that/`]
  let started = null
  let round = 0
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Capture public' }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_CAPTURE_PAGES: '1', A6_PORT: '' },
      emActionTimeoutMs: 90_000,
      allowLoopback: true,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        round += 1
        if (round === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'cap-public',
              name: 'capture_page',
              arguments: { urls: PUBLIC_SITES, title: 'References' },
            }],
          }
        }
        return { content: PUBLIC_REPLY, toolCalls: [] }
      },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/capture-public`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill(`Capture ${PUBLIC_SITES.join(' and ')}`)
    await input.press('Enter')

    await expect(page.getByRole('img', { name: /Design Milk/ })).toBeVisible({ timeout: 120_000 })
    await expect(page.getByRole('img', { name: /Nice That/ })).toBeVisible()
    await page.waitForFunction(() => {
      const nodes = [...document.querySelectorAll('.nce-image')]
      return nodes.length >= 2 && nodes.every((node) => {
        const img = node.querySelector('img')
        return img && img.complete && img.naturalWidth >= 1000
      })
    }, null, { timeout: 30_000 })
    const reply = page.getByTestId('em-message-assistant').last()
    await expect(reply).toContainText(PUBLIC_REPLY)
    await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
    await reply.scrollIntoViewIfNeeded()
    await frameBoard(page)
    // Same guards as the one-site test: a wedged board shot or a slow
    // shutdown must not hold the test past its cap once the folds are in.
    await Promise.race([
      page.screenshot({
        path: proofPath('capture-page-public.png'),
        fullPage: false,
        animations: 'disabled',
        timeout: 8_000,
      }).catch((error) => {
        if (!/timeout/i.test(error?.message || '')) throw error
      }),
      new Promise((resolve) => setTimeout(resolve, 9_000)),
    ])
    expect(round).toBeGreaterThanOrEqual(2)
  } finally {
    await Promise.race([
      started?.close?.() ?? Promise.resolve(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    fixture.server.closeAllConnections?.()
    await Promise.race([
      new Promise((resolve) => fixture.server.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    await rmTempRoot(t.root)
  }
})

test('Em shows the Playwright install sentence when Chromium is missing', async ({ page }) => {
  test.setTimeout(120_000)
  const t = await tempCtx()
  let started = null
  let round = 0
  const missing = new Error(CHROMIUM_MISSING_MESSAGE)
  missing.code = 'CHROMIUM_MISSING'
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Capture missing' }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_CAPTURE_PAGES: '1', A6_PORT: '' },
      emActionTimeoutMs: 20_000,
      jevFetch: async () => { throw new Error('offline') },
      capture: async () => { throw missing },
      llm: async () => {
        round += 1
        if (round > 1) throw new Error('the turn should stop after the missing browser')
        return {
          content: '',
          toolCalls: [{
            id: 'cap-missing',
            name: 'capture_page',
            arguments: { urls: ['https://example.com/'], title: 'References' },
          }],
        }
      },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/capture-missing`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill('Capture https://example.com/')
    await input.press('Enter')

    const reply = page.getByTestId('em-message-assistant').last()
    await expect(reply).toContainText('npx playwright install chromium', { timeout: 30_000 })
    await expect(reply).toContainText("Playwright's Chromium is not installed")
    await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
    expect(round).toBe(1)
    await reply.scrollIntoViewIfNeeded()
    await page.screenshot({ path: proofPath('capture-chromium-missing.png'), fullPage: false })
  } finally {
    await started?.close()
    await rmTempRoot(t.root)
  }
})
