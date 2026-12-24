/**
 * Writing in a text box follows the Mac's own rules.
 *
 *  - Right-click while writing opens the system text menu (spelling
 *    suggestions), not A6's shape menu, and the edit stays open.
 *  - Standard text keys (undo, word and line jumps, select) stay with the editor.
 *  - A numbered list with 10+ items keeps "10." inside the box.
 *
 * Route: /canvas-bench (shared page).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { caretToEnd, isMac } from './helpers/keys.js'
import { proofPath } from './helpers/proof.js'

let page
test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`${BENCH_PATH}?test=1&canvasId=writing-native-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
})

test.afterAll(async () => { await page?.close() })

let seq = 0

/** What the editor holds, and what the browser shows as selected. The editor hears about a new selection a moment after the browser. */
const writingState = () => page.evaluate(() => {
  const { view, state: { doc, selection } } = document.querySelector('.ProseMirror').editor
  const native = window.getSelection()
  return {
    text: doc.textContent,
    editorSelected: doc.textBetween(selection.from, selection.to),
    browserSelected: native.toString(),
    caretAtEnd: view.hasFocus() && native.isCollapsed && selection.empty && doc.textBetween(selection.to, doc.content.size) === '',
  }
})

/** A fresh text box (own id, so the editor never keeps the last test's text), open for writing. */
async function editText(html, { w = 320, font = 'sans' } = {}) {
  const id = `t${++seq}`
  await page.evaluate(({ html, id, w, font }) => {
    const s = window.__canvasStore()
    s.setEditingId(null)
    s.reset()
    s.setCurrentTool('select')
    s.addShape({ id, type: 'text', x: 160, y: 120, w, h: 60, props: { content: '', htmlContent: html, fontFamily: font, fontSize: 18, textAlign: 'left' } })
    s.setSelection([id])
  }, { html, id, w, font })
  // The shape mounts on the next frame; open it for editing once it is there.
  await page.locator(`.nce-shape[data-id="${id}"]`).waitFor()
  await page.evaluate((id) => window.__canvasStore().setEditingId(id), id)
  const editor = page.locator('.ProseMirror')
  await editor.waitFor({ state: 'visible', timeout: 5000 })
  // Opening puts the caret at the end a few frames later, over any selection made before that.
  await expect.poll(writingState).toMatchObject({ caretAtEnd: true })
  await editor.click()
  return { editor, id }
}

/** Whether each key's default action was blocked by A6. */
async function blockedKeys(keys) {
  await page.evaluate(() => {
    window.__blocked = []
    window.__keyProbe ||= window.addEventListener('keydown', (e) => {
      setTimeout(() => { if (e.defaultPrevented) window.__blocked.push(e.key) }, 0)
    }, true) || true
  })
  for (const key of keys) await page.keyboard.press(key)
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)))
  return page.evaluate(() => window.__blocked)
}

test('Right-click while writing leaves the system text menu alone', async () => {
  const { editor, id } = await editText('<p>faster iterations &amp; recilliance needed</p>')
  const result = page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('contextmenu', (e) => setTimeout(() => resolve(e.defaultPrevented), 0), { once: true, capture: true })
  }))
  await editor.click({ button: 'right' })
  expect(await result).toBe(false)
  await expect(page.locator('.nce-context-menu')).toHaveCount(0)
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(id)
})

test('Right-click on a shape that is not being edited still opens the shape menu', async () => {
  const { id } = await editText('<p>Shape menu</p>')
  await page.evaluate(() => window.__canvasStore().setEditingId(null))
  const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
  await page.mouse.click(box.x + 20, box.y + box.height / 2, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.mouse.click(40, 600)
})

test('Standard Mac text keys stay with the editor', async () => {
  const text = 'faster iterations needed'
  const { id } = await editText(`<p>${text}</p>`)
  // A second shape, so a select-all that reached the board would show.
  await page.evaluate(() => window.__canvasStore().addShape({ id: 'bystander', type: 'text', x: 160, y: 400, w: 200, h: 60, props: { content: 'Not this' } }))
  await caretToEnd(page)
  await expect.poll(writingState).toMatchObject({ text, caretAtEnd: true })
  // Select all is the editor's: it takes the text, and the board's selection stays as it was.
  await page.keyboard.press('ControlOrMeta+a')
  await expect.poll(writingState).toMatchObject({ text, editorSelected: text, browserSelected: text })
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([id])

  // Linux ProseMirror handles ArrowUp itself when the whole document is selected.
  await caretToEnd(page)
  await expect.poll(writingState).toMatchObject({ text, caretAtEnd: true })

  // Bold, italic, undo and (on a Mac) ⌘A are the editor's own: it blocks the browser default to apply them.
  const editorsOwn = ['b', 'i', 'z', 'Z', ...(isMac ? ['a'] : [])]
  const blockedByA6 = async (keys) => (await blockedKeys(keys)).filter((k) => !editorsOwn.includes(k))
  expect(await blockedByA6([
    'Meta+z', 'Meta+Shift+z', 'Meta+a', 'Meta+c', 'Meta+x', 'Meta+v', 'Meta+b', 'Meta+i',
    'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+Shift+ArrowLeft', 'Meta+ArrowLeft', 'Meta+ArrowRight',
    'Meta+ArrowUp', 'Meta+ArrowDown', 'Meta+Shift+ArrowLeft',
  ])).toEqual([])

  // With text selected, ⌥⌫ is the editor's delete. Word delete is the browser's, and needs a plain caret in both.
  await caretToEnd(page)
  await expect.poll(writingState).toMatchObject({ text, caretAtEnd: true })
  expect(await blockedByA6(['Alt+Backspace'])).toEqual([])
  if (isMac) await expect.poll(async () => (await writingState()).text.trimEnd()).toBe('faster iterations')

  expect(await blockedByA6(['Shift+ArrowLeft', 'Meta+;', 'Meta+Shift+;'])).toEqual([])
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBe(id)
})

for (const font of ['sans', 'mono']) test(`A numbered list of 10+ items keeps "10." inside the text box (${font})`, async () => {
  // Mono draws "10. " a full character per glyph, wider than the sans gutter.
  const items = Array.from({ length: 11 }, (_, i) => `<li><p>item ${i + 1}</p></li>`).join('')
  const { id } = await editText(`<ol>${items}</ol>`, { font })
  const overflow = await page.evaluate((id) => {
    const box = document.querySelector(`.nce-shape[data-id="${id}"]`).getBoundingClientRect()
    const li = document.querySelectorAll('.ProseMirror ol > li')[9]
    // The marker sits left of the li's content box; measure it with a range.
    const style = getComputedStyle(li.parentElement)
    const gutter = parseFloat(style.paddingLeft)
    const probe = document.createElement('span')
    probe.textContent = '10. '
    // Computed `font` shorthand reads back empty, so copy family and size one by one.
    const { fontFamily, fontSize } = getComputedStyle(li)
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${fontFamily};font-size:${fontSize}`
    document.body.appendChild(probe)
    const markerW = probe.getBoundingClientRect().width
    probe.remove()
    const z = window.__canvasStore().camera.z
    return { gutter: gutter * z, markerW: markerW * z, boxLeft: box.left, liLeft: li.getBoundingClientRect().left }
  }, id)
  expect(overflow.liLeft - overflow.markerW).toBeGreaterThanOrEqual(overflow.boxLeft)
  await page.screenshot({ path: proofPath(`writing-native-list-10-${font}.png`) })
})
