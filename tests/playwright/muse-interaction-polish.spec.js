import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'

test('Escape dismisses toolbar menus without hiding either panel', async ({ page }) => {
  await page.goto('/home')
  await openNav(page)
  await page.getByTestId('em-toggle').click()
  for (const label of ['Zoom controls', 'More', 'Style']) {
    const trigger = label === 'Zoom controls'
      ? page.locator('.nce-toolbar__zoom-chip')
      : page.getByRole('button', { name: label, exact: true })
    await trigger.click()
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
  }
})

test('Em returns focus after a reply, but never takes it from Settings', async ({ page }) => {
  await page.route('**/api/muse/status', route => route.fulfill({ json: { muse: 'ready' } }))
  let pending
  await page.route('**/api/muse/v2', route => { pending = route })
  const reply = async () => {
    await expect.poll(() => Boolean(pending)).toBe(true)
    await pending.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"content","content":"A short reply."}\n\ndata: {"type":"done"}\n\n' })
    pending = null
  }
  await page.goto('/home')
  await page.getByTestId('em-toggle').click()
  const input = page.getByRole('textbox', { name: 'Message Em' })
  await input.fill('A keyboard test')
  await input.press('Enter')
  await expect(page.getByTestId('em-stop-button')).toBeVisible()
  await reply()
  await expect(input).toBeFocused()
  await expect(input).toBeEnabled()
  await input.fill('Keep Settings focused')
  await page.getByTestId('em-send-button').click()
  await expect(page.getByTestId('em-stop-button')).toBeVisible()
  await page.getByTestId('settings-toggle').click()
  await expect(page.getByRole('button', { name: 'Close Settings' })).toBeFocused()
  await reply()
  await expect(input).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Close Settings' })).toBeFocused()
})
