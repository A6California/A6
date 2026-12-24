import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

// A stuck font request makes Playwright wait for document.fonts.ready until the
// whole test hits its limit. The proof shots do not compare pixels.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1' // env-check: ignore

async function shot(target, name) {
  const options = { path: proofPath(name), timeout: 15_000, animations: 'disabled' }
  if (typeof target.goto === 'function') {
    await target.screenshot({ ...options, fullPage: false })
    return
  }
  await target.screenshot(options).catch((error) => {
    console.warn(`proof shot skipped (${name}): ${error.message}`)
  })
}

async function shut(started, fixture) {
  // close() waits for every socket. A capture browser or a live event stream
  // can hold one open until the test limit. Drop them, then stop waiting.
  started?.server?.closeAllConnections?.()
  fixture.server.closeAllConnections?.()
  await Promise.race([
    (async () => {
      await started?.close()
      await new Promise((resolve) => fixture.server.close(resolve))
    })(),
    new Promise((resolve) => setTimeout(resolve, 8_000)),
  ])
}

/**
 * A grid page, then the tall crops and the page's own image files.
 * The model is scripted. No live spend.
 */

function solidPng(width, height, rgb) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (width * y + x) << 2
      png.data[i] = rgb[0]
      png.data[i + 1] = rgb[1]
      png.data[i + 2] = rgb[2]
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

const TILES = {
  '/tile-one.png': solidPng(72, 96, [196, 90, 42]),
  '/tile-two.png': solidPng(72, 96, [42, 110, 90]),
  '/tile-three.png': solidPng(72, 96, [42, 70, 140]),
}

const PAGE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Grid</title></head>
<body style="margin:0;background:#111;font-family:Georgia,serif">
  <nav style="height:64px;background:#1f4d3a;color:#fff;line-height:64px;padding:0 24px">Magazine</nav>
  <main style="padding:48px">
    <img alt="Tile one" src="/tile-one.png" width="1100" height="360" style="display:block;width:1100px;height:360px" />
    <img alt="Tile two" src="/tile-two.png" width="1100" height="360" style="display:block;width:1100px;height:360px;margin-top:24px" />
    <img alt="Tile three" src="/tile-three.png" width="1100" height="360" style="display:block;width:1100px;height:360px;margin-top:24px" />
  </main>
</body></html>`

function startFixture() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const file = TILES[req.url]
      if (file) {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': file.length })
        res.end(file)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(PAGE)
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

function readPng(path) {
  return PNG.sync.read(readFileSync(path))
}

async function frameBoard(page) {
  await page.locator('.nce-root').click({ position: { x: 12, y: 12 }, force: true })
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(400)
}

test('a grid becomes tall crops, and just-the-images places the files', async ({ page }) => {
  test.setTimeout(240_000)
  const t = await tempCtx()
  const fixture = await startFixture()
  let started = null
  let round = 0
  try {
    page.setDefaultTimeout(20_000)
    page.setDefaultNavigationTimeout(30_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(fixture.url)
    await shot(page, 'capture-grid-full.png')
    const full = readPng(proofPath('capture-grid-full.png'))
    expect(full.width).toBeGreaterThan(full.height)

    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Page images' }, t.ctx)
    started = await startServer(t.vault, {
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
              id: 'closer',
              name: 'capture_page',
              arguments: { urls: [fixture.url], title: 'Closer', target: 'closer' },
            }],
          }
        }
        if (round === 2) return { content: 'The tall crops are on the board.', toolCalls: [] }
        if (round === 3) {
          return {
            content: '',
            toolCalls: [{
              id: 'files',
              name: 'capture_page',
              arguments: { urls: [fixture.url], title: 'Files', target: 'assets' },
            }],
          }
        }
        return { content: 'The page image files are on the board.', toolCalls: [] }
      },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/page-images`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill(`Look closer at the tiles on ${fixture.url}`)
    await input.press('Enter')

    const crop = page.locator('img[alt^="Subject."]')
    await expect(crop.first()).toBeAttached({ timeout: 45_000 })
    await frameBoard(page)
    await expect(crop.first()).toBeVisible({ timeout: 15_000 })
    const cropSize = await crop.first().evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }))
    expect(cropSize.h).toBeGreaterThan(cropSize.w)
    expect(cropSize.w).toBeLessThan(800)
    await shot(crop.first(), 'capture-grid-portrait.png')

    await input.fill('just the images, not screenshots')
    await input.press('Enter')
    const file = page.locator('img[alt="Tile one"]')
    await expect(file.first()).toBeAttached({ timeout: 45_000 })
    await frameBoard(page)
    const fileSize = await file.first().evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight }))
    expect(fileSize).toEqual({ w: 72, h: 96 })
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('image files')
    expect(round).toBeGreaterThanOrEqual(4)
    await shot(page, 'page-image-assets.png')
  } finally {
    // Both servers wait until the page's sockets end. Drop the page first.
    await page.close().catch(() => {})
    await shut(started, fixture)
    await rmTempRoot(t.root)
  }
})
