/**
 * E2E coverage for UX-12..UX-16 and UX-48:
 * - macOS Option e.code style shortcuts, monotone arrow stroke stepping + undo, document support, locked skip
 * - Shift+- zoom out, Shift+S / Alt+F tool guards, Cmd/Alt+Arrow nudge guards, rapid nudge undo coalescing
 * - N 4-tool cycle (incl. text), Eraser tooltip badge 'E', ShortcutHelp missing rows
 * - Delete / Backspace blocked for locked shapes
 * - EditableNumber ArrowUp+Enter, empty blur, decimal preservation, Escape cancel without committing 99
 * - Narrow toolbar ghost openMenu cleared and ink/marks sub-tools exposed in More overflow
 * - Inline document title / header board title Escape keeps canvas shape selected
 */
import { test, expect } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function openBench(page) {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=ux-keys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
  await ready(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
  })
}

async function openOwnBoard(page, title) {
  const made = await (await page.request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(`/project/${made.id}`)
  await ready(page)
  return made.id
}

async function dispatchWindowKey(page, init) {
  await page.evaluate((ev) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...ev }))
  }, init)
}

test('UX-12: macOS Option e.code shortcuts, monotone arrow stroke stepping, document support, locked skip, and undo', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux12-arrow',
      type: 'arrow',
      x: 100,
      y: 120,
      w: 180,
      h: 40,
      props: { startX: 100, startY: 120, endX: 280, endY: 160, strokeWidth: 2, color: '#2A2928' },
    })
    store.setSelection(['ux12-arrow'])
  })

  await dispatchWindowKey(page, { code: 'BracketLeft', key: '“', altKey: true })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux12-arrow'].props.strokeWidth)).toBe(1.5)

  await dispatchWindowKey(page, { code: 'BracketLeft', key: '“', altKey: true })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux12-arrow'].props.strokeWidth)).toBe(1)

  // Clamps at minimum 1 (never 0 or wrapping to 8).
  await dispatchWindowKey(page, { code: 'BracketLeft', key: '“', altKey: true })
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux12-arrow'].props.strokeWidth)).toBe(1)

  // Undo restores previous stroke width step.
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux12-arrow'].props.strokeWidth)).toBe(1.5)
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux12-arrow'].props.strokeWidth)).toBe(2)

  // Option+F / Option+/ / Option+. work on document shapes and skip locked shapes.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux12-doc',
      type: 'document',
      x: 140,
      y: 220,
      w: 280,
      h: 220,
      props: { title: 'Doc', content: '<p>Copy</p>', fontSize: 18, fontFamily: 'sans', textAlign: 'left' },
    })
    store.addShape({
      id: 'ux12-doc-locked',
      type: 'document',
      x: 460,
      y: 220,
      w: 280,
      h: 220,
      locked: true,
      props: { title: 'Locked', content: '<p>Copy</p>', fontSize: 18, fontFamily: 'sans', textAlign: 'left' },
    })
    store.setSelection(['ux12-doc', 'ux12-doc-locked'])
  })

  await dispatchWindowKey(page, { code: 'KeyF', key: 'ƒ', altKey: true })
  await dispatchWindowKey(page, { code: 'Slash', key: '÷', altKey: true })
  await dispatchWindowKey(page, { code: 'BracketRight', key: '‘', altKey: true })
  await dispatchWindowKey(page, { code: 'Period', key: '≥', altKey: true })

  const docProps = await page.evaluate(() => ({
    open: window.__canvasStore().shapes['ux12-doc'].props,
    locked: window.__canvasStore().shapes['ux12-doc-locked'].props,
  }))
  expect(docProps.open.fontFamily).toBe('mono')
  expect(docProps.open.textAlign).toBe('center')
  expect(docProps.open.fontSize).toBe(20)
  expect(docProps.locked.fontFamily).toBe('sans')
  expect(docProps.locked.textAlign).toBe('left')
  expect(docProps.locked.fontSize).toBe(18)
})

test('UX-13: Shift+- zooms out, Shift+S / Alt+F and Cmd/Alt+Arrow are guarded, and rapid nudges coalesce undo', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'ux13-note', type: 'note', x: 200, y: 200, w: 200, h: 140, props: { content: 'Move' } })
    store.setSelection(['ux13-note'])
  })

  const zBefore = await page.evaluate(() => window.__canvasStore().camera.z)
  await dispatchWindowKey(page, { code: 'Minus', key: '_', shiftKey: true })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().camera.z)).toBeLessThan(zBefore)

  await dispatchWindowKey(page, { code: 'KeyS', key: 'S', shiftKey: true })
  await dispatchWindowKey(page, { code: 'KeyF', key: 'f', altKey: true })
  expect(await page.evaluate(() => ({
    tool: window.__canvasStore().currentTool,
    selected: [...window.__canvasStore().selectedIds],
  }))).toEqual({ tool: 'select', selected: ['ux13-note'] })

  await dispatchWindowKey(page, { code: 'ArrowRight', key: 'ArrowRight', metaKey: true })
  await dispatchWindowKey(page, { code: 'ArrowRight', key: 'ArrowRight', altKey: true })
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux13-note'].x)).toBe(200)

  await page.locator('.nce-root').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux13-note'].x)).toBe(203)

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux13-note'].x)).toBe(200)
})

