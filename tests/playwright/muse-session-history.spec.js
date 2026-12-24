import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'

const HOME_THREAD = [
  { role: 'user', content: 'Keep this orange thread' },
  { role: 'assistant', content: 'I will remember the orange thread on Home.' },
]

test('Em chat survives Settings and stays scoped per board', async ({ page }) => {
  await page.addInitScript((thread) => {
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:muse-conversation:home', JSON.stringify(thread))
  }, HOME_THREAD)

  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await page.locator('[data-testid="em-toggle"]').click()
  await expect(page.locator('[data-testid="em-message-user"]')).toContainText('Keep this orange thread')
  await expect(page.locator('[data-testid="em-message-assistant"]')).toContainText('orange thread on Home')

  await openNav(page)
  await page.locator('[data-testid="settings-toggle"]').click()
  await expect(page.getByTestId('settings-modal')).toBeVisible()
  await page.getByRole('button', { name: 'Close Settings' }).click()
  await expect(page.locator('[data-testid="em-message-user"]')).toContainText('Keep this orange thread')

  await page.locator('[data-testid="sidebar-new-board"]').click()
  const titleInput = page.locator('[data-testid="sidebar-board-title-input"]')
  await expect(titleInput).toBeVisible({ timeout: 10_000 })
  await titleInput.press('Enter')
  await page.waitForURL(/\/project\//, { timeout: 10_000 })
  await expect(page.locator('.agent-header__title')).toContainText('Em')
  await expect(page.locator('[data-testid="em-message-user"]')).toHaveCount(0)

  // Back, not the Home row: Recent lists the 10 newest boards, and other specs in this vault can push Home out.
  await page.goBack()
  await page.waitForURL(/\/home/, { timeout: 10_000 })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await expect(page.locator('[data-testid="em-message-user"]')).toContainText('Keep this orange thread')
})
