import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'
import { caretToEnd } from './helpers/keys.js'

/**
 * Dictation into whichever surface has focus: canvas stickies, text boxes,
 * mind-map ideas, documents, and Em's composer. Chromium's fake mic plays a
 * WAV through the real capture path; the dictation HTTP answers are faked in
 * the page, because notes-dictation.spec.js removes the model and turns
 * cleanup off on the shared server while it runs. Every surface is checked
 * for layout shift. Set A6_PROOF_DIR to save a picture of each surface.
 */

const WAV = fileURLToPath(new URL('../../test/fixtures/dictation/ask-not.wav', import.meta.url))
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 A6Desktop/1.0.0'
const RAW = 'Um, so I think we should, uh, ship the the journal on Friday.'
const TIDIED = 'So I think we should ship the journal on Friday.'
const PARA_RAW = 'the demo went well also the budget is fine'
const PARAS = 'The demo went well.\n\nAlso, the budget is fine.'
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

/** The runtime's dictation answers, faked in the page: model ready, words revealed as audio arrives. */
async function fakeDictation(page) {
  const words = RAW.split(' ')
  let pushes = 0
  const status = {
    enabled: true, engine: 'fake', language: 'en', settings: { cleanup: true },
    model: { state: 'ready', receivedBytes: 1, totalBytes: 1, error: '', source: 'Hugging Face', models: [], dir: '' },
  }
  await page.route('**/api/dictation/sessions/*', (route) => route.fulfill({ json: {} }))
  await page.route('**/api/dictation/status', (route) => route.fulfill({ json: status }))
  await page.route('**/api/dictation/sessions', (route) => { pushes = 0; return route.fulfill({ json: { id: 'spec' } }) })
  await page.route('**/api/dictation/sessions/*/audio', (route) => {
    pushes += 1
    return route.fulfill({ json: { text: '', partial: words.slice(0, Math.ceil(pushes / 3)).join(' '), speaking: true } })
  })
  await page.route('**/api/dictation/sessions/*/stop', (route) => route.fulfill({ json: { text: RAW } }))
  await page.route('**/api/dictation/cleanup', (route) => route.fulfill({ json: { text: TIDIED, raw: RAW, via: 'local' } }))
}

/** Later routes win: this dictation hears PARA_RAW and Em tidies it into two paragraphs. */
async function speakParagraphs(page) {
  await page.route('**/api/dictation/sessions/*/stop', (route) => route.fulfill({ json: { text: PARA_RAW } }))
  await page.route('**/api/dictation/cleanup', (route) => route.fulfill({ json: { text: PARAS, raw: PARA_RAW, via: 'em' } }))
}

async function openBoard(page, testInfo) {
  const date = freshDailyDate(testInfo)
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await fakeDictation(page)
  await page.goto(`/canvas/${date}`)
  await page.waitForSelector('.nce-root')
  // The pill mounts once dictation status has loaded; keys do nothing before that.
  await expect(page.getByTestId('dictation-pill')).toBeAttached()
}

