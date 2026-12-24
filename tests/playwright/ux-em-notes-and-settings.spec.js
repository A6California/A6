import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { normalizeEdition, saveEdition } from '../../src/vault/editions.js'
import { openNav } from './helpers/nav.js'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2 })

async function scriptEm(page, { messagesBySurface = {} } = {}) {
  await page.addInitScript((initialMessages) => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.__copiedRich = []
    window.__copiedPlain = []
    window.__reactionCalls = []
    window.__initialMessages = initialMessages

    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: async (items) => {
            for (const item of items) {
              const out = {}
              for (const type of item.types) {
                out[type] = await (await item.getType(type)).text()
              }
              window.__copiedRich.push(out)
            }
          },
          writeText: async (text) => {
            window.__copiedPlain.push(text)
          },
        },
      })
    } catch { /* ignore */ }

    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/api/muse/reaction')) {
        const body = JSON.parse(init.body || '{}')
        window.__reactionCalls.push(body)
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }))
      }
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))
    }
  }, messagesBySurface)

  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', (route) => {
    const surfaceId = new URL(route.request().url()).searchParams.get('surfaceId') || 'home'
    return route.fulfill({ json: { messages: messagesBySurface[surfaceId] || [] } })
  })
}

async function runTurn(page, ask, reply) {
  const count = await page.evaluate(() => window.__emTurns.length)
  const input = page.getByTestId('em-input')
  await input.fill(ask)
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(count + 1)
  await page.evaluate(([idx, text]) => {
    const turn = window.__emTurns[idx]
    turn.push({ type: 'content', content: text })
    turn.push({ type: 'done', toolsUsed: [] })
    turn.end()
  }, [count, reply])
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
}

test('UX-40: NotesPane MoreMenu stays inside pane at 420px, closes on toolbar click and Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.removeItem('a6:notes-pane')
    localStorage.removeItem('a6:notes-pane-width')
    localStorage.setItem('a6:muse-open', 'false')
    localStorage.setItem('a6:nav-sheet', 'false')
  })

  const created = await (await page.request.post('/api/canvas/create', { data: { title: 'UX-40 Notes' } })).json()
  await page.goto(`/project/${created.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.getByTestId('notes-toggle').click()
  const pane = page.getByTestId('notes-pane')
  await expect(pane).toBeVisible()
  await expect(page.getByTestId('notes-editor')).toBeVisible()
  await expect(page.getByTestId('notes-more')).toBeVisible()

  const paneBox = await pane.boundingBox()
  expect(Math.round(paneBox.width)).toBe(420)

  await page.getByTestId('notes-more').click()
  const menu = pane.locator('.notes-pane__menu')
  await expect(menu).toBeVisible()
  const menuBox = await menu.boundingBox()
  expect(menuBox.x).toBeGreaterThanOrEqual(paneBox.x - 0.5)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width + 0.5)

  // Toolbar buttons call preventDefault() on mousedown; capture-phase pointerdown must still dismiss MoreMenu.
  await page.getByTestId('notes-tool-font').click()
  await expect(menu).toHaveCount(0)

  // Escape closes only MoreMenu, restores focus to notes-more, and leaves Sidebar and Em open.
  await openNav(page)
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  await expect(page.getByTestId('em-panel')).toBeVisible()
  await page.getByTestId('notes-more').click()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(page.getByTestId('notes-more')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('notes-more')).toBeFocused()
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  await expect(page.getByTestId('em-panel')).toBeVisible()
})

test('UX-41: 1040x800 3-pane layout keeps Em Send button inside viewport and captures 2x proof', async ({ page }) => {
  await page.setViewportSize({ width: 1040, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:sidebar-width', '400')
    localStorage.removeItem('a6:notes-pane')
    localStorage.removeItem('a6:notes-pane-width')
    localStorage.setItem('a6:muse-open', 'true')
    localStorage.setItem('a6:nav-sheet', 'true')
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route((url) => url.pathname === '/api/muse/surface-conversation', (route) => route.fulfill({ json: { messages: [] } }))

  const created = await (await page.request.post('/api/canvas/create', { data: { title: 'UX-41 Three Pane' } })).json()
  await page.goto(`/project/${created.id}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('notes-toggle').click()

  const pane = page.getByTestId('notes-pane')
  const emPanel = page.getByTestId('em-panel')
  const sendButton = page.getByTestId('em-send-button')
  await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
  await expect(pane).toBeVisible()
  await expect(emPanel).toBeVisible()
  await expect(page.getByTestId('notes-more')).toBeVisible()

  const emBox = await emPanel.boundingBox()
  const sendBox = await sendButton.boundingBox()
  expect(emBox.x + emBox.width).toBeLessThanOrEqual(1040.5)
  expect(sendBox.x + sendBox.width).toBeLessThanOrEqual(1040.5)
  expect(sendBox.width).toBeGreaterThanOrEqual(20)

  // Em header identity must not collide with the floating top-right AppChrome actions.
  const identityBox = await emPanel.locator('.em-header__identity').boundingBox()
  const chromeActionsBox = await page.locator('.app-chrome__actions').boundingBox()
  const overlapsHeader = identityBox.x < chromeActionsBox.x + chromeActionsBox.width
    && identityBox.x + identityBox.width > chromeActionsBox.x
    && identityBox.y < chromeActionsBox.y + chromeActionsBox.height
    && identityBox.y + identityBox.height > chromeActionsBox.y
  expect(overlapsHeader).toBe(false)

  // Empty composer placeholder must stay single-line with no vertical clipping.
  const inputMetrics = await page.getByTestId('em-input').evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }))
  expect(inputMetrics.scrollHeight).toBeLessThanOrEqual(inputMetrics.clientHeight + 1)

  await page.getByTestId('notes-more').click()
  const menu = pane.locator('.notes-pane__menu')
  await expect(menu).toBeVisible()
  const paneBox = await pane.boundingBox()
  const menuBox = await menu.boundingBox()
  expect(menuBox.x).toBeGreaterThanOrEqual(paneBox.x - 0.5)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width + 0.5)

  await page.screenshot({ path: proofPath('ux-notes-more-and-3pane-after.png') })
})

