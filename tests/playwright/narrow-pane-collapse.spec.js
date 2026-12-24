/**
 * Narrow windows (< 1024px) keep at most one side pane open at a time,
 * both when resizing down from desktop with multiple panes open and when
 * toggling between Sidebar, Notes, and Em while narrow.
 */
import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1440, height: 900 } })

test('resizing to a narrow window collapses competing panes and keeps Em usable', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })

  const created = await (await page.request.post('/api/canvas/create', { data: { title: 'Narrow Pane Check' } })).json()
  await page.goto(`/project/${created.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))

  // Add a document and open it in Notes, plus open Sidebar and Em at desktop width.
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'doc-narrow',
      type: 'document',
      x: 240,
      y: 160,
      w: 420,
      h: 320,
      props: { title: 'Narrow check', content: '<h1>Narrow check</h1><p>Keep the canvas readable.</p>' },
    })
  })
  await page.locator('[data-id="doc-narrow"]').waitFor({ state: 'visible', timeout: 10_000 })
  const docBox = await page.locator('[data-id="doc-narrow"]').boundingBox()
  await page.mouse.click(docBox.x + docBox.width / 2, docBox.y + 40, { button: 'right' })
  await page.getByTestId('nce-ctx-open-in-notes').click()
  await expect(page.locator('.notes-pane')).toBeVisible()

  await openNav(page)
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()

  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-panel')).toBeVisible()

  // Resize down to 860x560: Sidebar and Notes collapse; most-recently opened Em stays open and unclipped.
  await page.setViewportSize({ width: 860, height: 560 })
  await expect(page.getByTestId('persistent-sidebar')).toBeHidden()
  await expect(page.locator('.notes-pane')).toBeHidden()
  await expect(page.getByTestId('em-panel')).toBeVisible()

  const emBox = await page.getByTestId('em-panel').boundingBox()
  const canvasBox = await page.locator('.nce-root').boundingBox()
  expect(emBox.x + emBox.width).toBeLessThanOrEqual(862)
  expect(canvasBox.width).toBeGreaterThanOrEqual(420)
  await page.screenshot({ path: proofPath('narrow-pane-collapse-after.png') })

  // Switching to Notes while narrow closes Em.
  await page.locator('[data-testid="notes-toggle"], button[aria-label*="Notes" i]').first().click()
  await expect(page.locator('.notes-pane')).toBeVisible()
  await expect(page.getByTestId('em-panel')).toBeHidden()

  // Switching to Sidebar while narrow closes Notes.
  await page.getByTestId('sidebar-toggle').click()
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  await expect(page.locator('.notes-pane')).toBeHidden()
})
