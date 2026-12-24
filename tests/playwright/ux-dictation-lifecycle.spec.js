import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'
import { proofPath } from './helpers/proof.js'

const WAV = fileURLToPath(new URL('../../test/fixtures/dictation/ask-not.wav', import.meta.url))
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 A6Desktop/1.0.0'
const RAW = 'Um, so I think we should, uh, ship the the journal on Friday.'
const TIDIED = 'So I think we should ship the journal on Friday.'

test.use({
  deviceScaleFactor: 2,
  userAgent: DESKTOP_UA,
  permissions: ['microphone'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`],
  },
})
test.describe.configure({ mode: 'serial' })

async function mockEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      return Promise.resolve(new Response(
        'data: {"type":"text","text":"Got it."}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

async function mockDictation(page, { state = 'ready', via = 'em', onStop, onCleanup } = {}) {
  const words = RAW.split(' ')
  let pushes = 0
  const status = {
    enabled: true,
    engine: 'fake',
    language: 'en',
    settings: { cleanup: true },
    model: { state, receivedBytes: state === 'ready' ? 1 : 0, totalBytes: 672_000_000, error: '', source: 'Hugging Face', models: [], dir: '' },
  }
  await page.route('**/api/dictation/sessions/*', (route) => route.fulfill({ json: {} }))
  await page.route('**/api/dictation/status', (route) => route.fulfill({ json: status }))
  await page.route('**/api/dictation/sessions', (route) => {
    pushes = 0
    return route.fulfill({ json: { id: 'c22-spec' } })
  })
  await page.route('**/api/dictation/sessions/*/audio', (route) => {
    pushes += 1
    return route.fulfill({ json: { text: '', partial: words.slice(0, Math.ceil(pushes / 3)).join(' '), speaking: true } })
  })
  await page.route('**/api/dictation/sessions/*/stop', async (route) => {
    onStop?.()
    await route.fulfill({ json: { text: RAW } })
  })
  await page.route('**/api/dictation/cleanup', async (route) => {
    if (onCleanup) await onCleanup()
    await route.fulfill({ json: { text: TIDIED, raw: RAW, via } })
  })
}

async function openBoard(page, testInfo) {
  const date = freshDailyDate(testInfo)
  await page.goto(`/canvas/${date}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect(page.getByTestId('dictation-pill')).toBeAttached()
}

async function editSticky(page, content = '') {
  const id = await page.evaluate((text) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const created = store.addShape({
      type: 'note',
      x: 280,
      y: 220,
      w: 240,
      h: 220,
      props: { variant: 'sticky', color: '#F5CA49', content: text, fontSize: 18 },
    })
    store.setSelection([created])
    store.setEditingId(created)
    return created
  }, content)
  const prose = page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`)
  await expect(prose).toBeFocused({ timeout: 5_000 })
  await page.keyboard.press('Control+End')
  return { id, prose, box: page.locator(`.nce-shape[data-id="${id}"]`) }
}

const textOf = (prose) => prose.evaluate((el) => el.editor.state.doc.textContent)

test.describe('UX dictation lifecycle and mic cleanup', () => {
  test('double-Escape while finishing stops once and preserves the transcript', async ({ page }, testInfo) => {
    let stopCalls = 0
    let releaseCleanup
    const cleanupGate = new Promise((resolve) => { releaseCleanup = resolve })
    await mockEm(page)
    await mockDictation(page, {
      onStop: () => { stopCalls += 1 },
      onCleanup: () => cleanupGate,
    })
    await openBoard(page, testInfo)

    const { id, prose, box } = await editSticky(page)
    await page.keyboard.down('AltRight')
    await expect(box.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('dictation-finishing')).toContainText('Tidying up')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.up('AltRight')

    await expect.poll(() => stopCalls, { timeout: 5_000 }).toBe(1)
    await expect(page.getByTestId('dictation-error')).toHaveCount(0)
    expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(id)

    releaseCleanup()
    await expect.poll(() => textOf(prose)).toBe(TIDIED)
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied by Em')
    expect(stopCalls).toBe(1)
  })

  test('Escape dismisses consent, error, and rescue cards cleanly', async ({ page }, testInfo) => {
    await mockEm(page)
    await mockDictation(page, { state: 'missing' })
    await openBoard(page, testInfo)

    await page.getByTestId('notes-toggle').click()
    await expect(page.getByTestId('notes-title')).toHaveText('Board journal')
    await page.getByTestId('notes-tool-mic').click()
    await expect(page.getByTestId('dictation-consent')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('dictation-consent')).toHaveCount(0)
    await expect(page.getByTestId('notes-pane')).toBeVisible()

    await mockDictation(page, { state: 'ready' })
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
    })
    await page.getByTestId('notes-tool-mic').click()
    await expect(page.getByTestId('dictation-error')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('dictation-error')).toHaveCount(0)

    await page.reload()
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
    await expect(page.getByTestId('dictation-pill')).toBeAttached()
    const { box } = await editSticky(page)
    await page.keyboard.down('AltRight')
    await expect(box.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await page.evaluate(() => window.__canvasStore().setEditingId(null))
    await expect(page.getByTestId('dictation-rescue')).toContainText(TIDIED)
    await page.keyboard.up('AltRight')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('dictation-rescue')).toHaveCount(0)
  })

  test('tracks live textarea edits, clears stale DoneText on Em send, and saves 2x proof', async ({ page }, testInfo) => {
    await mockEm(page)
    await mockDictation(page, { via: 'em' })
    await openBoard(page, testInfo)

    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.setCamera({ x: 0, y: 0, z: 1 })
      store.addShape({
        type: 'note',
        x: 240,
        y: 220,
        w: 240,
        h: 180,
        props: { variant: 'sticky', color: '#F5CA49', content: 'Dictation lifecycle verified', fontSize: 18 },
      })
    })

    await page.getByTestId('em-toggle').click()
    const input = page.locator('[data-testid="em-input"]:visible')
    await input.click()
    await input.fill('Draft: hello')

    await page.keyboard.down('AltRight')
    await expect(page.getByTestId('dictation-stream')).toContainText('so I think', { timeout: 10_000 })
    await page.keyboard.insertText(' now')
    await expect(input).toHaveValue('Draft: hello now')
    await page.keyboard.up('AltRight')

    const expected = `Draft: hello now so I think we should ship the journal on Friday.`
    await expect(input).toHaveValue(expected)
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied by Em')
    await expect(page.getByTestId('dictation-original')).toBeVisible()

    await input.press('Enter')
    await expect(input).toHaveValue('')
    await expect(page.getByTestId('dictation-done')).toHaveCount(0)
    await expect(page.getByTestId('em-panel')).toContainText(expected)

    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
    })
    await input.click()
    await page.keyboard.down('AltRight')
    await expect(page.getByTestId('dictation-error')).toBeVisible({ timeout: 5_000 })
    await page.keyboard.up('AltRight')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('dictation-error')).toHaveCount(0)
    await expect(page.getByTestId('dictation-consent')).toHaveCount(0)
    await expect(page.getByTestId('dictation-rescue')).toHaveCount(0)
    await expect(page.getByTestId('dictation-done')).toHaveCount(0)

    await page.screenshot({ path: proofPath('ux-dictation-lifecycle-after.png'), animations: 'disabled' })
  })
})
