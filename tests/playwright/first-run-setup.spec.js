import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { loadModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * First run, start to finish, on a fresh vault with no key and no account:
 * the board works at once, Em says plainly that it needs a model, a key that
 * is not a key is refused in plain words, and one pasted OpenRouter key
 * connects Em in one step. The model is scripted; no live spend.
 */

test('a fresh vault: the board works, one pasted key connects Em, a wrong key is explained', async ({ page }) => {
  test.setTimeout(90_000)
  const t = await tempCtx()
  let started = null
  const asked = []
  try {
    await initVault(t.vault, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'First board' }, t.ctx)
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_JEV_PREFLIGHT: '0', A6_NOD: '0', A6_PORT: '', OPENROUTER_API_KEY: '', A6_OPENROUTER_API_KEY: '', OPENAI_API_KEY: '' },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      llm: async (request) => {
        asked.push(request)
        return { content: 'Hello. I can see your board.', toolCalls: [] }
      },
    })

    await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await page.waitForSelector('.nce-root', { timeout: 30_000 })

    // The board works with no model and no account: a note goes down.
    const count = () => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)
    const before = await count()
    await page.locator('.nce-root').click({ position: { x: 500, y: 400 } })
    await page.keyboard.press('n')
    await page.locator('.nce-root').click({ position: { x: 500, y: 400 } })
    await expect.poll(count).toBeGreaterThan(before)

    // Em says, in plain words, what it needs, and that the board works without it.
    await page.getByTestId('em-toggle').click()
    const connect = page.getByTestId('em-needs-key')
    await expect(connect).toBeVisible()
    await expect(connect).toContainText('connect me to a model')
    await expect(connect).toContainText('The board works without me.')

    // Something that is not a key is refused with what to do instead.
    await page.getByTestId('em-connect-key').fill('my password')
    await page.getByTestId('em-connect-key-save').click()
    await expect(page.getByTestId('em-connect-error')).toContainText('start with sk-')
    expect((await loadModelKeys(t.vault, t.ctx)).openrouter || '').toBe('')

    // One step: paste an OpenRouter key and press Connect.
    await page.getByTestId('em-connect-key').fill('sk-or-v1-test-not-real')
    await page.getByTestId('em-connect-key-save').click()
    const hello = page.getByTestId('em-connected-hello')
    await expect(hello).toContainText('running on your OpenRouter key', { timeout: 15_000 })
    await expect(connect).toHaveCount(0)
    expect((await loadModelKeys(t.vault, t.ctx)).openrouter).toBe('sk-or-v1-test-not-real')
    await page.screenshot({ path: proofPath('first-run-setup-connected.png'), fullPage: false })

    // Em answers on the new key.
    await page.getByTestId('em-hello-own').click()
    const input = page.getByTestId('em-input')
    await input.fill('hi')
    await input.press('Enter')
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('I can see your board', { timeout: 20_000 })
    expect(asked.length).toBeGreaterThan(0)
  } finally {
    await started?.close()
    await rmTempRoot(t.root)
  }
})
