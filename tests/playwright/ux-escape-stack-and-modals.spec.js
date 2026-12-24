import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2 })

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function createAndOpenBoard(page, title) {
  const made = await (await page.request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(`/project/${made.id}`)
  await ready(page)
  return made.id
}

test('UX-34: BoardSwitcher uses a top-layer dialog above chrome and blocks Escape and empty Undo leaks', async ({ page }) => {
  await createAndOpenBoard(page, `Switcher stack ${Date.now().toString(36)}`)
  await openNav(page)

  // Place a sticky via tool shortcut so history has an undoable step.
  const canvasBox = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(canvasBox.x + 260, canvasBox.y + 240)
  await page.keyboard.press('s')
  await page.mouse.click(canvasBox.x + 260, canvasBox.y + 240)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(1)

  const stickyId = await page.evaluate(() => Object.keys(window.__canvasStore().shapes)[0])
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBe(stickyId)
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  // addAndEdit calls setCurrentTool('select'), which clears selection on origin/main; select the sticky explicitly.
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), stickyId)
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([stickyId])
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()

  await page.keyboard.press('ControlOrMeta+k')
  const dialog = page.locator('dialog[open][data-testid="board-switcher-scrim"]')
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('board-switcher-input')).toBeFocused()

  // Switcher scrim must sit above the bottom canvas toolbar.
  const toolbarHitIsInsideSwitcher = await page.evaluate(() => {
    const toolbar = document.querySelector('.nce-toolbar')
    const box = toolbar.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return Boolean(hit?.closest('[data-testid="board-switcher-scrim"]'))
  })
  expect(toolbarHitIsInsideSwitcher).toBe(true)

  await page.screenshot({ path: proofPath('ux-board-switcher-and-context-escape-after.png') })

  // Empty-input Cmd+Z must not undo the sticky on the board underneath.
  await page.keyboard.press('ControlOrMeta+z')
  expect(await page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), stickyId)).toBe(true)

  // Single Escape closes only the switcher; sticky selection and sidebar stay intact.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([stickyId])
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
})

test('UX-35: Escape closes ShortcutHelp, BugReportDialog, and Notes Focus without collapsing the sidebar', async ({ page }) => {
  await createAndOpenBoard(page, `Escape stack ${Date.now().toString(36)}`)
  await openNav(page)

  // ShortcutHelp (?)
  const canvasBox = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(canvasBox.x + 240, canvasBox.y + 240)
  await page.keyboard.press('?')
  await expect(page.getByTestId('shortcut-help')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('shortcut-help')).toHaveCount(0)
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()

  // BugReportDialog with focus on a non-textarea button
  await page.getByTestId('bug-report-toggle').click()
  await expect(page.getByTestId('bug-report')).toBeVisible()
  await page.getByTestId('bug-report-major').click()
  await expect(page.getByTestId('bug-report-major')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('bug-report')).toHaveCount(0)
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()

  // Notes Focus mode with focus on the focus toggle button
  await page.getByTestId('notes-toggle').click()
  const focusBtn = page.getByTestId('notes-focus')
  await expect(focusBtn).toBeVisible()
  await focusBtn.click()
  await expect(focusBtn).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(focusBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
})

test('UX-36: Context menu and Export popover close on Escape without deselecting, and Export stays inside viewport', async ({ page }) => {
  await createAndOpenBoard(page, `Context escape ${Date.now().toString(36)}`)
  await openNav(page)

  const canvasBox = await page.locator('.nce-root').boundingBox()
  const notePageX = canvasBox.width - 140
  const notePageY = 180
  await page.evaluate(({ x, y }) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ctx-note',
      type: 'note',
      x,
      y,
      w: 120,
      h: 120,
      props: { content: 'Right edge', variant: 'sticky', color: 'yellow' },
    })
    store.setSelection(['ctx-note'])
  }, { x: notePageX, y: notePageY })

  const noteBox = await page.locator('.nce-shape[data-id="ctx-note"]').boundingBox()
  const clickX = noteBox.x + noteBox.width - 12
  const clickY = noteBox.y + noteBox.height / 2

  // Escape closes NativeContextMenu while preserving selection and sidebar.
  await page.mouse.click(clickX, clickY, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.nce-context-menu')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ctx-note'])
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()

  // Export popover stays clamped inside the right/bottom viewport edges and closes on Escape.
  await page.mouse.click(clickX, clickY, { button: 'right' })
  await page.getByText('Export…', { exact: false }).first().click()
  const popover = page.locator('.nce-export-popover')
  await expect(popover).toBeVisible()
  const popBox = await popover.boundingBox()
  expect(popBox.x).toBeGreaterThanOrEqual(8)
  expect(popBox.y).toBeGreaterThanOrEqual(8)
  expect(popBox.x + popBox.width).toBeLessThanOrEqual(1273)
  expect(popBox.y + popBox.height).toBeLessThanOrEqual(793)

  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ctx-note'])
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
})

test('UX-44: Empty-canvas right-click Add text here lands under cursor with sidebar open', async ({ page }) => {
  await createAndOpenBoard(page, `Right click coords ${Date.now().toString(36)}`)
  await openNav(page)

  const canvasBox = await page.locator('.nce-root').boundingBox()
  expect(canvasBox.x).toBeGreaterThanOrEqual(200)

  const targetX = canvasBox.x + 280
  const targetY = canvasBox.y + 260
  await page.mouse.click(targetX, targetY, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await page.getByRole('button', { name: 'Add text here' }).click()

  await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'text').length)).toBe(1)
  const textId = await page.evaluate(() => Object.values(window.__canvasStore().shapes).find((s) => s.type === 'text').id)
  const textBox = await page.locator(`.nce-shape[data-id="${textId}"]`).boundingBox()
  expect(Math.abs(textBox.x - targetX)).toBeLessThanOrEqual(20)
  expect(Math.abs(textBox.y - targetY)).toBeLessThanOrEqual(20)
})

test('UX-37: HeaderBoardTitle rename is clickable in Desktop mode (.is-a6-desktop)', async ({ page }) => {
  const boardTitle = `Desktop title ${Date.now().toString(36)}`
  await createAndOpenBoard(page, boardTitle)
  await page.evaluate(() => document.documentElement.classList.add('is-a6-desktop'))

  const title = page.locator('[data-testid="canvas-place"].app-chrome__title--renamable')
  await expect(title).toHaveText(boardTitle)
  await expect(title).toHaveCSS('pointer-events', 'auto')

  await title.dblclick()
  const input = page.getByTestId('canvas-place-input')
  await expect(input).toBeVisible()
  await expect(input).toHaveCSS('pointer-events', 'auto')
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)

  await page.evaluate(() => document.documentElement.classList.remove('is-a6-desktop'))
})

test('UX-38: Sidebar New board empty blur closes input and does not poison later Escape cancels', async ({ page }) => {
  const otherId = await createAndOpenBoard(page, `Stay here ${Date.now().toString(36)}`)
  await openNav(page)

  await page.getByTestId('sidebar-new-board').click()
  const titleInput = page.getByTestId('sidebar-board-title-input')
  await expect(titleInput).toBeVisible()
  await expect(titleInput).toBeFocused()

  // Blur the empty new-board input by clicking empty canvas.
  const canvasBox = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(canvasBox.x + 320, canvasBox.y + 300)
  await expect(titleInput).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/project/${otherId}$`))

  // Now double-click the existing board row and press Escape — must stay on otherId.
  await page.getByTestId(`sidebar-board-${otherId}`).dblclick()
  await expect(titleInput).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(titleInput).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/project/${otherId}$`))
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
})
