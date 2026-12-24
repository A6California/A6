import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

/**
 * The real speech engine end to end: Chromium's fake mic plays a recording,
 * Parakeet on this machine writes it into the note. Skipped unless the run
 * uses the real engine with the model already downloaded:
 *
 *   A6_DICTATION_ENGINE=parakeet A6_DICTATION_MODELS=<dir> npx playwright test notes-dictation-real
 */

const WAV = fileURLToPath(new URL('../../test/fixtures/dictation/ask-not.wav', import.meta.url))
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 A6Desktop/1.0.0'
const OUT = process.env.A6_PROOF_DIR
if (OUT) mkdirSync(OUT, { recursive: true })

test.use({
  userAgent: DESKTOP_UA,
  permissions: ['microphone'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}%noloop`],
  },
})

test('Parakeet writes a spoken sentence into the note', async ({ page, request }) => {
  const status = await (await request.get('/api/dictation/status')).json()
  test.skip(status.engine !== 'parakeet' || status.model?.state !== 'ready', 'Needs the real engine with its model downloaded')
  test.setTimeout(90_000)
  await request.post('/api/dictation/settings', { data: { cleanup: true } })

  await page.goto('/canvas/2039-07-04')
  await page.waitForSelector('.nce-root')
  await page.getByTestId('notes-toggle').click()
  await page.getByTestId('notes-editor').click()
  await page.keyboard.press('Control+End')

  await page.getByTestId('notes-tool-mic').click()
  const ghost = page.getByTestId('dictation-ghost')
  await expect(ghost).toContainText(/what your country/i, { timeout: 30_000 })
  if (OUT) await page.getByTestId('notes-pane').screenshot({ path: `${OUT}/12-parakeet-listening.png`, animations: 'disabled' })
  await expect(ghost).toContainText(/for your country/i, { timeout: 30_000 })
  await page.getByTestId('notes-tool-mic').click()

  await expect.poll(
    () => page.evaluate(() => document.querySelector('.notes-editor').editor.state.doc.textContent),
    { timeout: 30_000 },
  ).toMatch(/ask not what your country can do for you.+ask what you can do for your country/i)
  if (OUT) await page.getByTestId('notes-pane').screenshot({ path: `${OUT}/13-parakeet-written.png`, animations: 'disabled' })
})