test('UX-14 & UX-15: N cycles 4 mark tools, Eraser badge shows E, ShortcutHelp lists new rows, and locked Delete is blocked', async ({ page }) => {
  await openOwnBoard(page, `Shortcuts ${Date.now().toString(36)}`)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'ux15-locked', type: 'note', x: 180, y: 180, w: 180, h: 120, locked: true, props: { content: 'Locked' } })
    store.addShape({ id: 'ux15-open', type: 'note', x: 420, y: 180, w: 180, h: 120, locked: false, props: { content: 'Open' } })
    store.setSelection(['ux15-locked'])
  })

  // Locked Delete/Backspace blocked.
  await page.locator('.nce-root').focus()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Backspace')
  expect(await page.evaluate(() => Boolean(window.__canvasStore().shapes['ux15-locked']))).toBe(true)

  // Mixed Delete removes only unlocked shape.
  await page.evaluate(() => window.__canvasStore().setSelection(['ux15-locked', 'ux15-open']))
  await page.keyboard.press('Delete')
  await expect.poll(() => page.evaluate(() => ({
    locked: Boolean(window.__canvasStore().shapes['ux15-locked']),
    open: Boolean(window.__canvasStore().shapes['ux15-open']),
  }))).toEqual({ locked: true, open: false })

  // N cycles note -> sticky -> document -> text -> note.
  const cycle = []
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('n')
    cycle.push(await page.evaluate(() => window.__canvasStore().currentTool))
  }
  expect(cycle).toEqual(['note', 'sticky', 'document', 'text', 'note'])

  // Eraser badge displays 'E'.
  await page.keyboard.press('e')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('eraser')
  await page.getByTestId('native-toolbar-ink').hover()
  const tip = page.locator('.hx-tooltip-content')
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('E')

  // ShortcutHelp shows all newly added rows.
  await page.mouse.click(700, 500)
  await page.keyboard.press('?')
  const help = page.getByTestId('shortcut-help')
  await expect(help).toBeVisible()
  for (const label of [
    'Group / ungroup',
    'Copy as image',
    'Copy as text',
    'Reset view to 100% origin',
    'Previous frame',
    'Flip Notes side',
    'Notes focus mode',
  ]) {
    await expect(help).toContainText(label)
  }
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
})

test('UX-16: EditableNumber ArrowUp+Enter, empty blur, decimals, Escape cancel, and narrow overflow sub-tools', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'ux16-frame', type: 'frame', x: 600, y: 80, w: 260, h: 200, props: { label: 'F1', background: '#FFFFFF' } })
    store.addShape({ id: 'ux16-note', type: 'note', x: 160, y: 120, w: 220, h: 150, props: { content: 'Num', fontSize: 27 } })
    store.setSelection(['ux16-note'])
  })

  await page.getByTestId('native-toolbar-style').click()
  const fontBtn = page.getByRole('button', { name: 'Font size' })
  await expect(fontBtn).toBeVisible()
  await fontBtn.click()
  const fontInput = page.locator('.nce-spa__editable--editing')
  await fontInput.press('ArrowUp')
  await fontInput.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux16-note'].props.fontSize)).toBe(28)

  // Typing 99 and pressing Escape cancels without committing 99 and keeps shape selected.
  await page.getByRole('button', { name: 'Font size' }).click()
  const cancelInput = page.locator('.nce-spa__editable--editing')
  await cancelInput.fill('99')
  await cancelInput.press('Escape')
  await expect(cancelInput).toHaveCount(0)
  expect(await page.evaluate(() => ({
    fontSize: window.__canvasStore().shapes['ux16-note'].props.fontSize,
    selected: [...window.__canvasStore().selectedIds],
  }))).toEqual({ fontSize: 28, selected: ['ux16-note'] })

  // Second Escape closes Style popover and returns focus to its trigger; returning to canvas via V allows Tab frame cycling.
  await page.keyboard.press('Escape')
  await expect(page.locator('.nce-spa')).toHaveCount(0)
  await expect(page.getByTestId('native-toolbar-style')).toBeFocused()
  await page.keyboard.press('v')
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ux16-frame'])

  // Stroke width preserves decimal 2.5 and ignores empty blur.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux16-arrow',
      type: 'arrow',
      x: 100,
      y: 360,
      w: 160,
      h: 40,
      props: { startX: 100, startY: 360, endX: 260, endY: 400, strokeWidth: 2 },
    })
    store.setSelection(['ux16-arrow'])
  })
  await page.getByTestId('native-toolbar-style').click()
  await page.getByRole('button', { name: 'Stroke width' }).click()
  let strokeInput = page.locator('.nce-spa__editable--editing')
  await strokeInput.fill('')
  await strokeInput.blur()
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux16-arrow'].props.strokeWidth)).toBe(2)

  await page.getByRole('button', { name: 'Stroke width' }).click()
  strokeInput = page.locator('.nce-spa__editable--editing')
  await strokeInput.fill('2.5')
  await strokeInput.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['ux16-arrow'].props.strokeWidth)).toBe(2.5)
  await page.keyboard.press('Escape')

  // Opening Ink menu then collapsing toolbar clears ghost openMenu and exposes all ink/marks sub-tools.
  await page.getByTestId('native-toolbar-ink-chevron').click()
  await expect(page.getByTestId('native-toolbar-ink-menu')).toBeVisible()
  await page.evaluate(() => { document.querySelector('.nce-view').style.flex = '0 0 240px' })
  await expect(page.getByTestId('native-toolbar-ink')).toHaveCount(0)
  await expect(page.getByTestId('native-toolbar-ink-menu')).toHaveCount(0)

  // Ghost openMenu must not swallow Escape: Escape clears selection.
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([])

  await page.getByTestId('native-toolbar-shapes-menu').click()
  for (const id of ['draw', 'highlight', 'eraser', 'note', 'sticky', 'document', 'text']) {
    await expect(page.getByTestId(`native-toolbar-overflow-${id}`)).toBeVisible()
  }
})

