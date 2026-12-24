import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { openNav } from './helpers/nav.js'

test.describe('product chrome', () => {
  test('titlebar controls dock Beta panels without covering the canvas', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root')
    await expect(page.getByTestId('persistent-sidebar')).toHaveCount(0)
    const frame = await page.locator('.app-layout').boundingBox()
    const chrome = await page.getByTestId('app-chrome').boundingBox()
    const before = await page.locator('.nce-root').boundingBox()
    expect(chrome.y).toBe(0)
    expect(chrome.height).toBe(44)
    expect(before.y).toBe(0)
    expect(before.height).toBe(frame.height)
    await expect(page.getByTestId('app-chrome')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.getByTestId('app-chrome')).toHaveCSS('border-bottom-width', '0px')
    expect(before.width).toBe(frame.width)
    await expect(page.getByTestId('canvas-place')).toContainText('Inbox')
    await expect(page.getByTestId('app-chrome')).toHaveCSS('font-family', 'Inter, sans-serif')
    // The top-rail place title matches Notes and Em in Inter 13px.
    await expect(page.getByTestId('canvas-place')).toHaveCSS('font-family', 'Inter, sans-serif')
    await expect(page.getByTestId('canvas-place')).toHaveCSS('font-size', '13px')
    await expect(page.locator('.app-layout')).toHaveCSS('background-color', 'rgb(253, 252, 251)')

    const navControl = await page.getByTestId('sidebar-toggle').boundingBox()
    const emControl = await page.getByTestId('em-toggle').boundingBox()
    await openNav(page)
    await page.getByTestId('em-toggle').click()
    const nav = await page.getByTestId('persistent-sidebar').boundingBox()
    const em = await page.getByTestId('em-panel').boundingBox()
    const canvas = await page.locator('.nce-root').boundingBox()
    expect(nav.x).toBe(0)
    expect(nav.y).toBe(0)
    expect(em.y).toBe(0)
    expect(canvas.y).toBe(0)
    expect(nav.width).toBe(220)
    expect(canvas.x).toBe(nav.x + nav.width)
    expect(canvas.x + canvas.width).toBeCloseTo(em.x, 0)
    expect(em.x + em.width).toBe(frame.width)
    expect(em.width).toBe(360)
    expect(await page.getByTestId('sidebar-toggle').boundingBox()).toEqual(navControl)
    expect(await page.getByTestId('em-toggle').boundingBox()).toEqual(emControl)
    await expect(page.getByTestId('sidebar-home')).toHaveCSS('font-family', 'Inter, sans-serif')
    await expect(page.getByTestId('persistent-sidebar')).toHaveCSS('background-color', 'rgb(245, 243, 240)')
    await expect(page.getByTestId('sidebar-profile')).toHaveCount(0)
    await expect(page.getByTestId('em-needs-key')).toHaveCSS('font-family', 'Georgia, "Times New Roman", serif')
    await expect(page.getByTestId('em-needs-key')).toHaveCSS('font-size', '16px')
    await page.screenshot({ path: proofPath('beta-desktop-docked.png') })
  })

  test('panel visibility is remembered and calendar fits the dock', async ({ page }) => {
    await page.goto('/home')
    await openNav(page)
    await page.getByTestId('em-toggle').click()
    await page.reload()
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-panel')).toBeVisible()
    const nav = await page.getByTestId('persistent-sidebar').boundingBox()
    const calendar = await page.getByTestId('sidebar-calendar').boundingBox()
    expect(calendar.x).toBeGreaterThan(nav.x)
    expect(calendar.x + calendar.width).toBeLessThan(nav.x + nav.width)
    await page.getByTestId('sidebar-toggle').click()
    await page.getByTestId('em-toggle').click()
    await expect(page.getByTestId('persistent-sidebar')).toHaveCount(0)
    await expect(page.getByTestId('em-panel')).toHaveCount(0)
  })

  test('desktop reserves the native traffic-light area', async ({ browser }) => {
    const context = await browser.newContext({ userAgent: 'Mozilla/5.0 Electron/36.9.5 A6Desktop/1' })
    const page = await context.newPage()
    await page.addInitScript(() => {
      window.a6Desktop = {
        onOpenSettings: () => () => {},
        onFullScreenChange: (callback) => {
          window.setNativeFullScreen = callback
          callback(false)
          return () => { delete window.setNativeFullScreen }
        },
      }
    })
    await page.goto('/home')
    await expect(page.locator('html')).toHaveClass(/is-a6-desktop/)
    const toggle = await page.getByTestId('sidebar-toggle').boundingBox()
    expect(toggle.x).toBeGreaterThanOrEqual(94)
    await expect(page.getByTestId('window-drag-strip')).toHaveCSS('-webkit-app-region', 'drag')
    await expect(page.getByTestId('window-drag-strip')).toHaveCSS('height', '12px')
    // The row is still the drag region. Empty pixels pass the hit test through
    // to the canvas; a menu overlap punches that out (desktop-drag-hole.spec.js).
    await expect(page.getByTestId('app-chrome')).toHaveCSS('-webkit-app-region', 'drag')
    await expect(page.getByTestId('app-chrome')).toHaveCSS('pointer-events', 'none')
    expect(await page.evaluate(() => {
      const hit = document.elementFromPoint(600, 24)
      return hit.closest('.app-chrome') === null && hit.closest('.nce-root') !== null
    })).toBe(true)
    expect(await page.evaluate(() => document.elementFromPoint(600, 52).closest('.nce-root') !== null)).toBe(true)
    await expect(page.getByTestId('sidebar-toggle')).toHaveCSS('-webkit-app-region', 'no-drag')
    await page.evaluate(() => window.setNativeFullScreen(true))
    await expect(page.getByTestId('app-chrome')).toHaveCSS('padding-left', '12px')
    expect((await page.getByTestId('sidebar-toggle').boundingBox()).x).toBe(12)
    await page.evaluate(() => window.setNativeFullScreen(false))
    await expect(page.getByTestId('app-chrome')).toHaveCSS('padding-left', '94px')
    await context.close()
  })

  test('minimum Mac window keeps both panels, toolbar and Settings usable', async ({ page }) => {
    await page.setViewportSize({ width: 880, height: 560 })
    await page.goto('/home')
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.evaluate(() => {
      window.__canvasStore().addShape({ id: 'compact-note', type: 'note', x: 40, y: 40, w: 180, h: 180, props: { content: 'A board with every tool available' } })
    })
    await openNav(page)
    await page.getByTestId('em-toggle').click()
    const canvas = await page.locator('.nce-root').boundingBox()
    const toolbar = await page.getByRole('toolbar', { name: 'Canvas tools' }).boundingBox()
    expect(toolbar.x).toBeGreaterThanOrEqual(canvas.x)
    expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(canvas.x + canvas.width)
    await page.getByTestId('settings-toggle').click()
    await page.getByTestId('settings-nav-em').click()
    await page.getByTestId('em-api-key-save').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('em-api-key-save')).toBeInViewport()
    await expect(page.getByRole('button', { name: 'Close Settings' })).toBeInViewport()
  })

  test('New Board names first, then opens a project without page tabs', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await openNav(page)
    await page.locator('[data-testid="sidebar-new-board"]').click()
    const titleInput = page.locator('[data-testid="sidebar-board-title-input"]')
    await expect(titleInput).toBeVisible({ timeout: 10_000 })
    await titleInput.fill('Kerning study')
    await titleInput.press('Enter')
    await page.waitForURL(/\/project\//, { timeout: 10_000 })
    await expect(page.locator('[data-testid="sidebar-boards"]')).toContainText('Kerning study')
    await expect(page.locator('.nce-page-tabs')).toHaveCount(0)

    const today = new Date()
    const day = String(today.getDate())
    await page.locator('[data-testid="sidebar-today"]').click()
    await page.waitForURL(/\/canvas\/\d{4}-\d{2}-\d{2}/, { timeout: 10_000 })
    await expect(page.locator('[data-testid="canvas-place"]')).toBeVisible()
    await expect(page.locator('[data-testid="canvas-place"]')).toContainText(day)
    await expect(page.locator('.persistent-sidebar__calendar-day.today')).toHaveClass(/is-selected/)
  })

  test('Settings is a modal that preserves canvas, draft, panes and focus', async ({ page }) => {
    await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
    await page.goto('/home')
    await page.locator('.nce-root[data-canvas-ready="true"]').waitFor()
    await openNav(page)
    await page.getByTestId('em-toggle').click()
    await page.getByTestId('em-input').fill('Keep this thought')
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({ id: 'modal-note', type: 'note', x: 80, y: 80, w: 240, h: 180, props: { content: 'Keep this board' } })
      store.setSelection(['modal-note'])
      store.setCamera({ x: 21, y: 32, z: 0.8 })
      window.__modalCanvas = document.querySelector('.nce-root')
    })
    const before = await page.evaluate(() => ({ camera: window.__canvasStore().camera, selection: Array.from(window.__canvasStore().selectedIds) }))
    await page.getByTestId('settings-toggle').click()
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(modal).toBeVisible()
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByTestId('settings-display-name')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Close Settings' })).toBeFocused()
    await page.keyboard.press('Backspace')
    await page.keyboard.press('n')
    expect(await page.evaluate(() => Boolean(window.__canvasStore().shapes['modal-note']))).toBe(true)
    expect(await page.evaluate(() => window.__canvasStore().currentTool)).toBe('select')
    // Page titles and section heads are Inter; controls are 32px.
    await expect(modal.getByRole('heading', { name: 'General', exact: true })).toHaveCSS('font-size', '28px')
    await expect(modal.getByRole('heading', { name: 'General', exact: true })).toHaveCSS('font-weight', '600')
    await expect(modal.getByRole('heading', { name: 'You', exact: true })).toHaveCSS('font-size', '16px')
    await expect(modal.getByRole('heading', { name: 'You', exact: true })).toHaveCSS('font-family', /Inter/)
    await expect(page.getByTestId('settings-display-name')).toHaveCSS('height', '32px')
    await modal.getByTestId('settings-nav-em').click()
    // Primary button in Settings is neutral ink (--surface-inverse).
    const save = modal.getByTestId('settings-keys-save')
    await expect(save).toHaveCSS('font-size', '14px')
    await expect(save).toHaveCSS('line-height', '20px')
    await expect(save).toHaveCSS('height', '32px')
    await expect(save).toHaveCSS('background-color', 'rgb(42, 41, 41)')
    await expect(modal.getByTestId('em-openrouter-key')).toHaveCSS('height', '32px')
    await modal.getByTestId('settings-nav-general').click()
    await page.screenshot({ path: proofPath('beta-desktop-settings.png') })
    await page.keyboard.press('Shift+Tab')
    await expect(modal.locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(page.getByTestId('settings-toggle')).toBeFocused()
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('em-input')).toHaveValue('Keep this thought')
    expect(await page.evaluate(() => document.querySelector('.nce-root') === window.__modalCanvas)).toBe(true)
    expect(await page.evaluate(() => ({ camera: window.__canvasStore().camera, selection: Array.from(window.__canvasStore().selectedIds) }))).toEqual(before)
    await page.keyboard.press('Meta+,')
    await expect(modal).toBeVisible()
    await page.getByRole('button', { name: 'Close Settings' }).click()
    await expect(modal).toHaveCount(0)
  })

  test('old settings links open the modal over Home', async ({ page }) => {
    await page.goto('/settings')
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible()
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await page.getByRole('button', { name: 'Close Settings' }).click()
    await expect(page).toHaveURL(/:\d+\/$/)
  })

  test('board rows rename on double-click, and pin and archive on hover', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await openNav(page)
    await page.locator('[data-testid="sidebar-new-board"]').click()
    const titleInput = page.locator('[data-testid="sidebar-board-title-input"]')
    await expect(titleInput).toBeVisible({ timeout: 10_000 })
    await titleInput.fill('Hover board')
    await titleInput.press('Enter')
    await page.waitForURL(/\/project\//, { timeout: 10_000 })
    const projectId = page.url().match(/\/project\/([^/?#]+)/)?.[1]
    expect(projectId).toBeTruthy()

    const row = page.locator(`[data-testid="sidebar-board-${projectId}"]`)
    // Double-click (or F2) renames. The sidebar can re-render right after a new
    // board lands, so try again until the title field opens.
    await expect(async () => {
      await row.dblclick({ timeout: 2000 })
      await expect(titleInput).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 15_000 })
    await titleInput.fill('Renamed hover')
    await titleInput.press('Enter')
    await expect(page.locator('[data-testid="sidebar-boards"]')).toContainText('Renamed hover')

    await page.locator('[data-testid="sidebar-boards"]').getByText('Renamed hover').hover()
    await page.locator(`[data-testid="sidebar-board-pin-${projectId}"]`).click()
    await expect(page.locator('[data-testid="sidebar-pins"]')).toContainText('Renamed hover')

    await page.locator('[data-testid="sidebar-pins"]').getByText('Renamed hover').hover()
    await page.locator(`[data-testid="sidebar-board-archive-${projectId}"]`).click()
    await expect(page.locator('[data-testid="sidebar-archived-link"]')).toBeVisible()
    await expect(page.locator('[data-testid="sidebar-boards"]')).not.toContainText('Renamed hover')
  })

  test('selecting a note shows an Em selection chip', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'sel-note',
        type: 'note',
        x: 180,
        y: 140,
        w: 240,
        h: 240,
        props: {
          variant: 'sticky',
          color: 'yellow',
          content: 'Saturday Memory',
          fontSize: 36,
        },
      })
      store.setSelection(['sel-note'])
    })
    await page.locator('[data-testid="em-toggle"]').click()
    await expect(page.locator('[data-testid="em-selection-hint"]')).toContainText('Saturday Memory')
  })

  test('sticky text stays vertically centered while typing', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.reset()
      store.setCurrentTool('select')
      store.setCamera({ x: 0, y: 0, z: 1 })
      store.addShape({
        id: 'valign-sticky',
        type: 'note',
        x: 120,
        y: 80,
        w: 240,
        h: 240,
        props: {
          variant: 'sticky',
          color: 'yellow',
          content: 'Hi',
          fontSize: 36,
          textAlign: 'center',
          verticalAlign: 'middle',
        },
      })
      store.setSelection(['valign-sticky'])
      store.setEditingId('valign-sticky')
    })
    await page.waitForSelector('.nce-shape[data-id="valign-sticky"] .ProseMirror p', { timeout: 5000 })
    const whileEditing = await page.evaluate(() => {
      const note = document.querySelector('.nce-shape[data-id="valign-sticky"] .nce-note')
      const text = document.querySelector('.nce-shape[data-id="valign-sticky"] .ProseMirror p')
        || document.querySelector('.nce-shape[data-id="valign-sticky"] .ProseMirror')
      const nr = note.getBoundingClientRect()
      const tr = text.getBoundingClientRect()
      return {
        noteMid: nr.top + nr.height / 2,
        textMid: tr.top + tr.height / 2,
        noteH: nr.height,
        textH: tr.height,
      }
    })
    expect(whileEditing.textH).toBeLessThan(whileEditing.noteH * 0.55)
    expect(Math.abs(whileEditing.noteMid - whileEditing.textMid)).toBeLessThan(24)

    await page.evaluate(() => window.__canvasStore().setEditingId(null))
    // Leaving edit mode re-renders the note; measure once both nodes are the
    // settled ones, not in the gap between the editor unmounting and the body mounting.
    const afterBlur = await (await page.waitForFunction(() => {
      const note = document.querySelector('.nce-shape[data-id="valign-sticky"] .nce-note')
      const text = document.querySelector('.nce-shape[data-id="valign-sticky"] .nce-note__body')
      if (!note || !text) return null
      const nr = note.getBoundingClientRect()
      const tr = text.getBoundingClientRect()
      return {
        noteMid: nr.top + nr.height / 2,
        textMid: tr.top + tr.height / 2,
      }
    }, null, { timeout: 5000 })).jsonValue()
    expect(Math.abs(afterBlur.noteMid - afterBlur.textMid)).toBeLessThan(24)
  })

  test('toolbar cycles pointer/hand and card/sticky/document', async ({ page }) => {
    await page.goto('/home')
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))
    await page.keyboard.press('n')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('note')
    await page.keyboard.press('n')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('sticky')
    await page.keyboard.press('w')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('document')
    await page.keyboard.press('h')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('hand')
    await page.keyboard.press('v')
    await expect.poll(() => page.evaluate(() => window.__canvasStore().currentTool)).toBe('select')
    await expect(page.locator('[data-testid="native-toolbar-marks"]')).toHaveAttribute('aria-label', 'Document')
    await expect(page.locator('[data-testid="native-toolbar-pointer"]')).toHaveAttribute('aria-label', 'Pointer')
  })
})

