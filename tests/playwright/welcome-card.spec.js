import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import pkg from '../../package.json' with { type: 'json' }

const PROOF_DIR = 'docs/proof/ui-welcome-a6-card'
const VERSION = pkg.version
const A6_RATIO = 148 / 105

async function waitForCardSettled(page) {
  await page.waitForFunction(() => {
    const card = document.querySelector('[data-testid="welcome-card"]')
    if (!card) return false
    return card.getAnimations().every((anim) => anim.playState === 'finished')
  })
}

test.describe('horizontal A6 welcome & version-update card', () => {
  test.beforeAll(() => {
    mkdirSync(PROOF_DIR, { recursive: true })
  })

  test('stays quiet by default in automated runs and never shows on /canvas-bench', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)

    await page.addInitScript(() => { window.__a6AllowWelcomeAutoOpen = true })
    await page.goto('/canvas-bench')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)
  })

  test('first-run welcome card renders with horizontal A6 proportions and remembers dismissal', async ({ page }) => {
    await page.addInitScript(() => {
      window.__a6AllowWelcomeAutoOpen = true
      localStorage.setItem('a6:desk-settled', '1')
    })
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()

    const card = page.getByTestId('welcome-card')
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-welcome-mode', 'welcome')
    await expect(page.getByTestId('welcome-card-title')).toHaveText('Welcome to A6')
    await expect(page.getByTestId('welcome-card-title')).toHaveCSS('font-family', /Georgia/)
    await expect(page.getByTestId('welcome-card-list').getByRole('listitem')).toHaveCount(3)
    await expect(page.getByTestId('welcome-card-meta')).toHaveText(`A6 ${VERSION}`)
    await expect(page.getByTestId('welcome-card-cta')).toHaveText('Get started')

    // Verify tactile horizontal A6 proportions (148 : 105 ≈ 1.41:1).
    const box = await card.boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(420)
    expect(box.width).toBeLessThanOrEqual(470)
    expect(box.width / box.height).toBeCloseTo(A6_RATIO, 1)

    await waitForCardSettled(page)
    await page.screenshot({ path: `${PROOF_DIR}/welcome-first-run.png` })

    // Dismissing via the primary CTA records lastSeenVersion in localStorage.
    await page.getByTestId('welcome-card-cta').click()
    await expect(card).toHaveCount(0)
    const seen = await page.evaluate(() => localStorage.getItem('a6:last-seen-version'))
    expect(seen).toBe(VERSION)

    // Reloading does not reopen the card once this version is recorded.
    await page.reload()
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)
  })

  test('version-update card opens when lastSeenVersion differs and closes on Escape', async ({ page }) => {
    await page.addInitScript(() => {
      window.__a6AllowWelcomeAutoOpen = true
      if (!sessionStorage.getItem('a6:test-seeded-version')) {
        sessionStorage.setItem('a6:test-seeded-version', '1')
        localStorage.setItem('a6:last-seen-version', '0.0.9')
      }
    })
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })

    const card = page.getByTestId('welcome-card')
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-welcome-mode', 'update')
    await expect(page.getByTestId('welcome-card-title')).toHaveText(`What’s new in A6 ${VERSION}`)
    await expect(page.getByTestId('welcome-card-list').getByRole('listitem')).toHaveCount(3)
    await expect(page.getByTestId('welcome-card-meta')).toHaveText('Updated from 0.0.9')
    await expect(page.getByTestId('welcome-card-cta')).toHaveText('Continue')

    const box = await card.boundingBox()
    expect(box.width / box.height).toBeCloseTo(A6_RATIO, 1)

    await waitForCardSettled(page)
    await page.screenshot({ path: `${PROOF_DIR}/welcome-version-update.png` })

    // Escape closes the card and updates lastSeenVersion to the current version.
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    const seen = await page.evaluate(() => localStorage.getItem('a6:last-seen-version'))
    expect(seen).toBe(VERSION)

    await page.reload()
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)
  })

  test('Settings → General previews both modes and backdrop click dismisses', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })

    await page.getByTestId('settings-toggle').click()
    const settingsModal = page.getByTestId('settings-modal')
    await expect(settingsModal).toBeVisible()
    await expect(page.getByTestId('settings-show-welcome')).toBeVisible()
    await expect(page.getByTestId('settings-show-whats-new')).toBeVisible()

    await page.getByTestId('settings-show-welcome').click()
    await expect(settingsModal).toHaveCount(0)
    await expect(page.getByTestId('welcome-card')).toHaveAttribute('data-welcome-mode', 'welcome')

    // Clicking the backdrop scrim outside the card dismisses it.
    await page.mouse.click(24, 24)
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)

    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-show-whats-new').click()
    await expect(page.getByTestId('welcome-card')).toHaveAttribute('data-welcome-mode', 'update')
    await page.getByTestId('welcome-card-close').click()
    await expect(page.getByTestId('welcome-card')).toHaveCount(0)
  })
})
