import { test, expect } from '@playwright/test'

async function glyphOffset(page, id) {
  return page.evaluate((shapeId) => {
    const note = document.querySelector(`.nce-shape[data-id="${shapeId}"] .nce-note`)
    const textNode = note?.querySelector('.ProseMirror p')?.firstChild
      || note?.querySelector('.nce-note__body')?.firstChild
    if (!note || !textNode) return null
    const range = document.createRange()
    range.selectNodeContents(textNode)
    const box = note.getBoundingClientRect()
    const glyph = range.getBoundingClientRect()
    const editor = note.querySelector('.ProseMirror')?.getBoundingClientRect()
    return {
      offsetX: (glyph.left + glyph.width / 2) - (box.left + box.width / 2),
      editorWidth: editor?.width ?? null,
      noteWidth: box.width,
    }
  }, id)
}

test('sticky text is centered and stays put across view, first edit, typing, and blur', async ({ page }) => {
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root')
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForSelector('.nce-shape[data-id="bench-sticky-1"]')
  await page.waitForTimeout(400)
  const id = 'sticky-no-jump'
  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: shapeId, type: 'note', x: 360, y: 230, w: 240, h: 240,
      props: { variant: 'sticky', content: 'A6 ideas', color: 'yellow', fontSize: 36, fontFamily: 'serif', textAlign: 'center' },
    })
  }, id)
  const view = await glyphOffset(page, id)
  expect(view).toBeTruthy()
  // Centered text sits on the note's true center, not a padding-skewed one.
  expect(Math.abs(view.offsetX)).toBeLessThan(1)

  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, id)
  const editor = page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`)
  await expect(editor).toBeVisible()
  await editor.press('End')
  await page.keyboard.type('!')
  await expect(editor).toContainText('A6 ideas')
  await expect(editor).toContainText('!')
  const editing = await glyphOffset(page, id)
  expect(editing.editorWidth).toBeLessThanOrEqual(editing.noteWidth + 1)
  expect(Math.abs(editing.offsetX - view.offsetX)).toBeLessThan(2)

  await page.evaluate(() => window.__canvasStore().setEditingId(null))
  await expect(editor).toHaveCount(0)
  const after = await glyphOffset(page, id)
  expect(Math.abs(after.offsetX - editing.offsetX)).toBeLessThan(2)
})

test('selected text on a yellow sticky is visible, not the chrome yellow', async ({ page }) => {
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root')
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  // The bench seeds its fixtures after load; wait so reset() below is not undone.
  await page.waitForSelector('.nce-shape[data-id="bench-sticky-1"]')
  const id = 'sticky-selection'
  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: shapeId, type: 'note', x: 360, y: 230, w: 240, h: 240,
      props: { variant: 'sticky', content: 'Alpha beta gamma', color: '#F5CA49', fontSize: 36, fontFamily: 'serif', textAlign: 'center' },
    })
  }, id)
  const sticky = page.locator(`.nce-shape[data-id="${id}"]`)
  await expect(sticky).toBeVisible()
  const box = await sticky.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  const editor = page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`)
  await expect(editor).toBeFocused()
  const colors = await page.evaluate((shapeId) => {
    const p = document.querySelector(`.nce-shape[data-id="${shapeId}"] .ProseMirror p`)
    return {
      selected: String(window.getSelection()),
      note: getComputedStyle(p, '::selection').backgroundColor,
      chrome: getComputedStyle(document.body, '::selection').backgroundColor,
      selectedInk: getComputedStyle(p, '::selection').color,
      ink: getComputedStyle(p).color,
    }
  }, id)
  expect(colors.selected.length).toBeGreaterThan(0)
  // The chrome's selection is the sticky's own yellow; inside a note it must differ.
  expect(colors.note).not.toBe(colors.chrome)
  // macOS model: a tint over the note, the words keep their own ink (no inverted text).
  expect(colors.selectedInk).toBe(colors.ink)
})