test('notices stack top-center on the canvas, under the chrome row, clear of both panes', async ({ page }) => {
  await page.goto('/home')
  await page.waitForSelector('.nce-root')
  await openNav(page)
  await page.getByTestId('em-toggle').click()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('a6:toast', {
    detail: { title: 'Transcript imported', message: 'notes.txt added to canvas.', action: { label: 'Break down meeting notes' } },
  })))
  const canvas = await page.locator('.nce-root').boundingBox()
  // Just under the 44px chrome row, with 8px of air (polled past the enter animation).
  await expect.poll(async () => (await page.getByTestId('a6-toast').boundingBox()).y).toBeCloseTo(canvas.y + 44 + 8, 0)
  const toast = await page.getByTestId('a6-toast').boundingBox()
  const nav = await page.getByTestId('persistent-sidebar').boundingBox()
  const em = await page.getByTestId('em-panel').boundingBox()
  expect(Math.abs(toast.x + toast.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(1)
  expect(toast.height).toBeGreaterThanOrEqual(36)
  expect(toast.width).toBeLessThanOrEqual(560)
  expect(toast.x).toBeGreaterThanOrEqual(nav.x + nav.width)
  expect(toast.x + toast.width).toBeLessThanOrEqual(em.x)
  // One notice style: a surface row, not the old dark toast; the next step is a neutral ink pill.
  await expect(page.getByTestId('a6-toast')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.getByTestId('a6-toast')).toHaveCSS('font-size', '12px')
  await expect(page.getByTestId('a6-toast').getByRole('button', { name: 'Break down meeting notes' }))
    .toHaveCSS('background-color', 'rgb(42, 41, 41)')

  // Closing Em re-centers the stack on the wider canvas.
  await page.getByTestId('em-toggle').click()
  await expect.poll(async () => {
    const t = await page.getByTestId('a6-toast').boundingBox()
    const c = await page.locator('.nce-root').boundingBox()
    return Math.abs(t.x + t.width / 2 - (c.x + c.width / 2))
  }).toBeLessThanOrEqual(1)
})

