import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'

/**
 * Recent in the sidebar is the boards you last changed. Opening, looking,
 * selecting, zooming, panning and switching the pattern are not changes, so
 * tapping down the list never re-orders it. A real edit moves its board to the
 * top, and never while the pointer is in the list.
 */

const PAGE = { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }

async function seedBoard(request, title) {
  const made = await (await request.post('/api/canvas/create', { data: { title } })).json()
  const shapes = {
    [`${made.id}-note`]: { id: `${made.id}-note`, type: 'note', x: 0, y: 0, w: 220, h: 180, props: { content: title, color: 'yellow' } },
  }
  const saved = await (await request.post('/api/canvas/save', {
    data: { canvasId: made.canvasId, baseUpdatedAt: made.rev, snapshot: { version: 2, shapes, pages: PAGE, currentPageId: 'page-1' } },
  })).json()
  return { ...made, rev: saved.rev, shapes }
}

/** Our boards in the order the Recent list shows them. */
async function recentOrder(page, ids) {
  const shown = await page.getByTestId('sidebar-boards').locator('[data-board-row]')
    .evaluateAll((rows) => rows.map((row) => row.dataset.boardId))
  return shown.filter((id) => ids.includes(id))
}

/** The real list, narrowed to these boards, so other specs' boards in the shared vault never crowd them out. */
async function onlyThese(page, ids) {
  await page.route('**/api/canvas/list', async (route) => {
    const real = await (await route.fetch()).json()
    await route.fulfill({ json: { ...real, boards: real.boards.filter((board) => ids.includes(board.id) || board.kind === 'home') } })
  })
}

async function waitForBoard(page, id) {
  await expect(page).toHaveURL(new RegExp(`/project/${id}$`))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
}

async function seedFour(request, tag) {
  const boards = []
  for (const name of ['One', 'Two', 'Three', 'Four']) {
    boards.push(await seedBoard(request, `${tag} ${name}`))
    // File times are the edit times; keep them apart.
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  // Newest edit first: Four, Three, Two, One.
  return { boards, ids: boards.map((board) => board.id), expected: boards.map((board) => board.id).reverse() }
}

test('tapping boards in turn, looking around, never re-orders Recent', async ({ page, request }) => {
  const { boards, ids, expected } = await seedFour(request, `Tap ${Date.now()}`)
  await onlyThese(page, ids)
  await page.goto('/')
  await openNav(page)
  await expect.poll(() => recentOrder(page, ids)).toEqual(expected)

  for (const board of [...boards].reverse().concat(boards)) {
    await page.getByTestId(`sidebar-board-${board.id}`).click()
    await waitForBoard(page, board.id)
    // Look around: select the card, zoom, pan, change the pattern. The
    // pattern is not remembered as the default, which another spec owns.
    await page.evaluate((id) => {
      const store = window.__canvasStore()
      store.setSelection([id])
      store.setCamera({ x: -80, y: 40, z: 1.6 })
    }, `${board.id}-note`)
    await request.post('/api/canvas/view', { data: { canvasId: board.canvasId, background: 'dots', remember: false } })
    await expect.poll(() => recentOrder(page, ids)).toEqual(expected)
  }

  // Leave the last board, let every leave-save land, then read the list fresh.
  await page.getByTestId('sidebar-desk').click()
  await page.waitForTimeout(2500)
  await page.reload()
  await openNav(page)
  await expect.poll(() => recentOrder(page, ids)).toEqual(expected)
})

test('a real edit moves its board to the top, after the pointer leaves the list', async ({ page, request }) => {
  const { boards, ids, expected } = await seedFour(request, `Edit ${Date.now()}`)
  const oldest = boards[0]
  await onlyThese(page, ids)
  await page.goto('/')
  await openNav(page)
  await expect.poll(() => recentOrder(page, ids)).toEqual(expected)

  const editedAt = async () => (await (await request.get('/api/canvas/list')).json()).boards.find((b) => b.id === oldest.id).editedAt
  const before = await editedAt()
  await page.getByTestId(`sidebar-board-${oldest.id}`).click()
  await waitForBoard(page, oldest.id)
  await page.mouse.move(900, 400)
  await page.evaluate(() => {
    window.__canvasStore().addShape({ type: 'note', x: 300, y: 0, w: 220, h: 180, props: { content: 'a real change', color: 'blue' } })
  })
  await expect.poll(editedAt, { timeout: 15_000 }).toBeGreaterThan(before)

  // Tap the next board: the list refreshes, but the rows hold still under the pointer.
  await page.getByTestId(`sidebar-board-${boards[1].id}`).click()
  await waitForBoard(page, boards[1].id)
  await page.waitForTimeout(500)
  expect(await recentOrder(page, ids)).toEqual(expected)

  // Pointer leaves the list: the edited board moves to the top.
  await page.mouse.move(900, 400)
  await expect.poll(() => recentOrder(page, ids)).toEqual([oldest.id, ...expected.filter((id) => id !== oldest.id)])
})
