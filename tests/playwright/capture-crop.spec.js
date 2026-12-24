import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { capturePages } from '../../server/agent-v2/fetchers/capturePage.js'
import { proofPath } from './helpers/proof.js'

/**
 * Subject crop against the full first screen. The model is scripted.
 * No live spend. The fixture page is local.
 */

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/capture/page.html')

function heroPng() {
  const png = new PNG({ width: 960, height: 540 })
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (png.width * y + x) << 2
      png.data[i] = 224
      png.data[i + 1] = 122
      png.data[i + 2] = 61
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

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
      const html = await htmlPromise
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

function orangeCount(path) {
  const png = PNG.sync.read(readFileSync(path))
  let count = 0
  for (let y = 0; y < png.height; y += 3) {
    for (let x = 0; x < png.width; x += 3) {
      const i = (png.width * y + x) << 2
      const r = png.data[i]
      const g = png.data[i + 1]
      const b = png.data[i + 2]
      if (r > 200 && g < 160 && b < 100 && r > g + 50) count += 1
    }
  }
  return count
}

async function frameBoard(page) {
  await page.locator('.nce-root').click({ position: { x: 12, y: 12 }, force: true })
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(500)
}

test('capturePages returns on the cookie-wall fixture within the bound', async ({ page }) => {
  test.setTimeout(40_000)
  page.setDefaultTimeout(10_000)
  page.setDefaultNavigationTimeout(10_000)
  const fixture = await startFixture()
  try {
    // Tool first, while this page is still blank. A second browser sitting on
    // the wall at the same time is what pushed the combined test into the cap.
    const captureStarted = Date.now()
    const [toolPage] = await capturePages([fixture.url], {
      allowLoopback: true,
      target: 'subject',
    })
    expect(Date.now() - captureStarted).toBeLessThan(20_000)
    expect(toolPage.status).toBe('captured')
    expect(toolPage.reason).not.toBe('screenshot-timeout')
    expect(toolPage.fold?.length).toBeGreaterThan(100)

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(fixture.url, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    await page.getByText('Accept all cookies').waitFor()
    const cover = await page.evaluate(() => {
      const hit = document.elementFromPoint(200, 200)
      const wall = hit && hit.closest ? hit.closest('.wall') : null
      const style = wall ? getComputedStyle(wall) : null
      const rect = wall ? wall.getBoundingClientRect() : null
      return {
        wall: Boolean(wall),
        bg: style ? style.backgroundColor : '',
        width: rect ? rect.width : 0,
        height: rect ? rect.height : 0,
      }
    })
    expect(cover.wall).toBe(true)
    expect(cover.width).toBeGreaterThan(1400)
    expect(cover.height).toBeGreaterThan(800)
    expect(cover.bg).toMatch(/rgba?\(\s*0\s*,\s*0\s*,\s*0/)
  } finally {
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})

test('subject crop leaves out the cookie wall that covers the full page', async ({ page }) => {
  test.setTimeout(120_000)
  page.setDefaultTimeout(15_000)
  page.setDefaultNavigationTimeout(15_000)
  const t = await tempCtx()
  const fixture = await startFixture()
  let started = null
  let round = 0
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Capture crop' }, t.ctx)
    started = await Promise.race([
      startServer(t.vault, {
        ...t.ctx,
        port: 0,
        env: { ...t.env, A6_CAPTURE_PAGES: '1', A6_PORT: '' },
        emActionTimeoutMs: 30_000,
        allowLoopback: true,
        jevFetch: async () => { throw new Error('offline') },
        llm: async () => {
          round += 1
          if (round === 1) {
            return {
              content: '',
              toolCalls: [{
                id: 'crop1',
                name: 'capture_page',
                arguments: { urls: [fixture.url], title: 'Subject', target: 'subject' },
              }],
            }
          }
          return { content: 'The subject crop is on the board.', toolCalls: [] }
        },
      }),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('startServer exceeded 45s')), 45_000)
      }),
    ])

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/capture-crop`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill(`Capture the subject of ${fixture.url}`)
    await input.press('Enter')

    const shot = page.locator('img[alt^="Subject."]')
    await expect(shot.first()).toBeAttached({ timeout: 25_000 })
    await frameBoard(page)
    await expect(shot.first()).toBeVisible({ timeout: 10_000 })
    // The subject of a wide hero is a tall window, about three quarters of its height.
    await expect.poll(async () => shot.first().evaluate((img) => img.naturalWidth)).toBeGreaterThan(300)
    const size = await shot.first().evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }))
    expect(size.h).toBeGreaterThan(size.w)
    expect(size.w).toBeLessThan(1200)
    expect(size.h).toBeLessThan(800)
    expect(size.h).toBeGreaterThan(180)

    const cropPath = proofPath('capture-subject-crop.png')
    await shot.first().screenshot({ path: cropPath, animations: 'disabled', timeout: 10_000 })
    expect(orangeCount(cropPath)).toBeGreaterThan(500)

    await page.screenshot({
      path: proofPath('capture-subject-board.png'),
      fullPage: false,
      animations: 'disabled',
      timeout: 8_000,
    })
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('subject crop')
    expect(round).toBeGreaterThanOrEqual(2)
  } finally {
    await Promise.race([
      started?.close?.() ?? Promise.resolve(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    await new Promise((resolve) => fixture.server.close(resolve))
    await rmTempRoot(t.root)
  }
})