test('a toast has a Dismiss that removes it', async ({ page }) => {
  await page.goto('/home')
  await page.waitForSelector('.nce-root')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('a6:toast', {
    detail: { title: 'Board exported', duration: 60_000 },
  })))
  const toast = page.getByTestId('a6-toast')
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Dismiss' }).click()
  await expect(toast).toHaveCount(0)
})

test('the sync-conflict banner joins the notice stack and can be dismissed', async ({ page }) => {
  await page.goto('/home')
  await page.waitForSelector('.nce-root')
  await page.waitForFunction(() => typeof window.__raiseSyncConflict === 'function')
  await page.evaluate(() => {
    window.__raiseSyncConflict()
    window.dispatchEvent(new CustomEvent('a6:toast', { detail: { title: 'Board exported', duration: 60_000 } }))
  })
  const stack = page.getByTestId('a6-toasts')
  const banner = stack.getByTestId('sync-conflict-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('changed in another window')
  await expect(banner.getByRole('button', { name: 'Pull latest' })).toBeVisible()
  await expect(stack.getByTestId('a6-toast')).toBeVisible()
  // Banners sit first, toasts follow (newest last), one column with 8px gaps.
  await page.waitForTimeout(300)
  const b = await banner.boundingBox()
  const t = await stack.getByTestId('a6-toast').boundingBox()
  expect(Math.abs(t.y - (b.y + b.height + 8))).toBeLessThanOrEqual(1)
  expect(Math.abs(b.x + b.width / 2 - (t.x + t.width / 2))).toBeLessThanOrEqual(1)
  await expect(banner).toHaveCSS('height', `${Math.round(t.height)}px`)
  // The banner is the only voice for a conflict: no second, corner status.
  await expect(page.getByTestId('save-indicator')).toHaveCount(0)

  await banner.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByTestId('sync-conflict-banner')).toHaveCount(0)
  // A new conflict brings it back.
  await page.evaluate(() => window.__raiseSyncConflict())
  await expect(stack.getByTestId('sync-conflict-banner')).toBeVisible()
})

