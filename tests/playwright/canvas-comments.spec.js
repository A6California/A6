import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Comment pins: a Comment tool click (C) on the canvas drops a
 * comment for Em at that spot. The conversation lives in an on-board reply card
 * next to the pin while the Em sidebar stays the board chat, with one-click
 * "Open in sidebar" for long threads, easy close (Esc, empty canvas click,
 * Resolve), and drag-to-move with shape re-attach and Cmd+Z undo.
 *
 * The Em stream is scripted in the page; pins go to the real runtime and vault.
 */

async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      const turn = {
        body: JSON.parse(init.body || '{}'),
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      }
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
}

const push = (page, index, event) => page.evaluate(([i, e]) => window.__emTurns[i].push(e), [index, event])
const end = (page, index) => page.evaluate((i) => window.__emTurns[i].end(), index)
const turnCount = (page) => page.evaluate(() => window.__emTurns.length)
const turnBody = (page, index) => page.evaluate((i) => window.__emTurns[i].body, index)
const shapeCount = (page) => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)

async function reply(page, index, text) {
  await push(page, index, { type: 'content', content: text })
  await push(page, index, { type: 'done', toolsUsed: [], conversationPersisted: true })
  await end(page, index)
}

async function seed(page) {
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const add = (id, content, x, y, color) => store.addShape({
      id, type: 'note', x, y, w: 220, h: 150,
      props: { variant: 'sticky', color, content, fontSize: 20 },
    })
    add('cp-budget', 'Budget', 120, 140, 'yellow')
    add('cp-flights', 'Flights', 380, 140, 'blue')
    add('cp-hotel', 'Hotel', 120, 330, 'green')
    add('cp-copy-me', 'Copy me', 640, 330, 'pink')
  })
}

async function centerOf(page, id) {
  const box = await page.locator(`[data-id="${id}"]`).first().boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** A click with the Comment tool (C), then back to the pointer. */
async function commentClick(page, point) {
  await page.evaluate(() => window.__canvasStore().setCurrentTool('comment'))
  await page.mouse.click(point.x, point.y)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('select'))
}

async function dragMouse(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  await page.mouse.up()
}

