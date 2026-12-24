/**
 * A hidden or closed tab must save before the debounce. The cloud save
 * otherwise waits about 3.5s, which a closed tab never gets.
 *
 * Route: /canvas-bench?cloud=1 (native canvas, vault save on).
 */
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'

function boardFile(canvasId) {
  return `${VAULT}/canvases/projects/${canvasId}.json`
}

async function openBench(page, canvasId) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    const orig = navigator.sendBeacon.bind(navigator)
    navigator.sendBeacon = (url, data) => {
      const read = data && typeof data.text === 'function'
        ? data.text()
        : Promise.resolve(String(data || ''))
      window.__beaconBodies = window.__beaconBodies || []
      read.then((text) => window.__beaconBodies.push(text))
      return orig(url, data)
    }
  })
  await page.goto(`/canvas-bench?test=1&cloud=1&canvasId=${canvasId}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore)
}

async function addNote(page, content) {
  await page.evaluate((text) => {
    window.__canvasStore().addShape({
      id: 'only',
      type: 'note',
      x: 80,
      y: 80,
      w: 220,
      h: 180,
      props: { content: text, color: 'yellow' },
    })
  }, content)
}

async function vaultHas(canvasId, phrase) {
  try {
    const file = await readFile(boardFile(canvasId), 'utf8')
    return file.includes(phrase)
  } catch {
    return false
  }
}

test('hiding the tab saves the board without waiting for the debounce', async ({ page }) => {
  await openBench(page, 'hide-vault')
  await addNote(page, 'typed then hidden')
  const started = Date.now()
  await page.evaluate(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    if (document.visibilityState !== 'hidden') throw new Error('visibilityState did not stick')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(async () => {
    const bodies = await page.evaluate(() => window.__beaconBodies || [])
    const sent = bodies.some((body) => body.includes('typed then hidden'))
    const stored = await vaultHas('hide-vault', 'typed then hidden')
    if (sent && stored) return 'ok'
    return `sent=${sent} stored=${stored} body=${(bodies[0] || '').slice(0, 120)}`
  }, { timeout: 2500 }).toBe('ok')
  expect(Date.now() - started).toBeLessThan(2500)
})

test('closing the tab saves the board without waiting for the debounce', async ({ page }) => {
  await openBench(page, 'close-vault')
  await addNote(page, 'typed then closed')
  const started = Date.now()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(async () => {
    const bodies = await page.evaluate(() => window.__beaconBodies || [])
    const sent = bodies.some((body) => body.includes('typed then closed'))
    const stored = await vaultHas('close-vault', 'typed then closed')
    if (sent && stored) return 'ok'
    return `sent=${sent} stored=${stored} body=${(bodies[0] || '').slice(0, 120)}`
  }, { timeout: 2500 }).toBe('ok')
  expect(Date.now() - started).toBeLessThan(2500)
})

/**
 * A6-629. On a Mac, A6 counts as hidden whenever another app covers it. The
 * save made on hiding must leave the window knowing the board's new version.
 * When it did not, the next ordinary save took the window's own earlier save
 * for "another window changed this board", stopped saving, and every edit
 * after that lived only in memory until the board was reloaded and lost.
 */
test('edits after the window was covered and shown again still reach the folder', async ({ page }) => {
  const board = `hide-then-edit-${Date.now()}`
  await openBench(page, board)
  await addNote(page, 'before covered')
  await page.evaluate(() => {
    window.__setVisibility = (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    window.__setVisibility('hidden')
  })
  await expect.poll(() => vaultHas(board, 'before covered'), { timeout: 5000 }).toBe(true)
  await page.evaluate(() => window.__setVisibility('visible'))

  await page.evaluate(() => {
    window.__canvasStore().addShape({ id: 'after', type: 'note', x: 400, y: 80, w: 220, h: 180, props: { content: 'after shown again', color: 'yellow' } })
  })
  await expect.poll(() => vaultHas(board, 'after shown again'), { timeout: 12_000 }).toBe(true)
  await expect(page.getByTestId('sync-conflict-banner')).toHaveCount(0)
})
