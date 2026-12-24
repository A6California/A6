/**
 * Settings → Privacy and Feedback → Beta tester mode: one switch to take part.
 * Off by default; says plainly what is sent; nothing to configure.
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.skip(true, 'Settings → Privacy and Feedback (hosted A6 Beta) is hidden in public A6 per A6-658 Decision 2.')

const status = (page) => page.request.get('/api/muse/status').then((r) => r.json())

test('Beta tester mode: off by default, on with one switch, and off again', async ({ page }) => {
  await page.goto('/settings/privacy')
  const section = page.getByTestId('settings-diagnostics')
  await expect(section).toContainText('Feedback & trace sharing')
  await expect(section).toContainText('Sends each Em turn in full to A6')
  const toggle = page.getByTestId('beta-tester-enabled')
  await expect(toggle).not.toBeChecked()
  // Off: no key field, nothing about a last turn.
  await expect(page.getByTestId('trace-key-form')).toHaveCount(0)
  await expect(page.getByTestId('beta-tester-last')).toHaveCount(0)
  expect((await status(page)).betaTester).toBe(false)
  await page.screenshot({ path: proofPath('settings-beta-tester-off.png') })

  try {
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect.poll(async () => (await status(page)).betaTester).toBe(true)
    await expect(page.getByTestId('beta-tester-last')).toHaveText('No turn sent yet.')
    // A 👎 becomes a bug report while this is on (src/runtime/feedback-report.js), and Sent says so.
    await expect(page.getByTestId('beta-tester-what')).toContainText('A 👎 also goes to the A6 team as a bug report')
    await expect(section).toContainText('Sends each Em turn in full to A6')
    // The test Mac is not connected: say a 👎 waits here, and where to connect.
    await expect(page.getByTestId('beta-tester-connect')).toContainText('Connect in Settings → Backup')
    // There is nothing to configure: no key, no project.
    await expect(page.getByTestId('trace-key-form')).toHaveCount(0)

    await page.getByTestId('beta-tester-enabled').scrollIntoViewIfNeeded()
    await page.screenshot({ path: proofPath('settings-beta-tester-on.png') })

    await page.getByTestId('beta-tester-enabled').click()
    await expect.poll(async () => (await status(page)).betaTester).toBe(false)
  } finally {
    await page.request.post('/api/muse/keys', { data: { betaTester: false } })
  }
})