test('UX-29 & UX-42: rich HTML copy, ReactionTray downward flip + Escape focus, downNoteAt reset, and floating markdown', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await scriptEm(page, {
    messagesBySurface: {
      'canvas-bench': [
        { role: 'user', content: 'Line one\n- stay raw' },
        { role: 'assistant', content: '**Bold** reply:\n- alpha\n- beta' },
      ],
    },
  })

  const other = await (await page.request.post('/api/canvas/create', { data: { title: 'UX-42 Other Board' } })).json()
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toBeEnabled()

  // Turn 1: markdown reply for rich HTML copy test.
  await runTurn(page, 'Summarize the plan', '## Summary\n\n- **Bold**\n- *Italic*')
  const firstReply = page.getByTestId('em-message-assistant').first()
  await firstReply.hover()
  await firstReply.getByTestId('em-copy-reply').click()
  await expect.poll(() => page.evaluate(() => window.__copiedRich.length)).toBe(1)
  const copied = await page.evaluate(() => window.__copiedRich[0])
  expect(copied['text/plain']).toBe('## Summary\n\n- **Bold**\n- *Italic*')
  expect(copied['text/html']).toContain('<h2>Summary</h2>')
  expect(copied['text/html']).toContain('<strong>Bold</strong>')
  expect(copied['text/html']).toContain('<li>')

  const firstUser = page.getByTestId('em-message-user').first()
  await firstUser.hover()
  await firstUser.getByTestId('em-copy-reply').click()
  await expect.poll(() => page.evaluate(() => window.__copiedPlain)).toEqual(['Summarize the plan'])

  // Add extra turns so .chat-messages scrolls and an assistant row can sit near the top edge.
  for (let i = 0; i < 6; i += 1) {
    await runTurn(page, `Question ${i}`, `Paragraph one for item ${i}.\n\nParagraph two for item ${i}.\n\nParagraph three for item ${i}.`)
  }

  const headerBox = await page.getByTestId('em-header').boundingBox()
  await expect.poll(() => page.evaluate(() => {
    const scroller = document.querySelector('.chat-messages')
    return scroller.scrollHeight > scroller.clientHeight + 80
  })).toBe(true)

  // Scroll firstReply's action row to sit ~20px below the top of .chat-messages.
  await page.evaluate(() => {
    const scroller = document.querySelector('.chat-messages')
    const row = document.querySelector('[data-testid="em-message-assistant"] [data-testid="em-message-actions"]')
    const delta = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    scroller.scrollTop += delta - 20
  })
  await expect.poll(() => page.evaluate(() => {
    const scroller = document.querySelector('.chat-messages')
    const row = document.querySelector('[data-testid="em-message-assistant"] [data-testid="em-message-actions"]')
    const diff = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    return diff >= 0 && diff < 48
  })).toBe(true)

  // Hover and click directly at the visible React button coordinates so Playwright does not scroll the message back down.
  const reactBtn = firstReply.getByTestId('em-react-open')
  const btnBox = await reactBtn.boundingBox()
  await page.mouse.move(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2)
  await expect(firstReply.getByTestId('em-message-actions')).toHaveCSS('pointer-events', 'auto')
  await page.mouse.click(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2)
  const tray = firstReply.getByTestId('em-reaction-tray')
  await expect(tray).toBeVisible()
  await expect(tray).toHaveClass(/em-reaction-tray--below/)
  const rowBox = await firstReply.getByTestId('em-message-actions').boundingBox()
  const trayBox = await tray.boundingBox()
  expect(trayBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1)
  expect(trayBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1)

  // Escape closes tray, keeps Em panel open, and restores focus to React trigger.
  await page.keyboard.press('Escape')
  await expect(tray).toHaveCount(0)
  await expect(page.getByTestId('em-panel')).toBeVisible()
  await expect(firstReply.getByTestId('em-react-open')).toBeFocused()

  // Down reaction opens optional note; switching board resets downNoteAt.
  await firstReply.hover()
  await firstReply.getByTestId('em-react-open').click()
  await firstReply.getByTestId('em-react-down').click()
  await expect(page.getByTestId('em-down-note')).toBeVisible()

  await openNav(page)
  await page.getByTestId(`sidebar-board-${other.id}`).click()
  await expect(page.getByTestId('em-panel')).toHaveAttribute('data-surface', `project-${other.id}`)
  await expect(page.getByTestId('em-down-note')).toHaveCount(0)

  // Floating Em renders assistant replies as markdown while user messages stay plain text.
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const floatingAssistant = page.getByTestId('em-message-assistant').first()
  await expect(floatingAssistant.locator('.chat-markdown strong')).toHaveText('Bold')
  await expect(floatingAssistant.locator('.chat-markdown li')).toHaveText(['alpha', 'beta'])
  const floatingUser = page.getByTestId('em-message-user').first()
  await expect(floatingUser.locator('.chat-message-text--plain')).toContainText('- stay raw')
  await expect(floatingUser.locator('li')).toHaveCount(0)
})

