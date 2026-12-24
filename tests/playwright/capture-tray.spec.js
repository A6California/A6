import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { captureToVault } from '../../src/commands/capture.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { proofPath } from './helpers/proof.js'

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/capture/page.html')
const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'
const APPDATA = process.env.A6_TEST_APPDATA || './tmp-appdata'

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

test('a captured reference lands in a staging tray', async ({ page }) => {
  test.setTimeout(90_000)
  const fixture = await startFixture()
  try {
    const ctx = {
      env: { ...process.env, A6_APPDATA: APPDATA, A6_VAULT: VAULT, HOME: process.env.HOME },
      platform: 'linux',
      place: 'file',
    }
    await createProjectBoard(VAULT, { title: 'capture-proof' }, ctx)
    const result = await captureToVault(VAULT, [fixture.url], {
      board: 'capture-proof',
      title: 'References',
      allowLoopback: true,
      ctx,
    })
    expect(result.pages).toHaveLength(1)
    expect(result.pages[0].status).toBe('captured')
    expect(result.pages[0].facts.title).toBe('Fixture Press')
    expect(result.pages[0].facts.h1).toBe('Quiet editorial')
    expect(result.pages[0].facts.fonts.h1).toMatch(/Iowan Old Style/)
    expect(result.pages[0].facts.visibleText).toContain('Fixture Press')
    expect(result.pages[0].facts.visibleText).not.toContain('Accept all cookies')
    expect(result.pages[0].hiddenOverlays).toBeGreaterThan(0)
    expect(result.pages[0].assets.fold).toMatch(/^a6-asset:\/\//)
    expect(result.pages[0].assets.full).toMatch(/^a6-asset:\/\//)
    expect(result.tray.href).toBe('/project/capture-proof')

    await page.goto('/project/capture-proof')
    await page.waitForSelector('.nce-root')
    const shot = page.locator('.nce-root img').first()
    await expect(shot).toBeVisible({ timeout: 20_000 })
    await expect(shot).toHaveAttribute('alt', /Quiet editorial/)
    await expect(page.getByText('Accept all cookies')).toHaveCount(0)
    await page.screenshot({ path: proofPath('capture-tray.png') })
  } finally {
    await new Promise((resolve) => fixture.server.close(resolve))
  }
})
