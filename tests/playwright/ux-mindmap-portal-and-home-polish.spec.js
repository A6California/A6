/**
 * Secondary-surface UX polish regressions:
 * - UX-49: PortalShape activates on stationary mouse click & Enter/Space without breaking drag-move
 * - UX-51: MindNodeShape + link-drag ignores hidden descendants of collapsed nodes
 * - UX-53: MindNodeShape + link-drag pointercancel does not swallow the next + click
 * - UX-54: NuxTour arrow/Escape keys do not bleed into canvas or kill tour while a <dialog open> is up
 * - UX-55: HomeDesk #archived hash scroll runs once per navigation, not on /api/home refreshes
 * - UX-57: DictationPill stays clear of top-bar chrome in narrow windows and clears .a6-notices
 * - UX-58: Undo toast dismisses immediately when switching boards or navigating to HomeDesk
 */
import { test, expect } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { openNav } from './helpers/nav.js'

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 A6Desktop/1.0.0'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function createBoard(request, title) {
  const res = await request.post('/api/canvas/create', { data: { title } })
  expect(res.ok()).toBe(true)
  return res.json()
}

test('UX-49: PortalShape activates on click and keyboard without breaking drag-move', async ({ page, request }) => {
  const targetBoard = await createBoard(request, `Portal target ${Date.now()}`)
  const hostSlug = `ux49-host-${Date.now()}-${test.info().workerIndex}`

  await page.addInitScript(() => {
    window.__openedUrls = []
    window.open = (url, target, features) => {
      window.__openedUrls.push({ url, target, features })
      return null
    }
  })

  await page.goto(`/project/${hostSlug}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.evaluate((targetId) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'portal-internal',
      type: 'portal',
      x: 180,
      y: 180,
      w: 220,
      h: 72,
      props: { label: 'Open Target Board', href: `/project/${targetId}`, type: 'project' },
    })
    store.addShape({
      id: 'portal-external',
      type: 'portal',
      x: 460,
      y: 180,
      w: 220,
      h: 72,
      props: { label: 'External Docs', href: 'HTTPS://a6.example/docs', type: 'url' },
    })
  }, targetBoard.id)

  const internalEl = page.locator('[data-id="portal-internal"] .nce-portal')
  const externalEl = page.locator('[data-id="portal-external"] .nce-portal')
  await expect(internalEl).toBeVisible()
  await expect(externalEl).toBeVisible()

  // 1. Dragging the portal card moves it without activating navigation.
  const startBox = await internalEl.boundingBox()
  await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(startBox.x + startBox.width / 2 + 90, startBox.y + startBox.height / 2 + 20, { steps: 8 })
  await page.mouse.up()

  await expect(page).toHaveURL(new RegExp(`/project/${hostSlug}$`))
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['portal-internal'].x)).toBeGreaterThan(240)

  // 2. Keyboard Enter and Space activate the focused portal (case-insensitive HTTPS://).
  await externalEl.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__openedUrls.length)).toBe(1)
  expect(await page.evaluate(() => window.__openedUrls[0])).toEqual({
    url: 'HTTPS://a6.example/docs',
    target: '_blank',
    features: 'noopener,noreferrer',
  })

  await externalEl.focus()
  await page.keyboard.press('Space')
  await expect.poll(() => page.evaluate(() => window.__openedUrls.length)).toBe(2)

  // 3. Stationary mouse click activates external URL once (surviving .nce-root pointer capture).
  const extBox = await externalEl.boundingBox()
  await page.mouse.click(extBox.x + extBox.width / 2, extBox.y + extBox.height / 2)
  await expect.poll(() => page.evaluate(() => window.__openedUrls.length)).toBe(3)

  // 4. Stationary mouse click on an internal portal navigates to the target board.
  const movedBox = await internalEl.boundingBox()
  await page.mouse.click(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2)
  await expect(page).toHaveURL(new RegExp(`/project/${targetBoard.id}$`))
})

test('UX-51 & UX-53: MindNode + link-drag skips collapsed descendants and pointercancel keeps + clickable', async ({ page }) => {
  const slug = `ux51-mindmap-${Date.now()}-${test.info().workerIndex}`
  await page.goto(`/project/${slug}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const now = Date.now()
    const make = (id, parentId, x, y, label, extra = {}) => store.addShape({
      id,
      type: 'mindnode',
      x,
      y,
      w: 150,
      h: 40,
      props: { content: label },
      meta: {
        mindmap: {
          mapId: 'map-ux51',
          parentId,
          order: 0,
          pinned: true,
          author: 'human',
          ghost: false,
          collapsed: false,
          createdAt: now,
          updatedAt: now,
          ...extra,
        },
      },
    })
    make('mm-root', null, 120, 260, 'Root', { layoutMode: 'flow' })
    make('mm-branch', 'mm-root', 340, 200, 'Collapsed Branch', { collapsed: true, order: 0 })
    make('mm-hidden', 'mm-branch', 600, 200, 'Hidden Child', { order: 0 })
    make('mm-peer', 'mm-root', 340, 340, 'Peer', { order: 1 })
  })

  await expect(page.locator('[data-id="mm-peer"] .nce-mindnode')).toBeVisible()
  await expect(page.locator('[data-id="mm-hidden"]')).toHaveCount(0)

  const peerNode = page.locator('[data-id="mm-peer"] .nce-mindnode')
  await peerNode.hover()
  const plusBtn = peerNode.locator('.nce-mindnode__add')
  await expect(plusBtn).toBeVisible()

  // UX-51: Drag + onto the canvas coordinates where mm-hidden sits while collapsed.
  const canvasBox = await page.locator('.nce-root').boundingBox()
  const plusBox = await plusBtn.boundingBox()
  const hiddenScreenX = canvasBox.x + 600 + 75
  const hiddenScreenY = canvasBox.y + 200 + 20

  await page.mouse.move(plusBox.x + plusBox.width / 2, plusBox.y + plusBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(hiddenScreenX, hiddenScreenY, { steps: 10 })
  await expect(page.locator('.nce-mindnode--link-target')).toHaveCount(0)
  await page.mouse.up()

  const arrowsAfterHiddenDrop = await page.evaluate(() =>
    Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow').length)
  expect(arrowsAfterHiddenDrop).toBe(0)

  // Visible collapsed parent node itself IS still a valid link target.
  const branchBox = await page.locator('[data-id="mm-branch"] .nce-mindnode').boundingBox()
  await peerNode.hover()
  const plusBox2 = await plusBtn.boundingBox()
  await page.mouse.move(plusBox2.x + plusBox2.width / 2, plusBox2.y + plusBox2.height / 2)
  await page.mouse.down()
  await page.mouse.move(branchBox.x + branchBox.width / 2, branchBox.y + branchBox.height / 2, { steps: 10 })
  await expect(page.locator('[data-id="mm-branch"] .nce-mindnode--link-target')).toHaveCount(1)
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() =>
    Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow' && !s.meta?.mindEdge).length)).toBe(1)

  // UX-53: Dispatch pointerdown -> pointermove (>6px) -> pointercancel on +, then click +.
  // pointercancel must not arm suppressClickRef and swallow the next click.
  await peerNode.hover()
  await page.evaluate(() => {
    const btn = document.querySelector('[data-id="mm-peer"] .nce-mindnode__add')
    const r = btn.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, clientX: cx, clientY: cy }))
    btn.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 9, clientX: cx + 40, clientY: cy + 20 }))
    btn.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 9, clientX: cx + 40, clientY: cy + 20 }))
    // Trigger click directly (as keyboard activation or subsequent click does) without clearing via pointerdown.
    btn.click()
  })

  await expect.poll(() => page.evaluate(() =>
    Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.parentId === 'mm-peer').length)).toBe(1)
})

