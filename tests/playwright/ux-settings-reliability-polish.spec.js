/**
 * Settings reliability polish (UX-92..UX-95): route-intercepted failure and
 * recovery checks on the mounted Settings pages.
 *
 * DiagnosticsSection (UX-90, UX-96) and CloudBackupSection (UX-91) are hidden
 * from SettingsPage.jsx in public A6 per A6-658 Decision 2 (same as
 * settings-beta-tester.spec.js and settings-backup-waiting-reports.spec.js),
 * so their full DOM/fetch recovery tests live in test/ux-settings-reliability.test.js.
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

async function emConnected(page) {
  const connected = async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), muse: 'ready' } })
  await page.route('**/api/muse/status', connected)
  await page.route('**/api/muse/keys', connected)
}

test.describe('settings reliability (browser)', () => {
  test.use({ deviceScaleFactor: 2 })

  test('UX-93: Em Memory shows error with Retry instead of Nothing saved on load failure', async ({ page }) => {
    let fail = true
    await emConnected(page)
    await page.route('**/api/memory?kind=facts', (route) => {
      if (fail) return route.fulfill({ status: 500, json: { error: 'Memory store offline' } })
      return route.fulfill({ json: { items: [] } })
    })

    await page.goto('/settings/em')
    const section = page.getByTestId('settings-em-memory')
    await expect(section).toBeVisible()
    await section.scrollIntoViewIfNeeded()

    await expect(page.getByTestId('settings-memory-error')).toContainText('Em’s memory could not be read.')
    await expect(page.getByTestId('settings-memory-retry')).toBeVisible()
    await expect(section).not.toContainText('Nothing saved.')

    await page.getByRole('dialog', { name: 'Settings', exact: true }).screenshot({
      path: proofPath('ux-settings-reliability-after.png'),
      animations: 'disabled',
    })

    fail = false
    await page.getByTestId('settings-memory-retry').click()
    await expect(page.getByTestId('settings-memory-error')).toHaveCount(0)
    await expect(section).toContainText('Nothing saved.')
  })

  test('UX-94: Canvas defaults roll back colorPicker localStorage on save failure and show Retry on load failure', async ({ page }) => {
    await page.route('**/api/canvas/defaults', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill({ status: 500, json: { error: 'Write failed' } })
      }
      return route.continue()
    })

    await page.goto('/settings/canvas')
    const picker = page.getByTestId('canvas-default-color-picker')
    await expect(picker).toHaveValue('grid')
    expect(await page.evaluate(() => localStorage.getItem('a6:color-picker-mode:v1'))).toBe('grid')

    await picker.selectOption('sliders')
    await expect(page.getByTestId('canvas-defaults-error')).toContainText('Write failed')
    await expect(picker).toHaveValue('grid')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('a6:color-picker-mode:v1'))).toBe('grid')

    let failLoad = true
    await page.unroute('**/api/canvas/defaults')
    await page.route('**/api/canvas/defaults', (route) => {
      if (failLoad) return route.fulfill({ status: 500, json: { error: 'Defaults offline' } })
      return route.continue()
    })

    await page.goto('/settings/canvas')
    await expect(page.getByTestId('canvas-defaults-error')).toContainText('Defaults offline')
    await expect(page.getByTestId('canvas-defaults-retry')).toBeVisible()
    await expect(page.getByTestId('canvas-default-color-picker')).toHaveCount(0)

    failLoad = false
    await page.getByTestId('canvas-defaults-retry').click()
    await expect(page.getByTestId('canvas-default-color-picker')).toHaveValue('grid')
    await expect(page.getByTestId('canvas-defaults-error')).toHaveCount(0)
  })

  test('UX-92: General settings surfaces initial profile load errors', async ({ page }) => {
    await page.route('**/api/profile', (route) => route.fulfill({ status: 500, json: { error: 'Profile unavailable' } }))

    await page.goto('/settings/general')
    await expect(page.getByTestId('settings-profile-error')).toContainText('Profile unavailable')
  })
})

test.describe('settings reliability (desktop dictation)', () => {
  test.use({ userAgent: 'Mozilla/5.0 A6Desktop/0.1.0' })

  test('UX-95: Dictation clamps progress, clears errors on recovery, and ignores stale polls after Cancel', async ({ page }) => {
    let phase = 'clamp'
    let staleHeld = false
    let postCancelPolls = 0
    let releaseStalePoll
    const stalePollGate = new Promise((resolve) => {
      releaseStalePoll = resolve
    })
    let stalePollStarted
    const stalePollReached = new Promise((resolve) => {
      stalePollStarted = resolve
    })

    await page.route('**/api/dictation/status', async (route) => {
      if (phase === 'clamp') {
        return route.fulfill({
          json: {
            enabled: true,
            model: { state: 'downloading', receivedBytes: 900_000_000, totalBytes: 672_000_000, source: 'HF' },
            settings: { cleanup: true },
          },
        })
      }
      if (phase === 'fail') {
        return route.fulfill({ status: 500, json: { error: 'Status hiccup' } })
      }
      if (phase === 'recover') {
        return route.fulfill({
          json: {
            enabled: true,
            model: { state: 'downloading', receivedBytes: 500_000_000, totalBytes: 672_000_000, source: 'HF' },
            settings: { cleanup: true },
          },
        })
      }
      if (phase === 'hold' && !staleHeld) {
        staleHeld = true
        stalePollStarted()
        await stalePollGate
        return route.fulfill({
          json: {
            enabled: true,
            model: { state: 'downloading', receivedBytes: 600_000_000, totalBytes: 672_000_000, source: 'HF' },
            settings: { cleanup: true },
          },
        })
      }
      if (phase === 'cancelled') postCancelPolls += 1
      return route.fulfill({
        json: {
          enabled: true,
          model: { state: phase === 'cancelled' ? 'missing' : 'downloading', receivedBytes: 0, totalBytes: 672_000_000, source: 'HF' },
          settings: { cleanup: true },
        },
      })
    })

    await page.route('**/api/dictation/model/cancel', (route) => {
      phase = 'cancelled'
      return route.fulfill({
        json: {
          enabled: true,
          model: { state: 'missing', receivedBytes: 0, totalBytes: 672_000_000, source: 'HF' },
        },
      })
    })

    await page.goto('/settings/dictation')
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')

    phase = 'fail'
    await expect(page.getByTestId('dictation-error')).toContainText('Status hiccup')

    phase = 'recover'
    await expect(page.getByTestId('dictation-error')).toHaveCount(0)

    phase = 'hold'
    await stalePollReached
    await page.getByTestId('dictation-cancel').click()
    await expect(page.getByTestId('dictation-model-status')).toContainText('Not downloaded')

    releaseStalePoll()
    await expect.poll(() => postCancelPolls).toBeGreaterThanOrEqual(1)
    await expect(page.getByTestId('dictation-model-status')).toContainText('Not downloaded')
  })
})
