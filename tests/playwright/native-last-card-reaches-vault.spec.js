/**
 * Deleting the last card must reach the vault. An empty save used to be
 * dropped, so the cloud copy kept the card.
 *
 * Route: /canvas-bench?cloud=1 (native canvas, vault save on).
 */
import { expect, test } from '@playwright/test'

test('deleting the last card reaches the vault', async ({ page }) => {
  const saves = []
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().includes('/api/canvas/save')) return
    saves.push(req.postData() || '')
  })

  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
  })
  await page.goto('/canvas-bench?test=1&cloud=1&canvasId=last-card-vault')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => window.__canvasStore)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'only',
      type: 'note',
      x: 80,
      y: 80,
      w: 220,
      h: 180,
      props: { content: 'last card', color: 'yellow' },
    })
  })

  await expect.poll(() => saves.some((body) => body.includes('last card')), { timeout: 15000 }).toBe(true)

  const beforeDelete = saves.length
  await page.evaluate(() => window.__canvasStore().deleteShape('only'))

  await expect.poll(() => saves.slice(beforeDelete).some((body) => {
    try {
      const json = JSON.parse(body)
      return json.snapshot && Object.keys(json.snapshot.shapes || {}).length === 0
    } catch {
      return false
    }
  }), { timeout: 15000 }).toBe(true)
})
