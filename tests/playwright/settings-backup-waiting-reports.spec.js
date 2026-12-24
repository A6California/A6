/**
 * Settings → Backup: reports saved on this Mac while it was not connected
 * are counted, so the person knows Connect sends them (src/sync/bug-reports.js).
 */
import { rm } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { atomicWriteJson } from '../../src/lib/atomic-write.js'
import { bugReportsPath } from '../../src/sync/bug-reports.js'
import { proofPath } from './helpers/proof.js'

test.skip(true, 'Settings → Backup (hosted A6 Beta) is hidden in public A6 per A6-658 Decision 2.')

const env = { ...process.env, A6_APPDATA: process.env.A6_TEST_APPDATA || './tmp-appdata' }
const file = bugReportsPath(process.env.A6_TEST_VAULT || './tmp-vault', env)

const waiting = (n) => ({
  id: `local-${n}`, hash: `h${n}`, createdAt: new Date().toISOString(), status: 'pending', reason: 'not_connected', attempts: 1,
  report: { title: `Report ${n}`, description: 'd' },
})

test('Backup counts the reports waiting for Connect', async ({ page }) => {
  await atomicWriteJson(file, { reports: [waiting(1), waiting(2), waiting(3), waiting(4)] }, { keepBak: false })
  try {
    await page.goto('/settings/backup')
    const line = page.getByTestId('cloud-waiting-reports')
    await expect(line).toHaveText('4 reports for the A6 team are waiting on this Mac. Connect and A6 sends them.')
    await page.screenshot({ path: proofPath('settings-backup-waiting-reports.png') })
  } finally {
    await rm(file, { force: true })
  }
  expect((await (await page.request.get('/api/cloud/status')).json()).waitingReports).toBe(0)
})