test('UX-54: NuxTour swallows arrows without nudging canvas and yields Escape to open dialogs', async ({ page }) => {
  await page.goto('/project/welcome-to-a6')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux54-note',
      type: 'note',
      x: 320,
      y: 220,
      w: 200,
      h: 120,
      props: { content: 'Stay put', variant: 'card' },
    })
    store.setSelection(['ux54-note'])
    window.dispatchEvent(new CustomEvent('a6:open-nux-tour', { detail: { step: 0 } }))
  })

  const tour = page.getByTestId('nux-tour')
  await expect(tour).toBeVisible()
  await expect(tour).toHaveAttribute('data-nux-step', 'sidebar')

  // ArrowRight advances the tour without nudging the selected canvas shape.
  await page.keyboard.press('ArrowRight')
  await expect(tour).toHaveAttribute('data-nux-step', 'canvas')
  expect(await page.evaluate(() => {
    const s = window.__canvasStore().shapes['ux54-note']
    return { x: s.x, y: s.y }
  })).toEqual({ x: 320, y: 220 })

  // ArrowLeft steps back without nudging the selected canvas shape.
  await page.keyboard.press('ArrowLeft')
  await expect(tour).toHaveAttribute('data-nux-step', 'sidebar')
  expect(await page.evaluate(() => {
    const s = window.__canvasStore().shapes['ux54-note']
    return { x: s.x, y: s.y }
  })).toEqual({ x: 320, y: 220 })

  // Opening ShortcutHelp (<dialog open>) and pressing Escape closes the dialog while keeping NuxTour open.
  await page.keyboard.press('?')
  const helpDialog = page.getByTestId('shortcut-help')
  await expect(helpDialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(helpDialog).toHaveCount(0)
  await expect(tour).toBeVisible()
  await expect(tour).toHaveAttribute('data-nux-step', 'sidebar')

  // With no dialog open, Escape skips the tour cleanly without clearing canvas selection.
  await page.keyboard.press('Escape')
  await expect(tour).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['ux54-note'])
})

