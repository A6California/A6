import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const AGENT = 'Layout check agent'
let nextRpcId = 1

async function mcp(request, method, params) {
  const res = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: nextRpcId++, method, ...(params ? { params } : {}) },
    timeout: 60_000,
  })
  expect(res.status()).toBe(200)
  return (await res.json()).result
}

const agentSays = (request, name, args = {}) => mcp(request, 'tools/call', { name, arguments: args })
const answerText = (result) => result.content.map((part) => part.text || '').join('\n')

test('UX-68: McpApprovalCard centers over visible canvas between docked panes and sits above notices', async ({ browser, request }) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })

  const created = await request.post('/api/canvas/create', { data: { title: 'Approval layout check' } })
  expect(created.ok()).toBe(true)
  const board = await created.json()

  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const notes = ['Brief', 'Timeline', 'Owners', 'Open items']
    notes.forEach((text, i) => store.addShape({
      id: `note-${i + 1}`,
      type: 'note',
      x: 120 + (i % 2) * 260,
      y: 190 + Math.floor(i / 2) * 240,
      w: 220,
      h: 200,
      pageId: store.currentPageId,
      props: { content: text, variant: 'sticky', color: 'yellow' },
    }))
    store.setCamera({ x: 0, y: 0, z: 1 })
  })

  // Open Notes on the left and Em on the right so the visible canvas is squeezed in the middle.
  const notesToggle = page.getByTestId('notes-toggle')
  if ((await notesToggle.getAttribute('aria-expanded')) !== 'true') await notesToggle.click()
  const notesPane = page.getByTestId('notes-pane')
  await expect(notesPane).toBeVisible()
  if ((await notesPane.getAttribute('data-side')) !== 'left') {
    await page.getByTestId('notes-side').click()
  }
  await expect(notesPane).toHaveAttribute('data-side', 'left')

  const emToggle = page.getByTestId('em-toggle')
  if ((await emToggle.getAttribute('aria-expanded')) !== 'true') await emToggle.click()
  await expect(page.locator('#em-sidebar')).toBeVisible()

  await mcp(request, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: AGENT, version: '1' } })
  await expect.poll(async () => answerText(await agentSays(request, 'list_boards'))).toContain(board.canvasId)

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:toast', {
      detail: { title: 'Saved locally', message: 'Vault snapshot is up to date', variant: 'info', duration: 20_000 },
    }))
  })
  await expect(page.getByTestId('a6-toast')).toBeVisible()

  const asking = agentSays(request, 'change_board', { board: board.canvasId, changes: [{ op: 'delete', ids: ['note-1', 'note-2', 'note-3'] }] })
  const card = page.getByTestId('mcp-approval')
  await expect(card).toBeVisible()

  const checkCenteredAndTop = async () => page.evaluate(() => {
    const viewEl = document.querySelector('.nce-view')
    const cardEl = document.querySelector('[data-testid="mcp-approval"]')
    const noticesEl = document.querySelector('[data-testid="a6-toasts"]')
    const v = viewEl.getBoundingClientRect()
    const c = cardEl.getBoundingClientRect()
    const viewCenter = v.left + v.width / 2
    const cardCenter = c.left + c.width / 2
    const hit = document.elementFromPoint(cardCenter, c.top + c.height / 2)
    return {
      centerDelta: Math.abs(cardCenter - viewCenter),
      leftClear: c.left >= v.left - 0.5,
      rightClear: c.right <= v.right + 0.5,
      cardZ: Number(getComputedStyle(cardEl).zIndex),
      noticesZ: Number(getComputedStyle(noticesEl).zIndex),
      hitInsideCard: Boolean(hit && cardEl.contains(hit)),
    }
  })

  await expect.poll(checkCenteredAndTop).toMatchObject({
    leftClear: true,
    rightClear: true,
    hitInsideCard: true,
  })
  const leftLayout = await checkCenteredAndTop()
  expect(leftLayout.centerDelta).toBeLessThanOrEqual(4)
  expect(leftLayout.cardZ).toBeGreaterThan(leftLayout.noticesZ)

  await page.screenshot({ path: proofPath('ux-chrome-composer-modals-after.png') })

  // Switch Notes to the right side and verify the approval card re-centers over .nce-view.
  await page.getByTestId('notes-side').click()
  await expect(notesPane).toHaveAttribute('data-side', 'right')
  await expect.poll(async () => (await checkCenteredAndTop()).centerDelta).toBeLessThanOrEqual(4)
  const rightLayout = await checkCenteredAndTop()
  expect(rightLayout.leftClear).toBe(true)
  expect(rightLayout.rightClear).toBe(true)

  await page.getByTestId('em-approval-cancel').click()
  const result = await asking
  expect(result.isError).toBe(true)
  await expect(card).toHaveCount(0)
  await context.close()
})

