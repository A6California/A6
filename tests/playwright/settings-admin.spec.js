import { expect, test } from '@playwright/test'

/**
 * Settings → Builds admin mode has been removed. Neither Browser nor Mac app
 * shows a Builds page, nav item, deep link, or search result for admin/builds/github.
 */

const DESKTOP_UA = 'Mozilla/5.0 Electron/36.9.5 A6Desktop/1'

test('browser has no Builds page or search results for admin, builds, or github', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByTestId('settings-page')).toBeVisible()
  await expect(page.getByTestId('settings-version')).toContainText('Browser')
  await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)

  for (const query of ['admin', 'builds', 'github']) {
    await page.getByTestId('settings-search').fill(query)
    await expect(page.getByTestId('settings-result-builds.githubKey')).toHaveCount(0)
    await expect(page.getByTestId('settings-result-builds.menu')).toHaveCount(0)
    await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)
    await expect(page.getByTestId('settings-search-empty')).toBeVisible()
  }

  await page.goto('/settings/builds')
  await expect(page.getByTestId('settings-page')).toBeVisible()
  await expect(page.getByTestId('settings-admin')).toHaveCount(0)
  await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)
})

test('Mac app has no Builds page or search results for admin, builds, or github', async ({ browser }) => {
  const context = await browser.newContext({ userAgent: DESKTOP_UA })
  try {
    const page = await context.newPage()
    await page.goto('/settings')
    await expect(page.getByTestId('settings-page')).toBeVisible()
    await expect(page.getByTestId('settings-version')).toContainText('Mac app')
    await expect(page.getByTestId('settings-nav-dictation')).toBeVisible()
    await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)

    for (const query of ['admin', 'builds', 'github']) {
      await page.getByTestId('settings-search').fill(query)
      await expect(page.getByTestId('settings-result-builds.githubKey')).toHaveCount(0)
      await expect(page.getByTestId('settings-result-builds.menu')).toHaveCount(0)
      await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)
      await expect(page.getByTestId('settings-search-empty')).toBeVisible()
    }

    await page.goto('/settings/builds')
    await expect(page.getByTestId('settings-page')).toBeVisible()
    await expect(page.getByTestId('settings-admin')).toHaveCount(0)
    await expect(page.getByTestId('settings-nav-builds')).toHaveCount(0)
  } finally {
    await context.close()
  }
})
