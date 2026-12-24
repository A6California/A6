/**
 * Native canvas — grid mode cycle (Shift+G)
 *
 * Route: /canvas-bench (DEV). Asserts data-a6-grid-mode cycles and persists per canvas.
 */

import { test, expect } from '@playwright/test'
import { BENCH_PATH, benchUrl } from './helpers/bench.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page.close()
})

test('Shift+G cycles grid mode cells → off → dots → page → pages → cells', async () => {
  await page.evaluate(() => {
    localStorage.removeItem('a6:native-grid-mode')
    localStorage.removeItem('a6:canvas-prefs:local:canvas-bench')
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(
    () => document.querySelector('.nce-root')?.hasAttribute('data-a6-grid-mode'),
    { timeout: 20000 },
  )
  await page.waitForTimeout(200)

  const root = page.locator('.nce-root')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'cells')

  // Focus the canvas without clicking a fixture's editable label.
  await root.focus()
  await page.keyboard.press('Shift+G')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'off')

  await page.keyboard.press('Shift+G')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'dots')

  await page.keyboard.press('Shift+G')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'page')

  await page.keyboard.press('Shift+G')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'pages')

  await page.keyboard.press('Shift+G')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'cells')

  expect(await page.locator('.nce-grid-cell-line').count()).toBeGreaterThan(0)
  await expect(page.locator('.nce-grid-dot').first()).toHaveCount(0)
})

async function waitForGridRoot(page) {
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(
    () => document.querySelector('.nce-root')?.hasAttribute('data-a6-grid-mode'),
    { timeout: 20000 },
  )
  return page.locator('.nce-root')
}

async function cycleGridTo(page, root, mode) {
  // Focus the canvas without clicking a fixture's editable label.
  await root.focus()
  for (let i = 0; i < 6; i++) {
    const current = await root.getAttribute('data-a6-grid-mode')
    if (current === mode) return
    await page.keyboard.press('Shift+G')
    await expect(root).not.toHaveAttribute('data-a6-grid-mode', current, { timeout: 5000 })
  }
  await expect(root).toHaveAttribute('data-a6-grid-mode', mode)
}

test('grid mode persists per canvas id', async () => {
  await page.evaluate(() => {
    localStorage.removeItem('a6:native-grid-mode')
    localStorage.removeItem('a6:canvas-prefs:local:grid-a')
    localStorage.removeItem('a6:canvas-prefs:local:grid-b')
  })

  await page.goto(benchUrl('canvasId=grid-a'), { waitUntil: 'domcontentloaded' })
  const root = await waitForGridRoot(page)
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'cells')
  await cycleGridTo(page, root, 'off')

  await page.goto(benchUrl('canvasId=grid-b'), { waitUntil: 'domcontentloaded' })
  await waitForGridRoot(page)
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'cells')
  await cycleGridTo(page, root, 'dots')

  await page.goto(benchUrl('canvasId=grid-a'), { waitUntil: 'domcontentloaded' })
  await waitForGridRoot(page)
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'off')

  await page.goto(benchUrl('canvasId=grid-b'), { waitUntil: 'domcontentloaded' })
  await waitForGridRoot(page)
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'dots')
})
