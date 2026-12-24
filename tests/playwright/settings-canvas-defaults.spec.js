/**
 * Settings → Canvas: pick how new items start, and the board's tools follow.
 */
import { expect, test } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

test('Canvas defaults: a pick is saved, shows in the preview, and new arrows and stickies use it', async ({ page }) => {
  try {
    await page.goto('/settings/canvas')
    await expect(page.getByTestId('settings-canvas')).toBeVisible()
    const path = page.getByTestId('canvas-default-arrow-path')
    await expect(path).toHaveValue('curved')
    await expect(path.locator('option')).toHaveText(['Straight', 'Curved (A6 default)', 'Elbow'])

    await path.selectOption('elbow')
    await page.getByTestId('canvas-default-arrow-line').selectOption('solid')
    await page.getByTestId('canvas-default-sticky-color').getByRole('button').click()
    await page.locator('.a6-cp-popover [data-color="#E9CEE5"]').click()
    await page.keyboard.press('Escape')
    await page.getByTestId('canvas-default-shape-fill').getByRole('button').click()
    await page.locator('.a6-cp-popover [data-color="#A8D5BA"]').click()
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await page.request.get('/api/canvas/defaults').then((r) => r.json())).defaults).toEqual({
      arrow: { routing: 'elbow', dash: 'solid' },
      sticky: { color: '#E9CEE5' },
      shape: { fill: '#A8D5BA' },
    })
    const background = page.getByTestId('canvas-default-background')
    await expect(background).toHaveValue('')
    await background.selectOption('dots')
    await expect.poll(async () => (await page.request.get('/api/canvas/view?canvasId=project:never-opened').then((r) => r.json())).lastBackground).toBe('dots')
    await expect(page.getByTestId('canvas-preview-arrow')).toHaveAttribute('d', /L 184 98/)
    await expect(page.getByTestId('canvas-preview-sticky')).toHaveAttribute('fill', '#E9CEE5')
    await page.screenshot({ path: proofPath('settings-canvas-background.png') })
    await page.getByTestId('settings-pane').evaluate((pane) => pane.scrollTo({ top: 0 }))
    await page.screenshot({ path: proofPath('settings-canvas-defaults.png') })

    await page.goto(BENCH_PATH)
    await page.waitForSelector('.nce-root', { timeout: 20000 })
    await expect.poll(() => page.evaluate(() => window.__canvasStore().getToolStyle('arrow').routing)).toBe('elbow')
    expect(await page.evaluate(() => window.__canvasStore().getToolStyle('primitive').fill)).toBe('#A8D5BA')

    // The bench loads its sample shapes a moment after it mounts, and loading
    // them clears the board first. Wait for them, or a sticky placed before
    // they arrive is deleted with everything else.
    await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBeGreaterThan(0)

    // Place a sticky with the tool: it starts in the picked colour. The new
    // sticky opens for typing.
    await page.evaluate(() => window.__canvasStore().setCurrentTool('sticky'))
    // Wait until the board shows the sticky tool as picked, as a person would
    // see before clicking. A click sent before the board has caught up is read
    // with the old pointer tool: it lands on the sample shape in the middle
    // and opens that for typing, and no sticky is placed.
    await expect(page.getByRole('button', { name: 'Sticky', pressed: true })).toBeVisible()
    const box = await page.locator('.nce-root').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(() => page.evaluate(() => {
      const store = window.__canvasStore()
      const shape = store.editingId ? store.shapes[store.editingId] : null
      return shape?.props?.variant === 'sticky' ? shape.props.color : null
    })).toBe('#E9CEE5')

    await page.goto('/settings/canvas')
    await page.getByTestId('canvas-defaults-reset').click()
    await expect(page.getByTestId('canvas-default-arrow-path')).toHaveValue('curved')
    await expect(page.getByTestId('canvas-defaults-reset')).toBeDisabled()
  } finally {
    // The vault is shared with the other specs: leave A6's own defaults.
    await page.request.post('/api/canvas/defaults', { data: { reset: true } })
  }
})