test('UX-63: EmSelectionHint updates live when selected shape text changes', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  const emToggle = page.getByTestId('em-toggle')
  if ((await emToggle.getAttribute('aria-expanded')) !== 'true') await emToggle.click()
  await expect(page.locator('#em-sidebar')).toBeVisible()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'hint-note',
      type: 'note',
      x: 120,
      y: 120,
      w: 220,
      h: 160,
      props: { content: 'Initial draft', variant: 'sticky', color: 'yellow' },
    })
    store.setSelection(['hint-note'])
  })
  await expect(page.getByTestId('em-selection-hint')).toContainText('Initial draft')

  await page.evaluate(() => {
    window.__canvasStore().updateShape('hint-note', { props: { content: 'Updated live' } })
  })
  await expect(page.getByTestId('em-selection-hint')).toContainText('Updated live')
})

test('UX-75: CoreIdeaImportModal disables empty submit, isolates keys, traps focus, and restores focus', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'keep-me',
      type: 'note',
      x: 140,
      y: 140,
      w: 200,
      h: 140,
      props: { content: 'Keep safe' },
    })
    store.setSelection(['keep-me'])
  })

  const emToggle = page.getByTestId('em-toggle')
  await emToggle.focus()
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:import-core-idea'))
  })

  const modal = page.getByTestId('native-core-idea-modal')
  const textarea = page.getByTestId('native-core-idea-textarea')
  const submit = page.getByTestId('native-core-idea-submit')
  const cancel = modal.getByRole('button', { name: 'Cancel' })

  await expect(modal).toBeVisible()
  await expect(submit).toBeDisabled()
  await textarea.fill('   ')
  await expect(submit).toBeDisabled()
  await textarea.fill('')

  await cancel.focus()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Backspace')
  expect(await page.evaluate(() => Boolean(window.__canvasStore().shapes['keep-me']))).toBe(true)

  // Focus trap cycles between textarea and Cancel while submit is disabled.
  await page.keyboard.press('Tab')
  await expect(textarea).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(cancel).toBeFocused()

  // Escape closes modal without clearing canvas selection and restores trigger focus.
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  expect(await page.evaluate(() => window.__canvasStore().selectedIds.has('keep-me'))).toBe(true)
  await expect(emToggle).toBeFocused()
})

test('UX-98: WindowDragHoles tracks data-drag-hole attribute toggles and scrolled containers', async ({ browser }) => {
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 Electron/36.9.5 A6Desktop/1',
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    window.a6Desktop = {
      onOpenSettings: () => () => {},
      onFullScreenChange: (callback) => {
        callback(false)
        return () => {}
      },
    }
  })

  await page.goto('/home')
  await expect(page.locator('html')).toHaveClass(/is-a6-desktop/)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  // Attribute toggle on an overlapping element.
  await page.evaluate(() => {
    const el = document.createElement('div')
    el.id = 'dyn-hole-probe'
    el.style.cssText = 'position:fixed;left:420px;top:6px;width:100px;height:28px;z-index:5;'
    document.body.appendChild(el)
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(0)

  await page.evaluate(() => {
    document.getElementById('dyn-hole-probe').setAttribute('data-drag-hole', 'dyn')
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(1)

  await page.evaluate(() => {
    document.getElementById('dyn-hole-probe').remove()
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(0)

  // Scroll event inside an overflow container (scroll does not bubble).
  await page.evaluate(() => {
    const scroller = document.createElement('div')
    scroller.id = 'scroll-hole-container'
    scroller.style.cssText = 'position:fixed;left:420px;top:0;width:140px;height:120px;overflow-y:auto;z-index:5;'
    const spacer = document.createElement('div')
    spacer.style.cssText = 'height:260px;padding-top:60px;'
    const item = document.createElement('div')
    item.setAttribute('data-drag-hole', 'scroller')
    item.style.cssText = 'width:100px;height:36px;'
    spacer.appendChild(item)
    scroller.appendChild(spacer)
    document.body.appendChild(scroller)
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(0)

  await page.evaluate(() => {
    document.getElementById('scroll-hole-container').scrollTop = 44
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(1)

  await page.evaluate(() => {
    document.getElementById('scroll-hole-container').scrollTop = 0
  })
  await expect(page.getByTestId('window-drag-hole')).toHaveCount(0)

  await context.close()
})
