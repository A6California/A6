import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'

test.describe('screenshot bar', () => {
  test('home canvas', async ({ page }) => {
    // A fixed empty board isolates this screenshot from other tests' saved Home notes.
    await page.route('**/api/canvas/load?*', route => route.fulfill({ json: {
      found: true, rev: 0, snapshot: { version: 2, shapes: {}, pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }, currentPageId: 'page-1', camera: { x: 0, y: 0, z: 1 } },
    } }))
    await page.route('**/api/canvas/list', route => route.fulfill({ json: { boards: [] } }))
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await page.waitForSelector('[data-testid="native-toolbar-ink"]')
    await expect(page).toHaveScreenshot('home-canvas.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    })
  })

  test('product chrome has no bench nav', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await openNav(page)
    await expect(page.locator('[data-testid="persistent-sidebar"]')).toBeVisible()
    await expect(page.locator('[data-testid="sidebar-home"]')).toContainText('Inbox')
    await expect(page.locator('.app-nav')).toHaveCount(0)
    await expect(page.locator('[data-testid="persistent-sidebar"]')).not.toContainText('Bench')
  })

  test('muse empty state', async ({ page }) => {
    await page.goto('/canvas-bench')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await page.locator('[data-testid="em-toggle"]').click()
    await expect(page.locator('[data-testid="em-panel"]')).toBeVisible()
    await expect(page.locator('[data-testid="em-needs-key"]')).toBeVisible()
    await expect(page).toHaveScreenshot('em-needs-key.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    })
  })
})
