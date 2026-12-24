import { expect, test } from '@playwright/test'

/**
 * Zoom and background pattern are the person's choice for a board. They stay
 * put when you go to another board and come back, when you reload, and in a
 * second window with its own browser storage (another port, the Mac app next
 * to a browser tab).
 */

const goInApp = (page, path) => page.evaluate((p) => {
  window.history.pushState({}, '', p)
  window.dispatchEvent(new PopStateEvent('popstate'))
}, path)

async function openBoard(page, path) {
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await expect(page).toHaveURL(new RegExp(path.replace(/[/-]/g, '\\$&')))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  return page.locator('.nce-root')
}

async function cycleGridTo(page, root, mode) {
  await root.focus()
  for (let i = 0; i < 6; i++) {
    const current = await root.getAttribute('data-a6-grid-mode')
    if (current === mode) return
    await page.keyboard.press('Shift+G')
    await expect(root).not.toHaveAttribute('data-a6-grid-mode', current, { timeout: 5000 })
  }
  await expect(root).toHaveAttribute('data-a6-grid-mode', mode)
}

const cameraOf = (page) => page.evaluate(() => window.__canvasStore().camera)

async function expectView(page, root, { mode, z, x }) {
  await expect(root).toHaveAttribute('data-a6-grid-mode', mode)
  await expect.poll(async () => (await cameraOf(page)).z, { timeout: 5000 }).toBeCloseTo(z, 3)
  expect((await cameraOf(page)).x).toBeCloseTo(x, 1)
}

test('zoom and pattern stay on the board after leaving, reloading and a second window', async ({ page, browser }) => {
  const slug = `view-persist-${Date.now()}`
  const board = `/project/${slug}`
  await page.goto(board)
  let root = await openBoard(page, board)

  // A board with a card, so it exists in the vault like a real one.
  await page.evaluate(() => {
    window.__canvasStore().addShape({ type: 'note', x: 100, y: 100, w: 200, h: 200, props: { text: 'keep my view' } })
  })
  await cycleGridTo(page, root, 'dots')
  await page.evaluate(() => window.__canvasStore().setCamera({ x: -140, y: -60, z: 1.75 }))
  // Let the debounced saves land, as a person would before switching boards.
  await page.waitForTimeout(1500)

  await goInApp(page, '/home')
  await openBoard(page, '/home')
  await goInApp(page, board)
  root = await openBoard(page, board)
  await expectView(page, root, { mode: 'dots', z: 1.75, x: -140 })

  await page.reload()
  root = await openBoard(page, board)
  await expectView(page, root, { mode: 'dots', z: 1.75, x: -140 })

  // Fresh browser storage, same runtime: what the Mac app or another port sees.
  const other = await browser.newContext()
  const second = await other.newPage()
  await second.goto(board)
  const secondRoot = await openBoard(second, board)
  await expectView(second, secondRoot, { mode: 'dots', z: 1.75, x: -140 })
  await other.close()
})

test('an empty board keeps its zoom and pattern too', async ({ page, browser }) => {
  const day = '2031-03-04'
  const board = `/canvas/${day}`
  await page.goto(board)
  let root = await openBoard(page, board)
  await cycleGridTo(page, root, 'pages')
  await page.evaluate(() => window.__canvasStore().setCamera({ x: 30, y: 10, z: 0.5 }))
  await page.waitForTimeout(1500)

  await page.reload()
  root = await openBoard(page, board)
  await expectView(page, root, { mode: 'pages', z: 0.5, x: 30 })

  const other = await browser.newContext()
  const second = await other.newPage()
  await second.goto(board)
  await expectView(second, await openBoard(second, board), { mode: 'pages', z: 0.5, x: 30 })
  await other.close()
})

test('a new board starts with the pattern you chose last', async ({ page }) => {
  await page.goto('/canvas/2031-05-01')
  let root = await openBoard(page, '/canvas/2031-05-01')
  await cycleGridTo(page, root, 'off')
  await cycleGridTo(page, root, 'page')

  await goInApp(page, '/canvas/2031-05-02')
  root = await openBoard(page, '/canvas/2031-05-02')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'page')

  // A board with its own choice keeps it.
  await cycleGridTo(page, root, 'dots')
  await goInApp(page, '/canvas/2031-05-01')
  root = await openBoard(page, '/canvas/2031-05-01')
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'page')
})

// Espen, 2026-12-07 (came back more than once): the last pick is sticky for NEW
// boards only. A board that is already there keeps the pattern it showed, even
// though nobody ever picked one on it.
test('picking a pattern on one board does not repaint a board that is already there', async ({ page }) => {
  const older = `/project/older-${Date.now()}`
  await page.goto(older)
  let root = await openBoard(page, older)
  await page.evaluate(() => {
    window.__canvasStore().addShape({ type: 'note', x: 100, y: 100, w: 200, h: 200, props: { text: 'made earlier' } })
  })
  await page.waitForTimeout(1500)
  const shown = await root.getAttribute('data-a6-grid-mode')
  const pick = shown === 'dots' ? 'pages' : 'dots'

  const other = `/project/other-${Date.now()}`
  await goInApp(page, other)
  root = await openBoard(page, other)
  await cycleGridTo(page, root, pick)
  await page.waitForTimeout(500)

  await goInApp(page, older)
  root = await openBoard(page, older)
  await expect(root).toHaveAttribute('data-a6-grid-mode', shown)
  await page.reload()
  root = await openBoard(page, older)
  await expect(root).toHaveAttribute('data-a6-grid-mode', shown)

  // A board made after the pick starts with it.
  const fresh = `/project/fresh-${Date.now()}`
  await goInApp(page, fresh)
  root = await openBoard(page, fresh)
  await expect(root).toHaveAttribute('data-a6-grid-mode', pick)
})
