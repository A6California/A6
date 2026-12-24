import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * A comment pin's hover preview stays inside the canvas: near the Em panel it
 * opens to the left of the pin, near the top it opens below, so the panel or
 * the window edge never cuts it off.
 */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })

const COMMENT = 'can you use this paper to visualize the exact feedback loop they are referring to with steps'

async function stubEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      // Em never answers here; the comment only needs to exist.
      return Promise.resolve(new Response(new ReadableStream(), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
}

async function dropPinOn(page, note, at) {
  const box = await page.locator(`[data-id="${note}"]`).first().boundingBox()
  await page.evaluate(() => window.__canvasStore().setCurrentTool('comment'))
  await page.mouse.click(box.x + at.x, box.y + at.y)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('select'))
  const input = page.getByTestId('comment-composer-input')
  await input.fill(COMMENT)
  await input.press('Enter')
  await expect(page.getByTestId('comment-card')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)
}

async function previewInsideLayer(page) {
  return page.evaluate(() => {
    const layer = document.querySelector('.nce-comment-layer').getBoundingClientRect()
    const card = document.querySelector('.nce-comment-pin:hover .nce-comment-pin__card').getBoundingClientRect()
    return card.left >= layer.left && card.right <= layer.right && card.top >= layer.top && card.bottom <= layer.bottom
  })
}

async function cropAround(page, pin, name) {
  // Wait out the fade-in so the picture shows the preview as people see it.
  await expect.poll(() => pin.locator('.nce-comment-pin__card').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  const box = await pin.boundingBox()
  await page.screenshot({ path: proofPath(name), clip: { x: Math.max(0, box.x - 380), y: Math.max(0, box.y - 120), width: 780, height: 240 } })
}

test('pin hover preview flips away from the Em panel and the top edge', async ({ page }) => {
  await stubEm(page)
  await page.goto(`/project/pin-preview-${Date.now().toString(36)}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'pp-edge', type: 'note', x: 780, y: 160, w: 300, h: 300, props: { color: 'yellow', content: 'Recursive self-improvement and the pace of AI progress', fontSize: 20 } })
    store.addShape({ id: 'pp-top', type: 'note', x: 120, y: 20, w: 300, h: 200, props: { color: 'blue', content: 'Near the top', fontSize: 20 } })
  })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-panel')).toBeVisible()

  await dropPinOn(page, 'pp-top', { x: 40, y: 30 })
  await dropPinOn(page, 'pp-edge', { x: 40, y: 240 })
  await page.mouse.click(40, 700)

  const pins = page.getByTestId('comment-pin')
  await expect(pins).toHaveCount(2)

  // Near the Em panel: opens to the left of the pin, fully on the canvas.
  const edgePin = pins.nth(1)
  await edgePin.hover()
  await expect(edgePin.locator('.nce-comment-pin__card')).toBeVisible()
  await expect(edgePin.locator('.nce-comment-pin__card')).toHaveClass(/nce-comment-pin__card--left/)
  await expect.poll(() => previewInsideLayer(page)).toBe(true)
  await cropAround(page, edgePin, 'comment-pin-preview-edge.png')

  // Near the top: opens below the pin.
  const topPin = pins.nth(0)
  await topPin.hover()
  await expect(topPin.locator('.nce-comment-pin__card')).toHaveClass(/nce-comment-pin__card--below/)
  await expect.poll(() => previewInsideLayer(page)).toBe(true)
  await cropAround(page, topPin, 'comment-pin-preview-top.png')
})
