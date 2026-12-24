/**
 * Undo after list toggle + spacing between paragraph and list.
 *
 * Route: /canvas-bench (shared page).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const NOTE_ID = 'note-a6-332-list-undo'
const TEXT_ID = 'text-a6-332-list-undo'

const HEADING_HTML = '<h2><strong>What the configuration contains:</strong></h2><p>Body line</p>'
const GAP_HTML =
  '<p>The configuration contains:</p><p></p><ol><li><p>A client profile</p></li><li><p>A relationship configuration</p></li></ol>'

const EMPTY_P_BEFORE_OL = new RegExp('<p>(\\s|&nbsp;)*?</p>\\s*<ol>', 'i')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function seedNote({ id = NOTE_ID, html, editing = true, fontSize = 36 } = {}) {
  await page.evaluate(({ shapeId, htmlContent, isEditing, fontSize: fs }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: shapeId,
      type: 'note',
      x: 200,
      y: 140,
      w: 360,
      h: 280,
      props: {
        // Headings/lists are the rich card tier. Stickies intentionally strip
        // both, so undo-spacing fixtures must not rely on the legacy default.
        variant: 'card',
        content: 'What the configuration contains',
        htmlContent,
        fontSize: fs,
        color: 'yellow',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([shapeId])
    store.setEditingId(isEditing ? shapeId : null)
  }, { shapeId: id, htmlContent: html, isEditing: editing, fontSize })
  if (editing) {
    await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror`, { timeout: 5000 })
  }
}

async function shapeHtml(id) {
  return page.evaluate((shapeId) => {
    const shape = window.__canvasStore().shapes[shapeId]
    return shape?.props?.htmlContent ?? null
  }, id)
}

async function editorHtml(id) {
  return page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`).evaluate((el) => el.innerHTML)
}

async function selectHeading(shapeId) {
  await page.evaluate((id) => {
    const el = document.querySelector(`.nce-shape[data-id="${id}"] .ProseMirror h2`)
    if (!el) throw new Error('missing h2')
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  }, shapeId)
}

async function clickBulletToolbar() {
  const bulletBtn = page
    .locator('#nce-writing-toolbar-root button[aria-label="Bullet List"], #nce-writing-toolbar-root button[title="Bullet List"]')
    .first()
  await expect(bulletBtn).toBeVisible({ timeout: 5000 })
  await bulletBtn.click()
}

test('in-editor undo after bullet toggle restores heading tag and bold', async () => {
  await resetCanvas()
  await seedNote({ html: HEADING_HTML, editing: true })

  const pm = page.locator(`.nce-shape[data-id="${NOTE_ID}"] .ProseMirror`)
  await pm.click()
  await selectHeading(NOTE_ID)
  await clickBulletToolbar()
  await expect.poll(async () => editorHtml(NOTE_ID)).toMatch(/<ul>/i)

  await pm.click()
  await page.keyboard.press('ControlOrMeta+Z')

  const afterUndo = await editorHtml(NOTE_ID)
  expect(afterUndo, `editor HTML after undo:\n${afterUndo}`).toMatch(/<h2>/i)
  expect(afterUndo).toMatch(/<strong>/i)
})

test('blur after bullet toggle then canvas undo restores heading htmlContent', async () => {
  await resetCanvas()
  await seedNote({ html: HEADING_HTML, editing: true })

  const pm = page.locator(`.nce-shape[data-id="${NOTE_ID}"] .ProseMirror`)
  await pm.click()
  await selectHeading(NOTE_ID)
  await clickBulletToolbar()
  await expect.poll(async () => editorHtml(NOTE_ID)).toMatch(/<ul>/i)

  // Click out — TipTap unmounts; edit session should land in canvas history.
  await page.mouse.click(40, 40)
  await page.waitForTimeout(300)
  await expect.poll(async () => shapeHtml(NOTE_ID)).toMatch(/<ul>/i)

  // Focus is outside the editor — Cmd+Z is canvas undo.
  await page.mouse.click(40, 40)
  await page.keyboard.press('ControlOrMeta+Z')
  await page.waitForTimeout(200)

  const restored = await shapeHtml(NOTE_ID)
  expect(restored, `canvas undo htmlContent:\n${restored}`).toMatch(/<h2>/i)
  expect(restored).toMatch(/<strong>/i)
  expect(restored).not.toMatch(/<ul>/i)
})

test('empty paragraph before list is stripped on Em ingest and stays gone after re-edit', async () => {
  await resetCanvas()
  // Cleanup moved to Em/agent ingest (aggressive normalizeRichHtml).
  // Seed the post-ingest HTML so view/edit render faithfully without
  // re-collapsing intentional user blank lines.
  expect(EMPTY_P_BEFORE_OL.test(GAP_HTML)).toBe(true)
  const cleaned =
    '<p>The configuration contains:</p><ol><li><p>A client profile</p></li><li><p>A relationship configuration</p></li></ol>'
  expect(EMPTY_P_BEFORE_OL.test(cleaned)).toBe(false)

  await seedNote({ html: cleaned, editing: false, fontSize: 18 })

  const viewHtml = await page.locator(`.nce-shape[data-id="${NOTE_ID}"] .nce-note__body--rich`).evaluate((el) => el.innerHTML)
  expect(EMPTY_P_BEFORE_OL.test(viewHtml), `view HTML:\n${viewHtml}`).toBe(false)

  await page.evaluate((shapeId) => {
    window.__canvasStore().setEditingId(shapeId)
  }, NOTE_ID)
  await page.waitForSelector(`.nce-shape[data-id="${NOTE_ID}"] .ProseMirror`, { timeout: 5000 })
  await page.waitForTimeout(200)

  await expect.poll(async () => shapeHtml(NOTE_ID)).not.toMatch(EMPTY_P_BEFORE_OL)

  await page.mouse.click(40, 40)
  await page.waitForTimeout(300)

  const persisted = await shapeHtml(NOTE_ID)
  expect(EMPTY_P_BEFORE_OL.test(persisted || ''), `after blur:\n${persisted}`).toBe(false)

  await page.evaluate((shapeId) => {
    window.__canvasStore().setEditingId(shapeId)
  }, NOTE_ID)
  await page.waitForSelector(`.nce-shape[data-id="${NOTE_ID}"] .ProseMirror`, { timeout: 5000 })
  await page.waitForTimeout(200)

  const live = await editorHtml(NOTE_ID)
  expect(EMPTY_P_BEFORE_OL.test(live), `after re-edit:\n${live}`).toBe(false)
})

test('text shape: undo bullet on heading restores h2', async () => {
  await resetCanvas()
  await page.evaluate(({ shapeId, htmlContent }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: shapeId,
      type: 'text',
      x: 200,
      y: 140,
      w: 420,
      h: 220,
      props: {
        content: 'What the configuration contains:',
        htmlContent,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, { shapeId: TEXT_ID, htmlContent: HEADING_HTML })
  await page.waitForSelector(`.nce-shape[data-id="${TEXT_ID}"] .ProseMirror`, { timeout: 5000 })

  const pm = page.locator(`.nce-shape[data-id="${TEXT_ID}"] .ProseMirror`)
  await pm.click()
  await selectHeading(TEXT_ID)
  await clickBulletToolbar()
  await expect.poll(async () => editorHtml(TEXT_ID)).toMatch(/<ul>/i)

  await pm.click()
  await page.keyboard.press('ControlOrMeta+Z')

  const afterUndo = await editorHtml(TEXT_ID)
  expect(afterUndo, afterUndo).toMatch(/<h2>/i)
  expect(afterUndo).toMatch(/<strong>/i)
})