function uniqueBoard(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

test('A Comment tool click opens an on-board reply card, keeps sidebar on board chat, supports Open in sidebar and easy close', async ({ page }) => {
  await scriptEm(page)
  const board = uniqueBoard('comments')
  await page.goto(`/project/${board}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await seed(page)
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()

  // The board's main chat, before any comment.
  await input.fill('hello board')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await reply(page, 0, 'Main chat reply.')
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Main chat reply.')

  // 1. A Comment tool click on a note opens the composer; no shape is added (no duplicate).
  const shapesBefore = await shapeCount(page)
  const budget = await centerOf(page, 'cp-budget')
  await commentClick(page, budget)
  const composer = page.getByTestId('comment-composer')
  await expect(composer).toBeVisible()
  await expect(page.getByTestId('comment-composer-on')).toHaveText('On “Budget”')
  await expect(page.getByTestId('comment-composer-input')).toBeFocused()
  expect(await shapeCount(page)).toBe(shapesBefore)
  await page.getByTestId('comment-composer-input').fill('Is this budget too low for the trip?')
  await page.locator('.nce-root').screenshot({ path: proofPath('comment-composer.png') })

  // 2. Enter: the pin appears and its on-board reply card opens; sidebar stays on the board chat!
  await page.getByTestId('comment-composer-input').press('Enter')
  await expect(composer).toHaveCount(0)
  const pins = page.getByTestId('comment-pin')
  const card = page.getByTestId('comment-card')
  await expect(pins).toHaveCount(1)
  await expect(pins.first()).toHaveAttribute('data-active', 'true')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('comment-card-title')).toHaveText('01/Budget')
  // Em sidebar stayed untouched on the main board chat.
  await expect(page.getByTestId('em-pin-thread')).toHaveCount(0)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Main chat reply.')

  await expect.poll(() => turnCount(page)).toBe(2)
  const pinId = await pins.first().getAttribute('data-pin-id')
  const sent = await turnBody(page, 1)
  expect(sent.userMessage).toBe('Is this budget too low for the trip?')
  expect(sent.surfaceId).toBe(`project-${board}`)
  expect(sent.threadId).toBe(`pin:${pinId}`)
  expect(sent.comment).toMatchObject({ pinId, shapeId: 'cp-budget', glance: true })
  expect(Number.isFinite(sent.comment.x) && Number.isFinite(sent.comment.y)).toBe(true)
  expect(sent.chatHistory).toEqual([])

  // 3. The streamed reply shows in the on-board card.
  await reply(page, 1, 'For five days it looks tight: flights alone take most of it.')
  await expect(page.getByTestId('comment-card-message-assistant').last()).toContainText('flights alone take most of it')
  await expect(page.getByTestId('comment-card-message-user')).toHaveCount(1)
  await expect(page.getByTestId('comment-pin-unread')).toHaveCount(0)
  await page.screenshot({ path: proofPath('comment-card.png') })

  // 4. Follow-up from the card; pressing Esc while Em is still replying closes the card immediately.
  const cardInput = page.getByTestId('comment-card-input')
  await cardInput.fill('What would you cut?')
  await cardInput.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(3)
  expect((await turnBody(page, 2)).chatHistory).toHaveLength(2)
  expect((await turnBody(page, 2)).comment.glance).toBe(false)
  await cardInput.press('Escape')
  await expect(card).toHaveCount(0)
  // Sidebar remained open on board chat (Esc closed the card, not the sidebar).
  await expect(page.getByTestId('em-panel')).toBeVisible()
  await expect(page.getByTestId('em-pin-thread')).toHaveCount(0)
  await reply(page, 2, 'Drop the second hotel night.')

  // Main chat is still untouched; the closed pin shows an unread dot.
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(1)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Main chat reply.')
  await expect(page.getByTestId('em-panel')).not.toContainText('budget too low')
  await expect(page.getByTestId('comment-pin-unread')).toHaveCount(1)

  // Esc on a new composer leaves no pin behind (a click on empty canvas).
  const flights = await centerOf(page, 'cp-flights')
  await commentClick(page, { x: flights.x + 260, y: flights.y + 40 })
  await expect(composer).toBeVisible()
  await expect(page.getByTestId('comment-composer-on')).toHaveCount(0)
  await page.getByTestId('comment-composer-input').press('Escape')
  await expect(composer).toHaveCount(0)
  await expect(pins).toHaveCount(1)

  // The pin follows its note when the note moves.
  const pinBefore = await pins.first().boundingBox()
  await page.evaluate(() => window.__canvasStore().updateShape('cp-budget', { x: 170, y: 170 }))
  await expect.poll(async () => Math.round((await pins.first().boundingBox()).x - pinBefore.x)).toBeGreaterThan(40)
  await page.evaluate(() => window.__canvasStore().updateShape('cp-budget', { x: 120, y: 140 }))

  // Hover shows the first line when the card is closed.
  await pins.first().hover()
  await expect(pins.first().locator('.nce-comment-pin__card')).toBeVisible()
  await expect(pins.first().locator('.nce-comment-pin__card')).toHaveText('Is this budget too low for the trip?')
  await page.locator('.nce-root').screenshot({ path: proofPath('comment-pins.png') })

  // 5. Clicking the pin reopens its on-board card with both exchanges; unread dot clears.
  await pins.first().click()
  await expect(card).toBeVisible()
  await expect(page.getByTestId('comment-card-message-assistant')).toHaveCount(2)
  await expect(page.getByTestId('comment-card-message-assistant').last()).toContainText('Drop the second hotel night.')
  await expect(page.getByTestId('comment-pin-unread')).toHaveCount(0)
  await expect(pins.first()).toHaveAttribute('data-active', 'true')

  // Clicking empty canvas closes the card.
  await page.mouse.click(flights.x + 260, flights.y + 40)
  await expect(card).toHaveCount(0)
  await expect(pins.first()).toHaveAttribute('data-active', 'false')

  // 6. "Open in sidebar" moves the thread to the Em sidebar; Esc / empty canvas returns to board chat.
  await pins.first().click()
  await expect(card).toBeVisible()
  await page.getByTestId('comment-card-open-sidebar').click()
  await expect(card).toHaveCount(0)
  await expect(page.getByTestId('em-pin-thread-title')).toHaveText('Comment on “Budget”')
  await expect(page.getByTestId('em-message-assistant')).toHaveCount(2)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Drop the second hotel night.')
  await expect(input).toHaveAttribute('placeholder', 'Reply to comment on “Budget”…')
  await page.screenshot({ path: proofPath('comment-thread.png') })

  // Esc returns sidebar to board chat without closing the sidebar.
  await input.focus()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('em-pin-thread')).toHaveCount(0)
  await expect(page.getByTestId('em-panel')).toBeVisible()
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Main chat reply.')

  // Reopen in sidebar, then click empty canvas → returns to board chat too.
  await pins.first().click()
  await page.getByTestId('comment-card-open-sidebar').click()
  await expect(page.getByTestId('em-pin-thread')).toBeVisible()
  await page.mouse.click(flights.x + 260, flights.y + 40)
  await expect(page.getByTestId('em-pin-thread')).toHaveCount(0)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Main chat reply.')

  // 7. Resolve from the card: closes the card and hides the pin unless "Show resolved" is on.
  await pins.first().click()
  await expect(card).toBeVisible()
  await page.getByTestId('comment-card-resolve').click()
  await expect(card).toHaveCount(0)
  await expect(pins).toHaveCount(0)
  const toggle = page.getByTestId('comment-pins-show-resolved')
  await expect(toggle).toHaveText('Show resolved comments (1)')
  await toggle.click()
  await expect(pins).toHaveCount(1)
  await expect(pins.first()).toHaveClass(/is-resolved/)
  await toggle.click()
  await expect(pins).toHaveCount(0)

  // 8. Reload: the pin is still there (vault file), still resolved; Reopen keeps its card open.
  await expect.poll(() => page.evaluate(async (b) => {
    const res = await fetch(`/api/comments?board=project-${b}`)
    return (await res.json()).pins?.[0]?.resolved
  }, board)).toBe(true)
  await page.reload()
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect(page.getByTestId('comment-pins-show-resolved')).toHaveText('Show resolved comments (1)')
  await page.getByTestId('comment-pins-show-resolved').click()
  await expect(pins).toHaveCount(1)
  await pins.first().click()
  await expect(card).toBeVisible()
  await expect(page.getByTestId('comment-card-resolve')).toHaveAttribute('aria-label', 'Reopen')
  await page.getByTestId('comment-card-resolve').click()
  await expect(page.getByTestId('comment-card-resolve')).toHaveAttribute('aria-label', 'Resolve')
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)

  // 9. Alt+drag duplicates the note, and opens no composer.
  const before = await shapeCount(page)
  const copyMe = await centerOf(page, 'cp-copy-me')
  await page.keyboard.down('Alt')
  await page.mouse.move(copyMe.x, copyMe.y)
  await page.mouse.down()
  await page.mouse.move(copyMe.x + 40, copyMe.y + 30, { steps: 4 })
  await page.mouse.move(copyMe.x + 120, copyMe.y + 90, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect.poll(() => shapeCount(page)).toBe(before + 1)
  await expect(composer).toHaveCount(0)
  const copies = await page.evaluate(() => Object.values(window.__canvasStore().shapes)
    .filter((s) => s.props?.content === 'Copy me').map((s) => ({ x: Math.round(s.x), y: Math.round(s.y) })))
  expect(copies).toHaveLength(2)
  expect(copies).toContainEqual({ x: 640, y: 330 })
})

const cursorOf = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.nce-root')).cursor)
const toolOf = (page) => page.evaluate(() => window.__canvasStore().currentTool)

test('Option leaves the pointer alone; the Comment tool on the bar drops pins with a plain click', async ({ page }) => {
  await scriptEm(page)
  const board = uniqueBoard('comment-tool')
  await page.goto(`/project/${board}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await seed(page)
  const root = page.locator('.nce-root')
  await root.focus()

  // Option is for copying now: holding it keeps the normal cursor, and a still Option+click comments nothing.
  expect(await toolOf(page)).toBe('select')
  const plain = await cursorOf(page)
  expect(plain).not.toContain('svg')
  await page.keyboard.down('Alt')
  const shapesAtStart = await shapeCount(page)
  const budget = await centerOf(page, 'cp-budget')
  await page.mouse.move(budget.x, budget.y)
  expect(await cursorOf(page)).toBe(plain)
  await page.mouse.click(budget.x, budget.y)
  await page.keyboard.up('Alt')
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['cp-budget'])
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)
  expect(await shapeCount(page)).toBe(shapesAtStart)

  // Hold the pointer button: Pointer / Hand, with shortcuts. Comment has its own slot.
  const pointerBtn = page.getByTestId('native-toolbar-pointer')
  const btn = await pointerBtn.boundingBox()
  await page.mouse.move(btn.x + btn.width / 2, btn.y + btn.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(650)
  await page.mouse.up()
  const menu = page.getByTestId('native-toolbar-pointer-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitemradio')).toHaveText(['PointerV', 'HandH'])
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  const commentBtn = page.locator('.nce-toolbar button.nce-toolbar__btn[aria-label="Comment"]')
  await expect(commentBtn).toBeVisible()
  const barBox = await page.locator('.nce-toolbar').boundingBox()
  await page.screenshot({
    path: proofPath('comment-tool-slot.png'),
    clip: { x: barBox.x - 20, y: barBox.y - 20, width: barBox.width + 40, height: barBox.height + 40 },
  })
  expect(await toolOf(page)).toBe('select')
  await commentBtn.click()
  expect(await toolOf(page)).toBe('comment')
  await expect(commentBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(pointerBtn).toHaveAttribute('aria-label', 'Pointer')
  await expect.poll(() => cursorOf(page)).toContain('data:image/svg+xml')
  const commentCursor = await cursorOf(page)
  expect(commentCursor).toMatch(/3 21, crosshair$/)

  // The bubble has to show on a note, a shape, and an image — not only empty canvas.
  const cursorAt = (point) => page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return el ? getComputedStyle(el).cursor : ''
  }, point)
  await page.evaluate(() => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC'
    window.__canvasStore().addShape({
      id: 'cp-photo', type: 'image', x: 700, y: 300, w: 200, h: 150,
      props: { src: png, alt: 'Poster', fit: 'cover' },
    })
    window.__canvasStore().addShape({
      id: 'cp-box', type: 'primitive', x: 700, y: 80, w: 140, h: 100,
      props: { geo: 'rectangle', fill: '#7BB3D6', stroke: 'none' },
    })
  })
  for (const id of ['cp-budget', 'cp-box', 'cp-photo']) {
    const at = await centerOf(page, id)
    await page.mouse.move(at.x, at.y)
    await expect.poll(() => cursorAt(at)).toBe(commentCursor)
  }
  const photo = await centerOf(page, 'cp-photo')
  await page.mouse.click(photo.x, photo.y)
  await expect(page.getByTestId('comment-composer')).toBeVisible()
  await expect(page.getByTestId('comment-composer-on')).toHaveText('On “Poster”')
  await page.locator('.nce-root').screenshot({ path: proofPath('comment-on-image.png') })
  await page.getByTestId('comment-composer-input').press('Escape')
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)

  // A plain click on a note drops a pin: composer → Enter → pin + on-board card, anchored on the note.
  const shapesBefore = await shapeCount(page)
  await page.mouse.click(...Object.values(await centerOf(page, 'cp-hotel')))
  await expect(page.getByTestId('comment-composer')).toBeVisible()
  await expect(page.getByTestId('comment-composer-on')).toHaveText('On “Hotel”')
  await page.getByTestId('comment-composer-input').fill('Four nights enough?')
  await page.getByTestId('comment-composer-input').press('Enter')
  await expect(page.getByTestId('comment-pin')).toHaveCount(1)
  await expect(page.getByTestId('comment-card')).toBeVisible()
  await expect(page.getByTestId('comment-card-title')).toHaveText('01/Hotel')
  await expect.poll(() => turnCount(page)).toBe(1)
  expect((await turnBody(page, 0)).comment).toMatchObject({ shapeId: 'cp-hotel', glance: true })
  await reply(page, 0, 'Four nights fits five days if you land early.')
  await expect(page.getByTestId('comment-card-message-assistant').last()).toContainText('Four nights fits five days')
  expect(await shapeCount(page)).toBe(shapesBefore)
  expect(await toolOf(page)).toBe('comment')

  // Esc closes the card while keeping the Comment tool active; clicking the pin reopens its card (no new composer).
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)
  expect(await toolOf(page)).toBe('comment')
  await page.getByTestId('comment-pin').first().click()
  await expect(page.getByTestId('comment-card-title')).toHaveText('01/Hotel')
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)

  // Esc in the composer cancels and keeps the tool; Esc on the canvas returns to the pointer.
  await page.mouse.click(...Object.values(await centerOf(page, 'cp-flights')))
  await expect(page.getByTestId('comment-composer')).toBeVisible()
  await page.getByTestId('comment-composer-input').press('Escape')
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)
  expect(await toolOf(page)).toBe('comment')
  await root.focus()
  await page.keyboard.press('Escape')
  await expect.poll(() => toolOf(page)).toBe('select')

  // Shortcuts: C for Comment, V back to the pointer.
  await page.keyboard.press('c')
  await expect.poll(() => toolOf(page)).toBe('comment')
  await page.keyboard.press('v')
  await expect.poll(() => toolOf(page)).toBe('select')

  // Alt+drag still duplicates; the cursor turns to the drag cursor once the drag starts.
  const before = await shapeCount(page)
  const copyMe = await centerOf(page, 'cp-copy-me')
  await page.keyboard.down('Alt')
  await page.mouse.move(copyMe.x, copyMe.y)
  await page.mouse.down()
  await page.mouse.move(copyMe.x + 60, copyMe.y + 40, { steps: 5 })
  await expect.poll(() => cursorOf(page)).toBe('copy')
  await page.mouse.move(copyMe.x + 120, copyMe.y + 90, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect.poll(() => shapeCount(page)).toBe(before + 1)
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)
})

