/**
 * Pen and highlighter markup must never trigger native browser text selection
 * inside documents or notes.
 *
 * Run: npx playwright test tests/playwright/native-draw-no-text-selection.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
})

test.afterAll(async () => { await page?.close() })

async function seedDocAndNote() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.setCurrentTool('select')
    store.deleteShapes(Object.keys(store.shapes || {}))
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'doc-markup',
      type: 'document',
      pageId: store.currentPageId,
      parentId: null,
      rotation: 0,
      x: 120,
      y: 120,
      w: 440,
      h: 280,
      props: {
        title: 'Policy Notes',
        content: '<p>New York — SAFE for Kids Act. Applies to covered social-media platforms and minors; its rules address personalized addictive feeds and overnight notifications.</p>',
      },
    })
    store.addShape({
      id: 'note-markup',
      type: 'note',
      pageId: store.currentPageId,
      parentId: null,
      rotation: 0,
      x: 620,
      y: 120,
      w: 280,
      h: 220,
      props: {
        content: 'Important takeaway to underline and highlight during review.',
      },
    })
  })
  await expect(page.locator('[data-id="doc-markup"] .nce-document__content')).toBeVisible()
  await expect(page.locator('[data-id="note-markup"] .nce-note')).toBeVisible()
}

for (const tool of ['draw', 'highlight']) {
  test(`${tool}: dragging over a document or note creates ink without selecting text`, async () => {
    await seedDocAndNote()
    await page.evaluate((t) => window.__canvasStore().setCurrentTool(t), tool)
    await expect(page.locator('.nce-root')).toHaveClass(/nce-root--draw-tools/)

    const docUserSelect = await page.locator('[data-id="doc-markup"] .nce-document__content .ProseMirror')
      .evaluate((el) => getComputedStyle(el).userSelect)
    expect(docUserSelect).toBe('none')

    const docBox = await page.locator('[data-id="doc-markup"] .nce-document__content').boundingBox()
    await page.mouse.move(docBox.x + 30, docBox.y + 30)
    await page.mouse.down()
    await page.mouse.move(docBox.x + 320, docBox.y + 95, { steps: 14 })
    await page.mouse.up()

    const selAfterDoc = await page.evaluate(() => ({
      text: window.getSelection()?.toString() ?? '',
      collapsed: window.getSelection()?.isCollapsed ?? true,
    }))
    expect(selAfterDoc.text).toBe('')
    expect(selAfterDoc.collapsed).toBe(true)

    const noteBox = await page.locator('[data-id="note-markup"] .nce-note').boundingBox()
    await page.mouse.move(noteBox.x + 30, noteBox.y + 40)
    await page.mouse.down()
    await page.mouse.move(noteBox.x + 220, noteBox.y + 110, { steps: 14 })
    await page.mouse.up()

    const selAfterNote = await page.evaluate(() => ({
      text: window.getSelection()?.toString() ?? '',
      collapsed: window.getSelection()?.isCollapsed ?? true,
    }))
    expect(selAfterNote.text).toBe('')
    expect(selAfterNote.collapsed).toBe(true)

    await expect.poll(async () => page.evaluate(() => (
      Object.values(window.__canvasStore().shapes || {}).filter((s) => s.type === 'draw').length
    ))).toBe(2)
  })
}

test('switching to highlighter while editing a document exits edit mode and clears existing text selection', async () => {
  await seedDocAndNote()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId('doc-markup')
  })
  const editorEl = page.locator('[data-id="doc-markup"] .nce-document--editing .ProseMirror')
  await expect(editorEl).toBeVisible()
  await expect(editorEl).toBeFocused()

  await page.evaluate(() => {
    const el = document.querySelector('[data-id="doc-markup"] .nce-document--editing .ProseMirror p')
    if (!el || !el.firstChild) return
    const range = document.createRange()
    range.setStart(el.firstChild, 0)
    range.setEnd(el.firstChild, 18)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  const beforeSwitch = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  expect(beforeSwitch.length).toBeGreaterThan(0)

  await page.evaluate(() => window.__canvasStore().setCurrentTool('highlight'))

  await expect.poll(async () => page.evaluate(() => ({
    editingId: window.__canvasStore().editingId,
    selectedText: window.getSelection()?.toString() ?? '',
  }))).toEqual({ editingId: null, selectedText: '' })
})