test('UX-43: Editions overflow Escape keeps Settings open and search keeps focus inside modal', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const health = await page.request.get('/health').then((r) => r.json())
  const vaultRoot = health.vault
  expect(vaultRoot).toBeTruthy()

  const edition = normalizeEdition({
    id: 'pw-ux43-edition',
    name: 'UX-43 Check',
    intent: 'Verify overflow Escape handling.',
    enabled: true,
    schedule: {
      type: 'weekdays',
      time: '06:00',
      timezone: 'America/Los_Angeles',
      daysOfWeek: [1, 2, 3, 4, 5],
      cron: '0 6 * * 1,2,3,4,5',
      human: 'Weekdays at 06:00 America/Los_Angeles',
    },
    specimen: {
      bounds: { w: 400, h: 300 },
      shapes: [{ slotId: 's1', role: 'rewrite', type: 'document', dx: 0, dy: 0, w: 400, h: 300, props: { background: '#F8F7F4' } }],
    },
  })
  const editionFile = join(vaultRoot, 'editions', `${edition.id}.json`)
  await saveEdition(vaultRoot, edition)

  try {
    await page.request.post('/api/muse/keys', { data: { editions: true } })
    await page.goto('/home')
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

    await page.getByTestId('settings-toggle').click()
    const modal = page.getByTestId('settings-modal')
    await expect(modal).toBeVisible()

    await page.getByTestId('settings-nav-editions').click()
    const row = page.getByTestId('settings-edition-item').filter({ hasText: 'UX-43 Check' })
    const more = row.getByTestId('settings-edition-more')
    await more.click()
    await expect(row.locator('.settings-ed__menu')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(row.locator('.settings-ed__menu')).toHaveCount(0)
    await expect(modal).toBeVisible()
    await expect(more).toBeFocused()

    // Clicking a search result moves focus inside settings-modal (never document.body).
    const search = page.getByTestId('settings-search')
    await search.fill('background')
    await page.getByTestId('settings-result-canvas.background').click()
    await expect.poll(() => page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="settings-modal"]')
      return document.activeElement !== document.body && Boolean(dialog?.contains(document.activeElement))
    })).toBe(true)

    // Keyboard ArrowDown -> Enter on search results also keeps focus inside settings-modal.
    await search.fill('ollama')
    await expect(page.getByTestId('settings-result-em.baseUrl')).toBeVisible()
    await search.press('ArrowDown')
    await expect(page.getByTestId('settings-result-em.baseUrl')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('settings-nav-em')).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="settings-modal"]')
      return document.activeElement !== document.body && Boolean(dialog?.contains(document.activeElement))
    })).toBe(true)

    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
  } finally {
    await page.request.post('/api/muse/keys', { data: { editions: false } }).catch(() => {})
    await rm(editionFile, { force: true }).catch(() => {})
  }
})