test('UX-55: HomeDesk #archived hash scroll runs once and survives /api/home refreshes', async ({ page, request }) => {
  const activeBoard = await createBoard(request, `Sprint Alpha ${Date.now()}`)
  const archivedBoard = await createBoard(request, `Old Archive ${Date.now()}`)

  await page.addInitScript(() => localStorage.setItem('a6:desk-settled', '1'))

  let homeFetches = 0
  await page.route(/\/api\/home\?/, async (route) => {
    homeFetches += 1
    const real = await (await route.fetch()).json()
    const boards = (real.boards || []).map((b) => (
      b.id === archivedBoard.id ? { ...b, archived: true } : b
    ))
    await route.fulfill({ json: { ...real, boards } })
  })

  await page.goto('/#archived')
  await expect(page.getByTestId('home-desk')).toBeVisible()
  await expect(page.getByTestId('desk-archived')).toBeVisible()
  await expect(page.getByTestId('desk-show-archived')).toHaveAttribute('aria-pressed', 'true')

  // User hides archived and types a search query.
  await page.getByTestId('desk-show-archived').click()
  await expect(page.getByTestId('desk-archived')).toHaveCount(0)

  const search = page.getByTestId('desk-search')
  await search.fill(activeBoard.title)
  await expect(search).toHaveValue(activeBoard.title)

  // Background refresh (projects-refresh) reloads /api/home — must not wipe query or reopen archived.
  const fetchesBefore = homeFetches
  await page.evaluate(() => window.dispatchEvent(new Event('projects-refresh')))
  await expect.poll(() => homeFetches).toBeGreaterThan(fetchesBefore)

  await expect(search).toHaveValue(activeBoard.title)
  await search.fill('')
  await expect(page.getByTestId('desk-archived')).toHaveCount(0)
  await expect(page.getByTestId('desk-show-archived')).toHaveAttribute('aria-pressed', 'false')
})

test('UX-58: undo toast dismisses immediately on leaving a board for HomeDesk or another board', async ({ page, request }) => {
  const boardA = await createBoard(request, `Undo Board A ${Date.now()}`)
  const boardB = await createBoard(request, `Undo Board B ${Date.now()}`)

  const triggerUndoToast = async () => {
    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.setCamera({ x: 0, y: 0, z: 1 })
      const id = store.addShape({
        id: `ux58-note-${Date.now()}`,
        type: 'note',
        x: 240,
        y: 220,
        w: 200,
        h: 120,
        props: { content: 'Undo me', variant: 'card' },
      })
      store.setSelection([id])
    })
    await page.keyboard.press('Backspace')
    await page.keyboard.press(`${MOD}+z`)
    await expect(page.getByTestId('a6-toast')).toContainText('Undid delete')
  }

  // 1. Navigating from Board A to HomeDesk (/) dismisses the undo toast immediately.
  await page.goto(`/project/${boardA.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await triggerUndoToast()
  await openNav(page)
  await page.getByTestId('sidebar-desk').click()
  await expect(page.getByTestId('home-desk')).toBeVisible()
  await expect(page.getByTestId('a6-toast')).toHaveCount(0)

  // 2. Switching directly from Board A to Board B dismisses the undo toast immediately.
  await page.goto(`/project/${boardA.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await triggerUndoToast()
  await openNav(page)
  await page.getByTestId(`sidebar-board-${boardB.id}`).click()
  await expect(page).toHaveURL(new RegExp(`/project/${boardB.id}$`))
  await expect(page.getByTestId('a6-toast')).toHaveCount(0)
})

