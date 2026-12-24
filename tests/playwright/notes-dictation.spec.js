import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'
import { caretToEnd } from './helpers/keys.js'

/**
 * Notes dictation, as the Mac app sees it: the A6Desktop user agent shows the
 * mic, Chromium's fake mic plays a WAV of speech, and the runtime's fake
 * engine (A6_DICTATION_ENGINE=fake, set in playwright.config.js) types a
 * known transcript. Set A6_PROOF_DIR to save a picture of each mic state.
 */

const WAV = fileURLToPath(new URL('../../test/fixtures/dictation/ask-not.wav', import.meta.url))
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 A6Desktop/1.0.0'
const RAW = 'Um, so I think we should, uh, ship the the journal on Friday.'
const TIDIED = 'So I think we should ship the journal on Friday.'
const OUT = process.env.A6_PROOF_DIR
if (OUT) mkdirSync(OUT, { recursive: true })

test.use({
  userAgent: DESKTOP_UA,
  permissions: ['microphone'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`],
  },
})
test.describe.configure({ mode: 'serial' })

const shot = async (page, name) => {
  if (!OUT) return
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled' })
}

async function api(request, method, path, data) {
  const res = await request.fetch(`/api/dictation${path}`, { method, data })
  expect(res.ok(), `${method} ${path}`).toBe(true)
  return res.json()
}

async function modelReady(request) {
  await api(request, 'POST', '/model')
  await expect.poll(async () => (await api(request, 'GET', '/status')).model.state, { timeout: 10_000 }).toBe('ready')
}

let DATE
async function openJournal(page, testInfo) {
  DATE = freshDailyDate(testInfo)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('dictation-spec-init')) return
    sessionStorage.setItem('dictation-spec-init', '1')
    localStorage.removeItem('a6:notes-pane')
    localStorage.removeItem('a6:notes-pane-width')
  })
  await page.goto(`/canvas/${DATE}`)
  await page.waitForSelector('.nce-root')
  await page.getByTestId('notes-toggle').click()
  await expect(page.getByTestId('notes-title')).toHaveText('Board journal')
  const editor = page.getByTestId('notes-editor')
  await editor.click()
  await caretToEnd(page)
  return editor
}

const mic = (page) => page.getByTestId('notes-tool-mic')
// The note itself, without the ghost words drawn over it.
const noteText = (page) => page.evaluate(() => document.querySelector('.notes-editor').editor.state.doc.textContent)
const expectNote = (page, text) => expect.poll(() => noteText(page)).toBe(text)

test.describe('notes dictation (Mac app)', () => {
  test.beforeAll(async ({ request }) => {
    // These tests delete and re-download the model; never run them against the real one.
    test.skip((await api(request, 'GET', '/status')).engine !== 'fake', 'Needs A6_DICTATION_ENGINE=fake')
  })

  test('asks before the one-time download, shows progress, then is ready', async ({ page, request }, testInfo) => {
    await api(request, 'DELETE', '/model')
    await api(request, 'POST', '/settings', { cleanup: true })
    await openJournal(page, testInfo)

    await expect(page.getByTestId('notes-toolbar').getByRole('button')).toHaveCount(12)
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false')
    await shot(page, '01-idle')

    await mic(page).click()
    const consent = page.getByTestId('dictation-consent')
    await expect(consent).toContainText('one-time 672 MB speech model from Hugging Face')
    await expect(consent).toContainText('Your voice never leaves this Mac')
    await shot(page, '02-consent')

    await page.getByTestId('dictation-download').click()
    const progress = page.getByTestId('dictation-downloading')
    await expect(progress).toContainText(/Downloading speech model · [1-9]\d?%/)
    await shot(page, '03-downloading')

    await expect(page.getByTestId('dictation-notice')).toContainText('Speech model ready', { timeout: 10_000 })
    await shot(page, '04-ready')
  })

  test('shows live words as you speak, writes the tidied text, and one undo brings back what you said', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await api(request, 'POST', '/settings', { cleanup: true })
    await openJournal(page, testInfo)
    let releaseCleanup
    const cleanupHeld = new Promise((resolve) => { releaseCleanup = resolve })
    await page.route('**/api/dictation/cleanup', async (route) => {
      await cleanupHeld
      await route.continue()
    })

    const noteTop = async () => (await page.getByTestId('notes-editor').boundingBox()).y
    const before = await noteTop()
    await mic(page).click()
    const pill = page.getByTestId('dictation-listening')
    await expect(pill).toContainText('Listening')
    await expect(pill).toContainText('into Board journal')
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('dictation-ghost')).toContainText('so I think we', { timeout: 10_000 })
    await expectNote(page, '')
    // The status floats in the top bar: the note does not move, and the pill shares the icons' centerline.
    expect(await noteTop()).toBe(before)
    await expect(page.getByTestId('app-chrome').getByTestId('dictation-listening')).toBeVisible()
    const middle = (box) => box.y + box.height / 2
    expect(Math.abs(middle(await pill.boundingBox()) - middle(await page.getByTestId('settings-toggle').boundingBox()))).toBeLessThanOrEqual(0.5)
    await shot(page, '05-listening')

    await mic(page).click()
    await expect(page.getByTestId('dictation-finishing')).toContainText('Tidying up')
    await expect(page.getByTestId('dictation-ghost')).toHaveText(RAW)
    await shot(page, '06-finishing')
    releaseCleanup()

    await expectNote(page, TIDIED)
    await expect(page.getByTestId('dictation-ghost')).toHaveCount(0)
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied')
    await shot(page, '07-tidied')

    await page.keyboard.press('ControlOrMeta+z')
    await expectNote(page, RAW)
    await expect(page.getByTestId('dictation-done')).toContainText('Showing what you said')
    await page.getByTestId('dictation-original').click()
    await expectNote(page, TIDIED)
    await page.getByTestId('dictation-original').click()
    await expectNote(page, RAW)
    await shot(page, '08-original')

    await page.keyboard.type(' Done.')
    await expect(page.getByTestId('dictation-done')).toHaveCount(0)
  })

  test('Esc stops, and the words land mid-sentence with the right spacing', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await api(request, 'POST', '/settings', { cleanup: true })
    await openJournal(page, testInfo)
    await page.keyboard.type('Plan:')
    await mic(page).click()
    await expect(page.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await page.keyboard.press('Escape')
    await expectNote(page, `Plan: ${TIDIED}`)
    await expect(page.getByTestId('notes-pane')).toBeVisible()
  })

  test('keeps cleaned paragraphs through original toggles and a reload', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await api(request, 'POST', '/settings', { cleanup: true })
    const editor = await openJournal(page, testInfo)
    const raw = 'the demo went well people liked the canvas I think the notes need more work also the budget is 500 dollars we should review it on Friday'
    const cleaned = 'The demo went well. People liked the canvas. I think the notes need more work.\n\nAlso, the budget is 500 dollars. We should review it on Friday.'
    await page.route('**/api/dictation/sessions/*/stop', async (route) => {
      await route.fulfill({ json: { text: raw } })
    })
    await page.route('**/api/dictation/cleanup', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ text: raw })
      await route.fulfill({ json: { text: cleaned, raw, via: 'em' } })
    })
    await mic(page).click()
    await expect(page.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await mic(page).click()
    await expect(editor.locator('p')).toHaveText(cleaned.split('\n\n'))
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied by Em')
    await shot(page, '12-cleaned-paragraphs')
    await page.getByTestId('dictation-original').click()
    await expect(editor.locator('p')).toHaveText([raw])
    await page.getByTestId('dictation-original').click()
    await expect(editor.locator('p')).toHaveText(cleaned.split('\n\n'))
    // Wait for the existing board save before reloading its persisted note.
    await expect.poll(async () => {
      const response = await request.get(`/api/canvas/load?canvasId=daily-${DATE}`)
      return (await response.text()).includes('Also, the budget is 500 dollars.')
    }).toBe(true)
    await page.reload()
    await expect(page.getByTestId('notes-editor').locator('p')).toHaveText(cleaned.split('\n\n'))
  })

  test('holds Right ⌥ to talk; a quick ⌥ chord does not start it', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await api(request, 'POST', '/settings', { cleanup: true })
    await openJournal(page, testInfo)

    await page.keyboard.down('AltRight')
    await page.keyboard.press('KeyO')
    await page.keyboard.up('AltRight')
    await page.waitForTimeout(400)
    await expect(page.getByTestId('dictation-listening')).toHaveCount(0)

    await page.keyboard.down('AltRight')
    await expect(page.getByTestId('dictation-listening')).toContainText('let go of Right ⌥')
    await expect(page.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    // Option on the canvas means "comment here"; while a note has focus it stays talk.
    await expect(page.locator('.nce-root')).not.toHaveClass(/nce-root--comment-aim/)
    await shot(page, '09-push-to-talk')
    await page.keyboard.up('AltRight')
    await expectNote(page, TIDIED)
  })

  test('writes exactly what you said once cleanup is off in Settings', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await api(request, 'POST', '/settings', { cleanup: true })
    await page.goto('/home')
    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-nav-dictation').click()
    await expect(page.getByTestId('dictation-model-status')).toContainText('Downloaded · 672 MB')
    const toggle = page.getByTestId('dictation-cleanup')
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    if (OUT) await page.getByTestId('settings-modal').screenshot({ path: `${OUT}/10-settings.png`, animations: 'disabled' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect((await api(request, 'GET', '/settings')).cleanup).toBe(false)
    await page.keyboard.press('Escape')

    await openJournal(page, testInfo)
    await mic(page).click()
    await expect(page.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await mic(page).click()
    await expectNote(page, RAW)
    await expect(page.getByTestId('dictation-done')).toHaveCount(0)
    await api(request, 'POST', '/settings', { cleanup: true })
  })

  test('says plainly when macOS has the mic turned off', async ({ page, request }, testInfo) => {
    await modelReady(request)
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
    })
    await openJournal(page, testInfo)
    await mic(page).click()
    const error = page.getByTestId('dictation-error')
    await expect(error).toContainText('System Settings → Privacy & Security → Microphone → A6')
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('dictation-ghost')).toHaveCount(0)
    await expectNote(page, '')
    await shot(page, '11-mic-blocked')
  })
})

test.describe('notes dictation (browser)', () => {
  test.use({ userAgent: undefined })

  test('has no mic and no Dictation settings in a plain browser', async ({ page }, testInfo) => {
    await openJournal(page, testInfo)
    await expect(page.getByTestId('notes-toolbar').getByRole('button')).toHaveCount(11)
    await expect(mic(page)).toHaveCount(0)
    await page.getByTestId('settings-toggle').click()
    await expect(page.getByTestId('settings-nav-em')).toBeVisible()
    await expect(page.getByTestId('settings-nav-dictation')).toHaveCount(0)
  })
})
