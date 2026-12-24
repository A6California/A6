/**
 * Note clear sticks after deselect; blank lines persist; vertical align.
 *
 * Route: /canvas-bench (shared page).
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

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
  await page.evaluate(() => {
    window.__resetCanvas?.()
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
  })
  await page.waitForTimeout(200)
}

async function addCardNote({ id = 'note-clear', content = 'Keep me', htmlContent = null, x = 320, y = 240, w = 220, h = 180 } = {}) {
  await page.evaluate((opts) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    const props = {
      content: opts.content,
      color: '#F5CA49',
      variant: 'card',
      fontFamily: 'sans',
      textAlign: 'left',
      fontSize: 14,
    }
    if (opts.htmlContent) props.htmlContent = opts.htmlContent
    store.addShape({
      id: opts.id,
      type: 'note',
      x: opts.x,
      y: opts.y,
      w: opts.w,
      h: opts.h,
      props,
    })
    store.setSelection([opts.id])
  }, { id, content, htmlContent, x, y, w, h })
  await page.waitForTimeout(100)
}

async function enterEdit(shapeId) {
  await page.evaluate((id) => {
    const store = window.__canvasStore()
    store.setSelection([id])
    store.setEditingId(id)
  }, shapeId)
  await page.locator('.nce-shape--editing .ProseMirror').waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.nce-shape--editing .ProseMirror').click()
  await page.waitForTimeout(100)
}

async function deselect() {
  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.waitForTimeout(500)
}

async function noteSnapshot(shapeId) {
  return page.evaluate((id) => {
    const store = window.__canvasStore()
    const s = store.shapes[id]
    const el = document.querySelector(`.nce-shape[data-id="${id}"]`)
    const body = el?.querySelector('.nce-note__body, .ProseMirror, .nce-note__tiptap-wrap')
    const noteRoot = el?.querySelector('.nce-note')
    const style = noteRoot ? getComputedStyle(noteRoot) : null
    const bodyBox = body?.getBoundingClientRect()
    const rootBox = noteRoot?.getBoundingClientRect()
    return {
      content: s?.props?.content ?? null,
      htmlContent: s?.props?.htmlContent ?? null,
      verticalAlign: s?.props?.verticalAlign ?? null,
      editingId: store.editingId,
      selectedIds: [...store.selectedIds],
      visible: body?.innerText ?? '',
      emptyPCount: (s?.props?.htmlContent || '').match(/<p><\/p>/g)?.length ?? 0,
      justifyContent: style?.justifyContent ?? null,
      bodyOffsetTop: bodyBox && rootBox ? bodyBox.top - rootBox.top : null,
      noteH: rootBox?.height ?? 0,
      bodyH: bodyBox?.height ?? 0,
      className: noteRoot?.className ?? '',
    }
  }, shapeId)
}

test('clearing note text stays cleared after deselect', async () => {
  await resetCanvas()
  await addCardNote({ id: 'note-clear', content: 'Delete me', htmlContent: '<p>Delete me</p>' })
  await enterEdit('note-clear')

  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(200)

  const whileEditing = await noteSnapshot('note-clear')
  expect(whileEditing.content.trim()).toBe('')

  await deselect()

  const after = await noteSnapshot('note-clear')
  expect(after.editingId).toBeFalsy()
  expect(String(after.content || '').trim()).toBe('')
  expect(after.visible.trim()).toBe('')
})

test('clearing a duplicated note stays cleared after deselect', async () => {
  await resetCanvas()
  await addCardNote({ id: 'note-src', content: 'Original', htmlContent: '<p>Original</p>' })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.setSelection(['note-src'])
  })
  // Focus canvas chrome (not the shape editor) so Ctrl+D hits the canvas shortcut.
  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.evaluate(() => {
    window.__canvasStore().setSelection(['note-src'])
  })
  await page.keyboard.press('Control+D')
  await page.waitForTimeout(300)

  const dupId = await page.evaluate(() => {
    const store = window.__canvasStore()
    const notes = Object.values(store.shapes).filter((s) => s.type === 'note' && s.id !== 'note-src')
    return notes[0]?.id ?? null
  })
  expect(dupId).toBeTruthy()

  await enterEdit(dupId)
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(200)
  await deselect()

  const after = await noteSnapshot(dupId)
  expect(String(after.content || '').trim()).toBe('')
  const src = await noteSnapshot('note-src')
  expect(src.content).toContain('Original')
})

test('blank lines before text persist across deselect and re-edit', async () => {
  await resetCanvas()
  await addCardNote({ id: 'note-blanks', content: '', htmlContent: '<p></p>' })
  await enterEdit('note-blanks')

  // Leading blank lines, then text (several returns before content).
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Breathing room')
  await page.waitForTimeout(200)

  const whileEditing = await noteSnapshot('note-blanks')
  expect(whileEditing.emptyPCount).toBeGreaterThanOrEqual(2)

  await deselect()

  const after = await noteSnapshot('note-blanks')
  expect(after.htmlContent || '').toMatch(/<p><\/p>/)
  expect(after.emptyPCount).toBeGreaterThanOrEqual(2)
  expect(after.visible).toContain('Breathing room')

  // Re-enter edit — blanks still present in the editor DOM.
  await enterEdit('note-blanks')
  const reedit = await page.evaluate(() => {
    const pm = document.querySelector('.nce-shape--editing .ProseMirror')
    const emptyPs = [...(pm?.querySelectorAll('p') || [])].filter((p) => !p.textContent.trim())
    return { emptyPs: emptyPs.length, text: pm?.innerText || '' }
  })
  expect(reedit.emptyPs).toBeGreaterThanOrEqual(2)
  expect(reedit.text).toContain('Breathing room')
  await deselect()
})

test('verticalAlign middle centers note body and persists', async () => {
  await resetCanvas()
  await addCardNote({
    id: 'note-valign',
    content: 'Center me',
    htmlContent: '<p>Center me</p>',
    h: 220,
  })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection(['note-valign'])
    store.setEditingId(null)
  })
  await page.waitForTimeout(150)

  const valignPicker = page.locator('[data-testid="native-toolbar-valign"]')
  await valignPicker.waitFor({ state: 'visible', timeout: 5000 })
  await valignPicker.locator('button').first().click()
  await valignPicker.locator('[data-value="middle"]').click()
  await page.waitForTimeout(200)

  const mid = await noteSnapshot('note-valign')
  expect(mid.verticalAlign).toBe('middle')
  expect(mid.className).toContain('nce-note--valign-middle')
  expect(mid.justifyContent).toBe('center')
  // Body should sit below the top padding region (not flush to y≈0).
  expect(mid.bodyOffsetTop).toBeGreaterThan(20)
  expect(mid.bodyOffsetTop + mid.bodyH).toBeLessThan(mid.noteH - 10)
})

test('next card note inherits verticalAlign from tool style', async () => {
  await resetCanvas()
  await addCardNote({
    id: 'note-valign-src',
    content: 'Center me',
    htmlContent: '<p>Center me</p>',
    h: 220,
  })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection(['note-valign-src'])
    store.setEditingId(null)
  })
  await page.waitForTimeout(150)

  const valignPicker = page.locator('[data-testid="native-toolbar-valign"]')
  await valignPicker.waitFor({ state: 'visible', timeout: 5000 })
  await valignPicker.locator('button').first().click()
  await valignPicker.locator('[data-value="middle"]').click()
  await page.waitForTimeout(200)

  const toolAlign = await page.evaluate(() => window.__canvasStore().getToolStyle('note')?.verticalAlign)
  expect(toolAlign).toBe('middle')

  await page.evaluate(() => window.__canvasStore().setCurrentTool('note'))
  const box = await page.locator('.nce-root').boundingBox()
  // Place to the right of the source note (x:320,w:220) so the click is empty canvas.
  await page.mouse.click(box.x + 820, box.y + 420)
  await page.waitForTimeout(300)

  const placed = await page.evaluate(() => {
    const store = window.__canvasStore()
    return Object.values(store.shapes)
      .filter((s) => s.type === 'note' && s.id !== 'note-valign-src')
      .map((s) => ({ id: s.id, verticalAlign: s.props?.verticalAlign, variant: s.props?.variant }))
  })
  expect(placed.length).toBeGreaterThanOrEqual(1)
  expect(placed[0].variant).toBe('card')
  expect(placed[0].verticalAlign).toBe('middle')
})
