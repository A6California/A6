/** Open the navigation sidebar from the titlebar if it is closed. */
export async function openNav(page) {
  const sheet = page.locator('[data-testid="persistent-sidebar"]')
  if (await sheet.count() === 0) {
    await page.locator('[data-testid="sidebar-toggle"]').click()
  }
  await sheet.waitFor({ state: 'visible', timeout: 10_000 })
}
