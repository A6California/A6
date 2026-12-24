/**
 * Settings → Em: there is one local Em, so there is no "How Em works" choice.
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

// Em's model, memory and capture rows show once Em is connected: answer status and saves as connected, keep the rest real.
async function emConnected(page) {
  const connected = async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), muse: 'ready' } })
  await page.route('**/api/muse/status', connected)
  await page.route('**/api/muse/keys', connected)
}

test('Settings → Em has no "How Em works" choice', async ({ page }) => {
  await emConnected(page)
  await page.goto('/settings/em')
  await expect(page.getByTestId('settings-em-ready')).toBeVisible()
  await expect(page.getByTestId('em-preferred-model')).toBeVisible()
  await expect(page.getByTestId('em-capture-pages')).toHaveCount(0)
  await expect(page.getByTestId('em-profile')).toHaveCount(0)
  await expect(page.getByText('How Em works')).toHaveCount(0)
  await page.getByTestId('em-preferred-model').scrollIntoViewIfNeeded()
  await page.screenshot({ path: proofPath('settings-em-no-profile.png') })
})
