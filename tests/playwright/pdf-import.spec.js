import { expect, test } from '@playwright/test'

test('imports a real PDF page to a readable vault-backed canvas image', async ({ browser, page }) => {
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const printable = await browser.newPage()
  await printable.goto('data:text/html,<h1>PDF import smoke test</h1><p>One local page.</p>')
  const pdf = await printable.pdf({ format: 'A4' })
  await printable.close()

  await page.goto('/home')
  await expect(page.locator('body')).not.toBeEmpty()
  expect(await page.locator('.vite-error-overlay').count()).toBe(0)
  await expect(page.locator('.nce-root')).toBeVisible()
  await page.locator('input[accept*="pdf"]').setInputFiles({
    name: 'smoke.pdf',
    mimeType: 'application/pdf',
    buffer: pdf,
  })

  await expect.poll(async () => page.evaluate(() =>
    Object.values(window.__canvasStore?.().shapes || {})
      .some((shape) => shape.type === 'image'
        && shape.props?.alt === 'smoke.pdf page 1'
        && /^a6-asset:\/\/[a-f0-9]{64}$/.test(shape.props.src)),
  ), { timeout: 30_000 }).toBe(true)

  const src = await page.evaluate(() => Object.values(window.__canvasStore?.().shapes || {})
    .find((shape) => shape.props?.alt === 'smoke.pdf page 1')?.props.src)
  const asset = await page.request.get(`/a6-asset/${src.slice('a6-asset://'.length)}`)
  expect(asset.ok()).toBe(true)
  expect(asset.headers()['content-type']).toBe('image/jpeg')
  await expect(page.locator('.nce-shape[data-type="image"]')).toBeVisible()
  await page.screenshot({ path: 'test-results/pdf-import-after.png' })
  expect(pageErrors).toEqual([])
})