test('UX-57: DictationPill clears top-bar chrome in narrow windows and clears .a6-notices', async ({ browser, request }) => {
  const board = await createBoard(request, 'Quarterly Architecture & Design Review')
  const context = await browser.newContext({
    userAgent: DESKTOP_UA,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  await page.addInitScript(() => {
    window.a6Desktop = {
      onOpenSettings: () => () => {},
      onFullScreenChange: (cb) => { cb(false); return () => {} },
    }
  })

  await page.route('**/api/dictation/status', (route) => route.fulfill({
    json: {
      enabled: true,
      engine: 'fake',
      language: 'en',
      settings: { cleanup: true },
      model: {
        state: 'missing',
        receivedBytes: 0,
        totalBytes: 148_000_000,
        error: '',
        source: 'Hugging Face',
        models: [],
        dir: '',
      },
    },
  }))

  await page.goto(`/project/${board.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect(page.getByTestId('dictation-pill')).toBeAttached()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const id = store.addShape({
      id: 'ux57-note',
      type: 'note',
      x: 120,
      y: 440,
      w: 240,
      h: 120,
      props: { content: 'Design notes', variant: 'card' },
    })
    store.setSelection([id])
    store.setEditingId(id)
  })

  const prose = page.locator('.nce-shape[data-id="ux57-note"] .ProseMirror')
  await expect(prose).toBeFocused()
  await page.keyboard.down('AltRight')

  const pill = page.getByTestId('dictation-pill-consent')
  const card = page.getByTestId('dictation-consent')
  await expect(pill).toBeVisible()
  await expect(card).toBeVisible()
  await page.keyboard.up('AltRight')

  // Raise an active top notice so .a6-notices occupies top: 52px.
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:toast', {
      detail: { title: 'Board synced with vault', variant: 'info', duration: 60_000 },
    }))
  })
  const toast = page.getByTestId('a6-toast')
  await expect(toast).toBeVisible()

  // Wide desktop check: pill fits cleanly between left/right chrome; consent card sits below toast.
  const wideBoxes = await page.evaluate(() => {
    const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON()
    return {
      left: r('.app-chrome__left'),
      actions: r('.app-chrome__actions'),
      pill: r('[data-testid="dictation-pill-consent"]'),
      toast: r('[data-testid="a6-toast"]'),
      card: r('[data-testid="dictation-consent"]'),
    }
  })
  expect(wideBoxes.pill.left).toBeGreaterThanOrEqual(wideBoxes.left.right)
  expect(wideBoxes.pill.right).toBeLessThanOrEqual(wideBoxes.actions.left)
  expect(wideBoxes.card.top).toBeGreaterThanOrEqual(wideBoxes.toast.bottom)

  // Narrow window check: pill drops below chrome & notice toast with zero overlap; download CTA is directly clickable.
  await page.setViewportSize({ width: 680, height: 640 })
  await expect.poll(async () => {
    const boxes = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON()
      return {
        chrome: r('[data-testid="app-chrome"]'),
        toast: r('[data-testid="a6-toast"]'),
        pill: r('[data-testid="dictation-pill-consent"]'),
        card: r('[data-testid="dictation-consent"]'),
      }
    })
    return boxes.pill.top >= boxes.chrome.bottom
      && boxes.pill.top >= boxes.toast.bottom
      && boxes.card.top >= boxes.pill.bottom
      && boxes.card.left >= 0
      && boxes.card.right <= 680
  }).toBe(true)

  const hitTarget = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="dictation-download"]')
    const r = btn.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return hit === btn || btn.contains(hit)
  })
  expect(hitTarget).toBe(true)

  await page.screenshot({
    path: proofPath('ux-track9-polish-after.png'),
    clip: { x: 0, y: 0, width: 680, height: 340 },
    animations: 'disabled',
  })

  await context.close()
})
