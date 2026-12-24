import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
}

test('canvas-bench mounts the native engine and toolbar', async () => {
  await expect(page.locator('.nce-root')).toBeVisible()
  await expect(page.locator('[data-testid="native-toolbar-ink"]')).toBeVisible()
})

test('note tool places a note', async () => {
  await resetCanvas()
  await page.keyboard.press('n')
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 160)
  await page.waitForTimeout(200)
  const count = await page.locator('.nce-shape[data-type="note"]').count()
  expect(count).toBeGreaterThan(0)
})

test('arrow tool drag creates an SVG path', async () => {
  await resetCanvas()
  await page.keyboard.press('a')
  await expect.poll(async () => page.evaluate(() => window.__canvasStore?.().currentTool)).toBe('arrow')
  await page.mouse.move(320, 280)
  await page.mouse.down()
  await page.mouse.move(520, 280)
  await page.mouse.up()
  await page.waitForTimeout(300)
  expect(await page.locator('.nce-arrow-layer path').count()).toBeGreaterThan(0)
})

test('copy then paste duplicates a selected note', async () => {
  await resetCanvas()
  const before = await page.locator('.nce-shape').count()
  const note = page.locator('.nce-shape[data-type="note"]').first()
  await note.click()
  await page.keyboard.press('ControlOrMeta+c')
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForTimeout(300)
  const after = await page.locator('.nce-shape').count()
  expect(after).toBeGreaterThan(before)
})

test('select all outlines each shape even when the group box is off-screen', async () => {
  await resetCanvas()
  // Zoom in so the board is bigger than the view: the group box edges leave the screen.
  await page.evaluate(() => window.__canvasStore().setCamera({ x: -300, y: -200, z: 3 }))
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 20, box.y + box.height - 120)
  await page.keyboard.press('ControlOrMeta+a')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().selectedIds.size)).toBeGreaterThan(1)
  const outlines = page.locator('.nce-selection-layer [data-selection-member]')
  await expect.poll(() => outlines.count()).toBeGreaterThan(0)
  // Every outline drawn is on screen; off-screen members are skipped.
  const allOnScreen = await outlines.evaluateAll((els) => els.every((el) => {
    const r = el.getBoundingClientRect()
    return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
  }))
  expect(allOnScreen).toBe(true)
  await page.screenshot({ path: proofPath('select-all-zoomed.png') })
  await page.evaluate(() => window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 }))
  await page.keyboard.press('ControlOrMeta+a')
  await page.screenshot({ path: proofPath('select-all.png') })
  await page.keyboard.press('Escape')
})

test('1k stress bench culls offscreen shapes', async () => {
  await page.goto('/canvas-bench?stress=1000')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.waitForSelector('[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect.poll(async () => {
    return page.evaluate(() => Object.keys(window.__canvasStore?.().shapes || {}).length)
  }).toBeGreaterThanOrEqual(1000)
  const stats = await page.evaluate(() => {
    const store = window.__canvasStore?.()
    return {
      storeCount: Object.keys(store?.shapes || {}).length,
      visible: window.__a6VisibleShapeCount,
      painted: document.querySelectorAll('.nce-shape').length,
    }
  })
  expect(stats.storeCount).toBeGreaterThanOrEqual(1000)
  expect(stats.visible).toBeLessThan(stats.storeCount)
  expect(stats.painted).toBeLessThan(400)
  expect(stats.painted).toBeGreaterThan(0)
})

test('Em panel opens with a key empty-state', async () => {
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.locator('[data-testid="em-toggle"]').click()
  await expect(page.locator('[data-testid="em-panel"]')).toBeVisible()
  await expect(page.locator('[data-testid="em-needs-key"]')).toBeVisible()
  await expect(page.locator('[data-testid="em-needs-key"]').getByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
  await expect(page.locator('.em-panel__tabs')).toHaveCount(0)
  await expect(page.locator('[data-testid="em-header"]')).not.toContainText('Board')
  await expect(page.locator('[data-testid="em-header"]')).not.toContainText('Memory')
})

test('runtime-down banner stays up until reconnect', async () => {
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.evaluate(() => window.__setRuntimeDown?.(true))
  await expect(page.locator('[data-testid="runtime-down-banner"]')).toBeVisible()
  await expect(page.locator('[data-testid="runtime-down-banner"]')).toContainText('replay')
  await page.evaluate(() => window.__setRuntimeDown?.(false))
  await expect(page.locator('[data-testid="runtime-down-banner"]')).toHaveCount(0)
})
