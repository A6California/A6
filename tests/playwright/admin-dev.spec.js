import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { appDataPaths } from '../../src/lib/paths.js'
import { writeAdminDevConfig } from '../../src/runtime/admin-dev.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { startServer } from './helpers/ownServer.js'

/**
 * Local Admin Dev mode:
 *   1. Hidden and unreachable (status false, traces 403) when admin-dev.json is absent.
 *   2. Visible in Settings when admin-dev.json enables it, persists flags, and inspects local traces.
 */

test('Admin Dev stays hidden and gated when disabled', async ({ page }) => {
  const t = await tempCtx()
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_PORT: '', A6_ADMIN_DEV: '' },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.goto(`http://127.0.0.1:${started.port}/home`)
    await expect(page.locator('.nce-root[data-canvas-ready="true"]')).toBeVisible({ timeout: 30_000 })

    const status = await page.evaluate(async () => (await fetch('/api/admin-dev/status')).json())
    expect(status).toEqual({ enabled: false })
    const tracesStatus = await page.evaluate(async () => (await fetch('/api/admin-dev/traces')).status)
    expect(tracesStatus).toBe(403)

    await page.getByTestId('settings-toggle').click()
    await expect(page.getByTestId('settings-page')).toBeVisible()
    await expect(page.getByTestId('settings-nav-adminDev')).toHaveCount(0)

    await page.getByTestId('settings-search').fill('admin')
    await expect(page.getByTestId('settings-search-empty')).toBeVisible()
  } finally {
    await started?.close?.()
    await rmTempRoot(t.root)
  }
})

test('Admin Dev appears when enabled locally, persists flags, and inspects traces', async ({ page }) => {
  const t = await tempCtx()
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    await writeAdminDevConfig({ enabled: true, flags: { voiceDebugBar: false } }, t.ctx)
    const tracesDir = appDataPaths(t.vault, t.env).traces
    await mkdir(tracesDir, { recursive: true })
    await writeFile(join(tracesDir, '2026-12-26T08-00-00-000Z-em-1.json'), JSON.stringify({
      v: 1,
      traceId: 'em-1',
      runs: [
        {
          id: 'em-1',
          run_type: 'chain',
          start_time: '2026-12-26T08:00:00.000Z',
          end_time: '2026-12-26T08:00:01.200Z',
          inputs: { message: 'Summarize Shannon talks', board: 'home' },
          outputs: { reply: 'Placed summary on the board.', ok: true },
          extra: { metadata: { model: 'test-model' } },
        },
        { id: 't-1', run_type: 'tool', name: 'search_and_create_document' },
      ],
    }))
    await writeFile(join(tracesDir, 'voice-call-2026-12-26T08-10-00-000Z.json'), JSON.stringify({
      kind: 'voice-call',
      startedAt: '2026-12-26T08:10:00.000Z',
      endedAt: '2026-12-26T08:11:15.000Z',
      surfaceId: 'home',
      model: 'gpt-realtime-2.1-mini',
      durationSec: 75,
      estimatedCostUsd: 0.05,
      turns: [{ role: 'user', text: 'Hey Em' }, { role: 'assistant', text: 'Hi there.' }],
      workOutputs: [],
      summary: { title: 'Quick voice check-in' },
    }))

    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_PORT: '', A6_ADMIN_DEV: '' },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.goto(`http://127.0.0.1:${started.port}/home`)
    await expect(page.locator('.nce-root[data-canvas-ready="true"]')).toBeVisible({ timeout: 30_000 })

    await page.getByTestId('settings-toggle').click()
    await expect(page.getByTestId('settings-nav-adminDev')).toBeVisible()
    await page.getByTestId('settings-nav-adminDev').click()
    await expect(page.getByTestId('settings-admin-dev')).toBeVisible()

    const flagSwitch = page.getByTestId('admin-dev-flag-voiceDebugBar')
    await expect(flagSwitch).toHaveAttribute('aria-checked', 'false')
    await flagSwitch.click()
    await expect(flagSwitch).toHaveAttribute('aria-checked', 'true')

    const rows = page.getByTestId('admin-dev-trace-row')
    await expect(rows).toHaveCount(2)
    await rows.first().click()
    await expect(page.getByTestId('admin-dev-trace-detail')).toBeVisible()

    await page.reload()
    await expect(page.locator('.nce-root[data-canvas-ready="true"]')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-nav-adminDev').click()
    await expect(page.getByTestId('admin-dev-flag-voiceDebugBar')).toHaveAttribute('aria-checked', 'true')
  } finally {
    await started?.close?.()
    await rmTempRoot(t.root)
  }
})