test('UX-48: Escape inside inline DocumentTitleRow and HeaderBoardTitle keeps canvas selection', async ({ page }) => {
  await openOwnBoard(page, `Inline Esc ${Date.now().toString(36)}`)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux48-doc',
      type: 'document',
      x: 240,
      y: 180,
      w: 300,
      h: 220,
      props: { title: 'Original Title', content: '<p>Body text</p>' },
    })
    store.setSelection(['ux48-doc'])
  })

  const titleLabel = page.locator('.nce-shape[data-id="ux48-doc"] .nce-document__title-label')
  await expect(titleLabel).toBeVisible()
  await titleLabel.click()
  const docInput = page.locator('.nce-document__title-input')
  await expect(docInput).toBeVisible()
  await docInput.fill('Changed')
  await docInput.press('Escape')
  await expect(docInput).toHaveCount(0)
  expect(await page.evaluate(() => ({
    title: window.__canvasStore().shapes['ux48-doc'].props.title,
    selected: [...window.__canvasStore().selectedIds],
  }))).toEqual({ title: 'Original Title', selected: ['ux48-doc'] })

  // HeaderBoardTitle Escape also keeps shape selected.
  await page.getByTestId('canvas-place').dblclick()
  const headerInput = page.getByTestId('canvas-place-input')
  await expect(headerInput).toBeFocused()
  await headerInput.fill('Nope')
  await headerInput.press('Escape')
  await expect(headerInput).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ux48-doc'])
})

test('proof captures at 2x scale: ShortcutHelp dialog and Eraser E tooltip', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  try {
    await openOwnBoard(page, `Proof Keys ${Date.now().toString(36)}`)
    await page.locator('.nce-root').focus()
    await page.keyboard.press('e')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('eraser')
    await page.getByTestId('native-toolbar-ink').hover()
    const tip = page.locator('.hx-tooltip-content')
    await expect(tip).toBeVisible()
    await expect(tip).toContainText('E')
    const barBox = await page.locator('.nce-toolbar').boundingBox()
    const tipBox = await tip.boundingBox()
    const left = Math.max(0, Math.min(barBox.x, tipBox.x) - 16)
    const top = Math.max(0, Math.min(barBox.y, tipBox.y) - 16)
    const right = Math.min(1280, Math.max(barBox.x + barBox.width, tipBox.x + tipBox.width) + 16)
    const bottom = Math.min(800, Math.max(barBox.y + barBox.height, tipBox.y + tipBox.height) + 16)
    await page.screenshot({
      path: proofPath('ux-eraser-tooltip-after.png'),
      clip: { x: left, y: top, width: right - left, height: bottom - top },
    })

    await page.mouse.click(700, 400)
    await page.keyboard.press('?')
    const help = page.getByTestId('shortcut-help')
    await expect(help).toBeVisible()
    await help.screenshot({ path: proofPath('ux-shortcuts-help-after.png') })
  } finally {
    await ctx.close()
  }
})
