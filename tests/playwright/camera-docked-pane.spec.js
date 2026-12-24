/**
 * Camera moves frame to the canvas, not the window (Espen, Nov 15 2026: a new
 * page's right column sat under the docked Em pane). A 1440-wide window with
 * a 360px pane on the right leaves a 1080-wide canvas; zooming to the page
 * must keep the whole page inside it.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

const PANE = 360
const PAGE = { id: 'page-1', type: 'frame', x: 1400, y: 300, w: 1500, h: 900, props: { name: 'Crew behind the curtain' } }
const COLUMNS = [0, 1, 2].map((i) => ({ id: `col-${i + 1}`, type: 'note', x: 1460 + i * 480, y: 420, w: 420, h: 700, props: { content: `Column ${i + 1}`, color: ['yellow', 'green', 'blue'][i], variant: 'sticky' } }))

async function setUp(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  // A docked pane: the canvas element ends where the pane begins.
  await page.addStyleTag({ content: `.nce-root { width: calc(100vw - ${PANE}px) !important; right: auto !important; } #fake-pane { position: fixed; top: 0; right: 0; width: ${PANE}px; height: 100vh; background: #ece8f5; border-left: 1px solid #c9c2dc; z-index: 9999; font: 14px system-ui; padding: 16px; box-sizing: border-box; }` })
  await page.evaluate(() => { const pane = document.createElement('div'); pane.id = 'fake-pane'; pane.textContent = 'Em'; document.body.appendChild(pane) })
  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    for (const shape of shapes) store.addShape(shape)
    store.setCamera({ x: 0, y: 0, z: 0.5 })
  }, [PAGE, ...COLUMNS])
  await expect.poll(() => page.evaluate(() => document.querySelector('.nce-root').getBoundingClientRect().width)).toBe(1440 - PANE)
}

// The page's screen box after the camera settles.
const pageOnScreen = (page) => page.evaluate(({ x, y, w, h }) => {
  const { camera } = window.__canvasStore()
  return { left: (x + camera.x) * camera.z, top: (y + camera.y) * camera.z, right: (x + w + camera.x) * camera.z, bottom: (y + h + camera.y) * camera.z }
}, PAGE)

test('before: framing to the window puts the page under the pane', async ({ page }) => {
  await setUp(page)
  await page.evaluate(() => window.__canvasStore().zoomToShapes(['page-1'], window.innerWidth, window.innerHeight))
  await page.waitForTimeout(900)
  expect((await pageOnScreen(page)).right).toBeGreaterThan(1440 - PANE)
  await page.screenshot({ path: proofPath('camera-docked-pane-before.png') })
})

test('after: framing to the canvas keeps the whole page beside the pane', async ({ page }) => {
  await setUp(page)
  await page.evaluate(() => window.__canvasStore().zoomToShapes(['page-1']))
  await page.waitForTimeout(900)
  const box = await pageOnScreen(page)
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeLessThanOrEqual(1440 - PANE)
  expect(box.bottom).toBeLessThanOrEqual(900)
  await page.screenshot({ path: proofPath('camera-docked-pane-after.png') })
})
