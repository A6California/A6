import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

/**
 * Settings → Shortcuts lists the keyboard shortcuts, surfaces Quiet mode in
 * search, and lets people hide/restore both sidebars (and Notes) with Meta+\
 * while Shift+Meta+\ toggles the left sidebar on its own.
 */

const PROOF_DIR = '/tmp/a6-wt-shortcuts-proof'
mkdirSync(PROOF_DIR, { recursive: true })

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })

async function openHomeBoard(page) {
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => document.fonts.ready)
}

async function openBothSidebars(page) {
  const sidebar = page.getByTestId('persistent-sidebar')
  const em = page.getByTestId('em-panel')
  if (!(await sidebar.isVisible())) await page.getByTestId('sidebar-toggle').click()
  if (!(await em.isVisible())) await page.getByTestId('em-toggle').click()
  await expect(sidebar).toBeVisible()
  await expect(em).toBeVisible()
  await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('em-toggle')).toHaveAttribute('aria-expanded', 'true')
}

test.describe('settings shortcuts and quiet mode', () => {
  test('Settings → Shortcuts lists shortcuts, searches for quiet, and toggles Quiet mode', async ({ page }) => {
    await openHomeBoard(page)
    await openBothSidebars(page)

    await page.getByTestId('settings-toggle').click()
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(modal).toBeVisible()

    await page.getByTestId('settings-nav-shortcuts').click()
    await expect(page.getByRole('heading', { name: 'Shortcuts', level: 2 })).toBeVisible()
    await expect(page.getByTestId('settings-shortcuts')).toBeVisible()

    const quietSwitch = page.getByTestId('shortcuts-quiet-mode')
    await expect(quietSwitch).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByText('Quiet mode (hide or show both sidebars)')).toBeVisible()
    await expect(page.getByText('Show or hide sidebar')).toBeVisible()
    await page.screenshot({ path: `${PROOF_DIR}/settings-shortcuts.png` })

    const search = page.getByTestId('settings-search')
    await search.fill('quiet')
    await expect(page.getByTestId('settings-result-shortcuts.quietMode')).toBeVisible()
    await search.press('Enter')
    await expect(page.getByTestId('settings-nav-shortcuts')).toHaveAttribute('aria-current', 'page')
    await expect(quietSwitch).toBeFocused()

    await quietSwitch.click()
    await expect(quietSwitch).toHaveAttribute('aria-checked', 'true')
    await quietSwitch.click()
    await expect(quietSwitch).toHaveAttribute('aria-checked', 'false')

    await page.getByRole('button', { name: 'Close Settings' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
  })

  test('Meta+\\ toggles Quiet mode and Shift+Meta+\\ toggles left sidebar', async ({ page }) => {
    await openHomeBoard(page)
    await openBothSidebars(page)
    await page.screenshot({ path: `${PROOF_DIR}/board-both-sidebars.png` })

    await page.keyboard.press('Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeHidden()
    await expect(page.getByTestId('em-panel')).toBeHidden()
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('em-toggle')).toHaveAttribute('aria-expanded', 'false')
    await page.screenshot({ path: `${PROOF_DIR}/board-quiet-mode.png` })

    await page.keyboard.press('Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('em-toggle')).toHaveAttribute('aria-expanded', 'true')

    await page.keyboard.press('Shift+Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeHidden()
    await expect(page.getByTestId('em-panel')).toBeVisible()

    await page.keyboard.press('Shift+Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()

    await page.getByTestId('notes-toggle').click()
    await expect(page.getByTestId('notes-pane')).toBeVisible()

    await page.keyboard.press('Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeHidden()
    await expect(page.getByTestId('em-panel')).toBeHidden()
    await expect(page.getByTestId('notes-pane')).toBeHidden()

    await page.keyboard.press('Meta+\\')
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
    await expect(page.getByTestId('notes-pane')).toBeVisible()

    // Ignore Quiet mode shortcut while a modal dialog is open.
    await page.getByTestId('settings-toggle').click()
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(modal).toBeVisible()
    await page.keyboard.press('Meta+\\')
    await page.getByRole('button', { name: 'Close Settings' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
  })
})
