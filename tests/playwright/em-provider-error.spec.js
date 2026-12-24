import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * An OpenRouter key that is over its budget is named in Em's reply. The
 * model is scripted to throw the SDK's 402 shape. No live spend.
 */

test('Em names an OpenRouter key that is over its limit', async ({ page }) => {
  test.setTimeout(90_000)
  const t = await tempCtx()
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Empty' }, t.ctx)
    const err = new Error('Key limit exceeded. Insufficient credits.')
    err.statusCode = 402
    err.name = 'PaymentRequiredResponseError'
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_JEV_PREFLIGHT: '0', A6_NOD: '0', A6_PORT: '' },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => { throw err },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })
    await page.getByTestId('em-toggle').click()
    const input = page.getByTestId('em-input')
    await input.fill('hi')
    await input.press('Enter')
    const reply = page.getByTestId('em-message-assistant').last()
    await expect(reply).toContainText("OpenRouter key's credits or monthly limit", { timeout: 20_000 })
    await expect(reply).toContainText('billing limit')
    await expect(reply).not.toContainText('processing that request')
    await page.screenshot({ path: proofPath('em-provider-error.png'), fullPage: false })
  } finally {
    await started?.close()
    await rmTempRoot(t.root)
  }
})