test('Dragging a comment pin moves it, re-attaches to shapes, detaches on empty canvas, and supports undo/redo', async ({ page }) => {
  await scriptEm(page)
  const board = uniqueBoard('comment-drag')
  await page.goto(`/project/${board}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await seed(page)

  // Drop a pin on Budget and let Em reply, then close the card.
  const budget = await centerOf(page, 'cp-budget')
  await commentClick(page, budget)
  await page.getByTestId('comment-composer-input').fill('Check this number')
  await page.getByTestId('comment-composer-input').press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await reply(page, 0, 'Looks reasonable.')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)

  const pin = page.getByTestId('comment-pin').first()
  const pinCenter = async () => {
    const b = await pin.boundingBox()
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const pinState = () => page.evaluate(() => window.__commentPins().pins[0])

  // 1. A tiny 2px jitter stays within the dead zone: opens the card, does not move the pin.
  const startSpot = await pinState()
  const c0 = await pinCenter()
  await dragMouse(page, c0, { x: c0.x + 2, y: c0.y + 1 }, 2)
  await expect(page.getByTestId('comment-card')).toBeVisible()
  expect((await pinState()).x).toBe(startSpot.x)
  expect((await pinState()).shapeId).toBe('cp-budget')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)

  // 2. Drag the pin from Budget onto Flights → re-attaches to Flights and does not open the card.
  const flights = await centerOf(page, 'cp-flights')
  const c1 = await pinCenter()
  await page.mouse.move(c1.x, c1.y)
  await page.mouse.down()
  await page.mouse.move(flights.x, flights.y, { steps: 10 })
  await expect(page.getByTestId('comment-pin-drag-badge')).toHaveText('Attach to “Flights”')
  await page.locator('.nce-root').screenshot({ path: proofPath('comment-pin-drag.png') })
  await page.mouse.up()

  await expect(page.getByTestId('comment-card')).toHaveCount(0)
  await expect.poll(async () => (await pinState()).shapeId).toBe('cp-flights')
  expect((await pinState()).label).toBe('Flights')

  // Confirm it rides along with Flights when Flights moves.
  const onFlightsBox = await pin.boundingBox()
  await page.evaluate(() => window.__canvasStore().updateShape('cp-flights', { x: 430, y: 140 }))
  await expect.poll(async () => Math.round((await pin.boundingBox()).x - onFlightsBox.x)).toBeGreaterThan(40)
  await page.evaluate(() => window.__canvasStore().updateShape('cp-flights', { x: 380, y: 140 }))
  await expect.poll(async () => Math.abs((await pin.boundingBox()).x - onFlightsBox.x)).toBeLessThan(2)

  // Card header reflects the new shape attachment, and dragging the corner grip resizes the card.
  await pin.click()
  await expect(page.getByTestId('comment-card-title')).toHaveText('01/Flights')
  const cardBeforeResize = await page.getByTestId('comment-card').boundingBox()
  const gripBox = await page.getByTestId('comment-card-resize').boundingBox()
  await dragMouse(
    page,
    { x: gripBox.x + gripBox.width / 2, y: gripBox.y + gripBox.height / 2 },
    { x: gripBox.x + 90, y: gripBox.y + 70 },
    6,
  )
  await expect.poll(async () => Math.round((await page.getByTestId('comment-card').boundingBox()).width - cardBeforeResize.width)).toBeGreaterThan(60)
  await expect.poll(async () => Math.round((await page.getByTestId('comment-card').boundingBox()).height - cardBeforeResize.height)).toBeGreaterThan(40)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('comment-card')).toHaveCount(0)

  // 3. Drag the pin onto empty canvas → detaches from Flights.
  const emptyPoint = { x: flights.x + 280, y: flights.y - 30 }
  await dragMouse(page, await pinCenter(), emptyPoint, 10)
  await expect.poll(async () => (await pinState()).shapeId).toBeNull()

  // Moving Flights no longer moves the detached pin.
  const detachedBox = await pin.boundingBox()
  await page.evaluate(() => window.__canvasStore().updateShape('cp-flights', { x: 460, y: 140 }))
  await expect.poll(async () => Math.abs((await pin.boundingBox()).x - detachedBox.x)).toBeLessThan(2)
  await page.evaluate(() => window.__canvasStore().updateShape('cp-flights', { x: 380, y: 140 }))

  // 4. Undo/redo reverts detach, then reverts move to Flights, then redoes.
  await page.locator('.nce-root').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await pinState()).shapeId).toBe('cp-flights')
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await pinState()).shapeId).toBe('cp-budget')
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(async () => (await pinState()).shapeId).toBe('cp-flights')

  // 5. Reload persists the moved & re-attached pin in the vault.
  await expect.poll(() => page.evaluate(async (b) => {
    const res = await fetch(`/api/comments?board=project-${b}`)
    return (await res.json()).pins?.[0]?.shapeId
  }, board)).toBe('cp-flights')
  await page.reload()
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await expect(page.getByTestId('comment-pin')).toHaveCount(1)
  expect((await pinState()).shapeId).toBe('cp-flights')
})