test('top-rail separator aligns pixel-for-pixel across sidebar, Notes, and Em', async ({ page }) => {
  await page.goto('/home')
  await page.waitForSelector('.nce-root')
  await openNav(page)
  await page.getByTestId('notes-toggle').click()
  await page.getByTestId('em-toggle').click()
  await expect(page.locator('.notes-pane__header')).toBeVisible()
  await expect(page.locator('.agent-header')).toBeVisible()

  const lines = await page.evaluate(() => {
    const sidebar = document.querySelector('.persistent-sidebar')
    const notesHeader = document.querySelector('.notes-pane__header')
    const emHeader = document.querySelector('.agent-header')
    const sidebarTop = sidebar.getBoundingClientRect().top + parseFloat(getComputedStyle(sidebar, '::before').top)
    const notesRect = notesHeader.getBoundingClientRect()
    const notesBorder = parseFloat(getComputedStyle(notesHeader).borderBottomWidth)
    const emRect = emHeader.getBoundingClientRect()
    const emBorder = parseFloat(getComputedStyle(emHeader).borderBottomWidth)
    const emFadeTop = emRect.top + parseFloat(getComputedStyle(emHeader, '::after').top)
    return {
      sidebarLineY: sidebarTop,
      notesLineY: notesRect.bottom - notesBorder,
      emLineY: emRect.bottom - emBorder,
      emFadeTop,
      emBottom: emRect.bottom,
    }
  })

  expect(lines.sidebarLineY).toBe(lines.notesLineY)
  expect(lines.emLineY).toBe(lines.notesLineY)
  expect(lines.emFadeTop).toBeGreaterThanOrEqual(lines.emBottom)
})
