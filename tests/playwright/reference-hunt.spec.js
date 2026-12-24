import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * Grouped reference hunt on an open board. Search and capture are stubbed.
 * The model is scripted. No live spend.
 */

function png(seed = 1) {
  const width = 640
  const height = 400
  const image = new PNG({ width, height })
  // Distinct non-blank 8x5 patch grid per URL so frameCheck and perceptual dedup keep each source.
  const cols = 8
  const rows = 5
  const cellW = width / cols
  const cellH = height / rows
  const colors = Array.from({ length: cols * rows }, (_, i) => {
    const h = Math.imul(seed * 2654435761 ^ (i + 1) * 2246822519, 3266489917) >>> 0
    return [30 + (h & 0xcf), 30 + ((h >>> 8) & 0xcf), 30 + ((h >>> 16) & 0xcf)]
  })
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(rows - 1, Math.floor(y / cellH))
    for (let x = 0; x < width; x += 1) {
      const col = Math.min(cols - 1, Math.floor(x / cellW))
      const [r, g, b] = colors[row * cols + col]
      const idx = (y * width + x) * 4
      image.data[idx] = r
      image.data[idx + 1] = g
      image.data[idx + 2] = b
      image.data[idx + 3] = 255
    }
  }
  return PNG.sync.write(image)
}

function searchResults() {
  return [
    { url: 'https://stock.example/sheet', title: 'Paper still life on cotton' },
    { url: 'https://desk.example/morning', title: 'Still life desk study' },
    { url: 'https://press.example/quiet', title: 'Quiet paper editorial' },
    { url: 'https://dawn.example/light', title: 'Quiet morning light' },
    { url: 'https://ink.example/type', title: 'Metal type specimen' },
    ...Array.from({ length: 12 }, (_, index) => ({
      url: `https://notes-${index}.example/n${index}`,
      title: `Notes alpha ${index}`,
      content: 'paper',
    })),
  ]
}

async function frameBoard(page) {
  await page.locator('.nce-root').click({ position: { x: 12, y: 12 }, force: true })
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(500)
}

test('a reference hunt groups keepers and asks which way to go', async ({ page }) => {
  test.setTimeout(60_000)
  const t = await tempCtx()
  let started = null
  let round = 0
  const allowed = new Set(searchResults().map((row) => row.url))
  const shots = new Map()
  const shotFor = (url) => {
    if (!shots.has(url)) shots.set(url, png(shots.size + 1))
    return shots.get(url)
  }
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Reference hunt' }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_CAPTURE_PAGES: '1', A6_PORT: '' },
      emActionTimeoutMs: 20_000,
      huntLimits: { minCast: 15, maxPages: 8 },
      search: async () => ({ results: searchResults() }),
      capture: async (urls) => {
        for (const url of urls) expect(allowed.has(url)).toBe(true)
        return urls.map((url) => ({
          url,
          finalUrl: url,
          status: 'captured',
          outlinks: [],
          crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shotFor(url) }],
        }))
      },
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        round += 1
        if (round === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'hunt1',
              name: 'reference_hunt',
              arguments: {
                brief: 'quiet paper still life',
                queries: ['quiet paper still life'],
                title: 'Quiet paper',
              },
            }],
          }
        }
        return { content: 'More like these, or less like that?', toolCalls: [] }
      },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.goto(`http://127.0.0.1:${started.port}/project/reference-hunt`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill('Hunt references for a quiet paper still life')
    await input.press('Enter')

    // The reply is after the tray is placed. Labels are attached text, not
    // document.body.innerText, which does not settle on this canvas.
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('More like these', { timeout: 30_000 })
    await page.waitForSelector('[data-canvas-ready="true"]', { timeout: 15_000 })
    await expect(page.getByText(/SUBJECTS/i).first()).toBeAttached()
    await expect(page.getByText(/NEAR MISSES/i).first()).toBeAttached()
    await expect(page.getByText(/Safe fit/).first()).toBeAttached()
    await frameBoard(page)
    await page.screenshot({ path: proofPath('reference-hunt-board.png'), fullPage: false })
    await expect(page.getByText(/SUBJECTS/i).first()).toBeAttached()
    await expect(page.getByText(/NEAR MISSES/i).first()).toBeAttached()
    await expect(page.getByText(/Safe fit/).first()).toBeAttached()
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('More like these')
    expect(round).toBeGreaterThanOrEqual(2)
  } finally {
    // close() waits until the board's sockets end. Drop the page first.
    await page.close().catch(() => {})
    await started?.close()
    await rmTempRoot(t.root)
  }
})
