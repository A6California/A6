import { expect, test } from '@playwright/test'

// Stop ends the turn on the server, which closes the stream. The browser must not
// log the turn's request as failed (net::ERR_ABORTED) when that is how it ended.
test('Stop ends the turn without a failed request in the console', async ({ page }) => {
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  let pending
  await page.route('**/api/muse/v2', (route) => { pending = route })
  await page.route('**/api/muse/stop', async (route) => {
    await route.fulfill({ json: { stopped: true } })
    await pending?.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"done","aborted":true}\n\n' })
  })
  const failed = []
  page.on('requestfailed', (request) => { if (request.url().includes('/api/muse/v2')) failed.push(request.failure()?.errorText) })

  await page.goto('/home')
  await page.getByTestId('em-toggle').click()
  const input = page.getByRole('textbox', { name: 'Message Em' })
  await input.fill('Start something long')
  await input.press('Enter')
  await expect.poll(() => Boolean(pending)).toBe(true)
  await page.getByTestId('em-stop-button').click()
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByText('Stopped').first()).toBeVisible()
  expect(failed).toEqual([])
})