/** Adds a shape and opens it for editing with the caret at the end. */
async function editShape(page, shape) {
  const id = await page.evaluate((s) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const created = store.addShape(s)
    store.setSelection([created])
    store.setEditingId(created)
    return created
  }, shape)
  const prose = page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`)
  await expect(prose).toBeFocused({ timeout: 5_000 })
  await caretToEnd(page)
  return { id, prose, box: page.locator(`.nce-shape[data-id="${id}"]`) }
}

const textOf = (prose) => prose.evaluate((el) => el.editor.state.doc.textContent)
const expectText = (prose, text) => expect.poll(() => textOf(prose)).toBe(text)
const rect = async (locator) => {
  const { x, y, width } = await locator.boundingBox()
  return { x, y, width }
}

/** Holds Right ⌥, checks the pill and the surface do not move, and lets go. */
async function holdToTalk(page, { into, surface, ghostIn, name }) {
  const before = await rect(surface)
  await page.keyboard.down('AltRight')
  const pill = page.getByTestId('dictation-listening')
  await expect(pill).toContainText(`into ${into}`)
  expect(await rect(surface), `${into} moved when listening started`).toEqual(before)
  if (ghostIn) await expect(ghostIn.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
  else await expect(page.getByTestId('dictation-stream')).toContainText('so I think', { timeout: 10_000 })
  expect(await rect(surface), `${into} moved while words streamed`).toEqual(before)
  await shot(page, name)
  await page.keyboard.up('AltRight')
}

test.describe('dictation into the focused surface (Mac app)', () => {
  test('sticky note: live grey words, tidied insert, ⌘Z and Show original', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const { prose, box } = await editShape(page, {
      type: 'note', x: 320, y: 220, w: 240, h: 240,
      props: { variant: 'sticky', color: '#F5CA49', content: 'Plan:', fontSize: 20 },
    })
    await holdToTalk(page, { into: 'Sticky note', surface: box, ghostIn: box, name: '01-sticky-listening' })
    await expectText(prose, `Plan: ${TIDIED}`)
    await expect(box.getByTestId('dictation-ghost')).toHaveCount(0)
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied')
    await shot(page, '02-sticky-tidied')
    await page.keyboard.press('ControlOrMeta+z')
    await expectText(prose, `Plan: ${RAW}`)
    await page.getByTestId('dictation-original').click()
    await expectText(prose, `Plan: ${TIDIED}`)
    await expect(prose).toBeFocused()
    await expect.poll(() => page.evaluate(() => {
      const store = window.__canvasStore()
      return Object.values(store.shapes).find((s) => s.type === 'note')?.props.content
    })).toContain('ship the journal on Friday.')
  })

  test('sticky note: Esc stops dictation and keeps the sticky open', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const { id, prose, box } = await editShape(page, {
      type: 'note', x: 320, y: 220, w: 240, h: 240,
      props: { variant: 'sticky', color: '#F5CA49', content: '', fontSize: 20 },
    })
    await page.keyboard.down('AltRight')
    await expect(box.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await page.keyboard.press('Escape')
    await page.keyboard.up('AltRight')
    await expectText(prose, TIDIED)
    expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(id)
  })

  test('text box: words land at the caret with paragraphs kept', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    await speakParagraphs(page)
    const { prose, box } = await editShape(page, {
      type: 'text', x: 300, y: 240, w: 360, h: 40,
      props: { content: '', fontSize: 20 },
    })
    await holdToTalk(page, { into: 'Text box', surface: box, ghostIn: box, name: '03-text-listening' })
    await expect(prose.locator('p')).toHaveText(PARAS.split('\n\n'))
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied by Em')
    await shot(page, '04-text-paragraphs')
    await page.keyboard.press('ControlOrMeta+z')
    await expectText(prose, PARA_RAW)
  })

  test('mind-map idea: one label, so paragraph breaks become spaces', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    await speakParagraphs(page)
    const { prose, box } = await editShape(page, { type: 'mindnode', x: 360, y: 260, w: 120, h: 40, props: { content: '' } })
    await holdToTalk(page, { into: 'Mind map idea', surface: box, ghostIn: box, name: '05-mindnode-listening' })
    await expect(prose.locator('p')).toHaveCount(1)
    await expectText(prose, 'The demo went well. Also, the budget is fine.')
    await page.getByTestId('dictation-original').click()
    await expectText(prose, PARA_RAW)
  })

  test('document: dictates into the open document and keeps paragraphs', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const { prose, box } = await editShape(page, {
      type: 'document', x: 280, y: 160, w: 420, h: 300,
      props: { title: 'Launch plan', content: '<p>Notes: </p>', tags: [], background: '#FFFFFF', fontSize: 16, fontFamily: 'sans', textAlign: 'left' },
    })
    await holdToTalk(page, { into: 'Launch plan', surface: box, ghostIn: box, name: '06-document-listening' })
    await expectText(prose, `Notes: ${TIDIED}`)
    await page.keyboard.press('ControlOrMeta+z')
    await expectText(prose, `Notes: ${RAW}`)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expectText(prose, `Notes: ${TIDIED}`)
  })

  test('Em: the pill carries the live words; the text lands in the composer and is not sent', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    let sent = 0
    await page.route((url) => url.pathname === '/api/muse/v2', (route) => { sent += 1; return route.abort() })
    await page.getByTestId('em-toggle').click()
    const input = page.locator('[data-testid="em-input"]:visible')
    await input.click()
    await input.fill('Draft: ')
    const panel = page.getByTestId('em-panel')
    await holdToTalk(page, { into: 'Em', surface: panel, name: '07-em-listening' })
    await expect(input).toHaveValue(`Draft: ${TIDIED}`)
    await expect(page.getByTestId('dictation-done')).toContainText('Tidied')
    await shot(page, '08-em-landed')
    await page.getByTestId('dictation-original').click()
    await expect(input).toHaveValue(`Draft: ${RAW}`)
    await page.getByTestId('dictation-original').click()
    await expect(input).toHaveValue(`Draft: ${TIDIED}`)
    await input.press('ControlOrMeta+z')
    await expect(input).toHaveValue(`Draft: ${RAW}`)
    await page.waitForTimeout(500)
    expect(sent).toBe(0)
    await expect(input).toBeFocused()
  })

  test('Em: blank lines between paragraphs stay in the draft', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    await speakParagraphs(page)
    await page.getByTestId('em-toggle').click()
    const input = page.locator('[data-testid="em-input"]:visible')
    await input.click()
    await page.keyboard.down('AltRight')
    await expect(page.getByTestId('dictation-stream')).toContainText('so I think', { timeout: 10_000 })
    await page.keyboard.up('AltRight')
    await expect(input).toHaveValue(PARAS)
  })

  test('nothing focused: the pill says where to click and nothing listens', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const canvas = page.locator('.nce-root')
    const box = await canvas.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 80)
    await page.keyboard.down('AltRight')
    await expect(page.getByTestId('dictation-notice')).toContainText('Click into a note, sticky, text box, or Em first.')
    await shot(page, '09-no-target')
    await page.keyboard.up('AltRight')
    await page.waitForTimeout(300)
    await expect(page.getByTestId('dictation-listening')).toHaveCount(0)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 80)
    await expect(page.getByTestId('dictation-notice')).toHaveCount(0)
  })

  test('closing the sticky mid-dictation keeps the words in a card instead of dropping them', async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const { box } = await editShape(page, {
      type: 'note', x: 320, y: 220, w: 240, h: 240,
      props: { variant: 'sticky', color: '#F5CA49', content: '', fontSize: 20 },
    })
    await page.keyboard.down('AltRight')
    await expect(box.getByTestId('dictation-ghost')).toContainText('so I think', { timeout: 10_000 })
    await page.evaluate(() => window.__canvasStore().setEditingId(null))
    await expect(page.getByTestId('dictation-rescue')).toContainText(TIDIED)
    await shot(page, '10-rescue')
    await page.keyboard.up('AltRight')
    await page.getByTestId('dictation-rescue').getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByTestId('dictation-rescue')).toHaveCount(0)
  })
})
