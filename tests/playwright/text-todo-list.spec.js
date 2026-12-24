/**
 * A text frame holds a real to-do list, and Em changes list types through it.
 *
 *  - Em asked for checkboxes (even typing "☐") lands a real to-do list: boxes,
 *    no typed marks, the words where a bullet's words start.
 *  - Asked back to a normal list (even typing "• "), it is a real bulleted list
 *    again: one bullet per line, hanging indent, no doubled mark.
 *  - The boxes do not move when the frame opens for editing, and ticking one
 *    there is saved.
 *  - The text toolbar offers bullets, numbers and to-dos.
 *
 * Route: /canvas-bench (shared page).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { caretToLineStart, selectToLineEnd } from './helpers/keys.js'
import { proofPath } from './helpers/proof.js'

let page
test.describe.configure({ mode: 'serial' })

const AGENDA = "<p>Today's agenda</p><p>@ work</p><ul><li><p>list of designers and their focus now and for H1</p></li>" +
  '<li><p>mapping the planning process so design shows up</p></li><li><p>audit current prototype and agentic responses</p></li></ul>' +
  '<p>@ home</p><ul><li><p>workout</p></li><li><p>book dentist appointment</p></li></ul>'

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ deviceScaleFactor: 2 })
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`${BENCH_PATH}?test=1&canvasId=text-todo-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
})

test.afterAll(async () => { await page?.close() })

async function placeAgenda() {
  await page.evaluate((html) => {
    const s = window.__canvasStore()
    s.setEditingId(null)
    s.reset()
    s.setCurrentTool('select')
    s.addShape({ id: 'agenda', type: 'text', x: 160, y: 80, w: 320, h: 300, props: { content: '', htmlContent: html, fontFamily: 'sans', fontSize: 18, textAlign: 'left' } })
  }, AGENDA)
  await page.locator('.nce-shape[data-id="agenda"] .nce-text__content--rich').waitFor()
}

/** Em rewrites the frame's whole text, as change_board's update does. */
async function emRewrites(content) {
  await page.evaluate((content) => window.__executeEmAction('update', { id: 'agenda', config: { content } }), content)
}

const face = () => page.locator('.nce-shape[data-id="agenda"]')
const shot = async (name) => {
  const box = await face().boundingBox()
  await page.screenshot({ path: proofPath(name), clip: { x: box.x - 24, y: box.y - 24, width: box.width + 48, height: box.height + 48 } })
}

test('Em typing boxes lands a real to-do list', async () => {
  await placeAgenda()
  await shot('text-todo-0-bullets.png')
  await emRewrites("Today's agenda\n@ work\n☐ list of designers and their focus now and for H1\n☐ mapping the planning process so design shows up\n☐ audit current prototype and agentic responses\n@ home\n☐ workout\n☐ book dentist appointment")
  const rest = face().locator('.nce-text__content--rich')
  await expect(rest.locator('ul[data-type="taskList"]')).toHaveCount(2)
  await expect(rest.locator('input[type="checkbox"]')).toHaveCount(5)
  await expect(rest).not.toContainText('☐')
  // The words start where a bullet's words started: the box sits in the bullet's gutter.
  const firstWords = await rest.locator('li[data-type="taskItem"] > div').first().boundingBox()
  const heading = await rest.locator('p').first().boundingBox()
  expect(firstWords.x - heading.x).toBeGreaterThan(18)
  expect(firstWords.x - heading.x).toBeLessThan(30)
  await shot('text-todo-1-todos.png')
})

test('The boxes stay put when the frame opens, and a tick there is saved', async () => {
  const restBoxes = await face().locator('input[type="checkbox"]').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return [r.x, r.y]
  }))
  await page.evaluate(() => window.__canvasStore().setEditingId('agenda'))
  const editor = page.locator('.nce-shape[data-id="agenda"] .ProseMirror')
  await editor.waitFor({ state: 'visible' })
  const editBoxes = await editor.locator('input[type="checkbox"]').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return [r.x, r.y]
  }))
  expect(editBoxes).toHaveLength(restBoxes.length)
  editBoxes.forEach(([x, y], i) => {
    expect(Math.abs(x - restBoxes[i][0])).toBeLessThan(0.75)
    expect(Math.abs(y - restBoxes[i][1])).toBeLessThan(0.75)
  })
  await editor.locator('input[type="checkbox"]').nth(3).click()
  await shot('text-todo-2-editing-ticked.png')
  await page.evaluate(() => window.__canvasStore().setEditingId(null))
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes.agenda.props.htmlContent))
    .toMatch(/data-checked="true"[^]*workout/)
  await shot('text-todo-3-ticked-at-rest.png')
})

test('Em typing bullets turns it back into a real bulleted list', async () => {
  await emRewrites("Today's agenda\n@ work\n• list of designers and their focus now and for H1\n• mapping the planning process so design shows up\n• audit current prototype and agentic responses\n@ home\n• workout\n• book dentist appointment")
  const rest = face().locator('.nce-text__content--rich')
  await expect(rest.locator('ul[data-type="taskList"]')).toHaveCount(0)
  await expect(rest.locator('ul > li')).toHaveCount(5)
  await expect(rest).not.toContainText('•')
  await shot('text-todo-4-back-to-bullets.png')
})

test('The text toolbar switches between bullets, numbers and to-dos', async () => {
  await placeAgenda()
  await page.evaluate(() => window.__canvasStore().setSelection(['agenda']))
  await page.evaluate(() => window.__canvasStore().setEditingId('agenda'))
  const editor = page.locator('.nce-shape[data-id="agenda"] .ProseMirror')
  await editor.waitFor({ state: 'visible' })
  // Select both home items, as a person would before switching the list type.
  const inEditor = (read) => page.evaluate(`(${read})(document.querySelector('.nce-shape[data-id="agenda"] .ProseMirror').editor.state)`)
  const caretLine = () => inEditor(({ selection }) => selection.$from.parent.textContent)
  const editorSelected = () => inEditor(({ doc, selection }) => doc.textBetween(selection.from, selection.to, ' | '))
  // A text box settles its size as it opens, so a click can land a line off. Click until the caret is in the line.
  await expect(async () => {
    await editor.getByText('workout').click()
    expect(await caretLine()).toBe('workout')
  }).toPass()
  // The editor hears about a selection made with the keys a moment after the browser, so wait for it after each one.
  await caretToLineStart(page)
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(editorSelected).toMatch(/^workout \| /)
  await selectToLineEnd(page)
  await expect.poll(editorSelected).toBe('workout | book dentist appointment')
  const toolbar = page.locator('.nce-rich-text-toolbar')
  await expect(toolbar.getByRole('button', { name: 'Bullet List' })).toBeVisible()
  await toolbar.getByRole('button', { name: 'Todo List' }).click()
  await expect(editor.locator('ul[data-type="taskList"] li')).toHaveCount(2)
  const bar = await toolbar.boundingBox()
  const box = await face().boundingBox()
  const top = Math.min(bar.y, box.y) - 16
  await page.screenshot({ path: proofPath('text-todo-5-toolbar.png'), clip: { x: Math.min(bar.x, box.x) - 16, y: top, width: Math.max(bar.width, box.width) + 32, height: box.y + box.height - top + 16 } })
  await toolbar.getByRole('button', { name: 'Numbered List' }).click()
  await expect(editor.locator('ol li')).toHaveCount(2)
  await page.evaluate(() => window.__canvasStore().setEditingId(null))
})
