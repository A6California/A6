/**
 * Undo and redo stay on the board they were done on (A6-660).
 *
 * You change something on one board, go straight to another (the board
 * switcher, the sidebar, or a day in the calendar, never through Home) and
 * press Undo or Redo. Nothing from the first board may appear on the second,
 * not on screen and not in its file. Undo and redo of what you do on the
 * second board work as always.
 *
 * The spec runs a runtime of its own, so it can read the board files and no
 * other spec's days are in the folder. No model is used.
 */
import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { canvasFile } from '../../src/lib/paths.js'
import { openNav } from './helpers/nav.js'
import { startOwnRuntime } from './helpers/ownRuntime.js'

const PORT = Number(process.env.A6_PORT || 7390) + 51
const UNDO = 'ControlOrMeta+z'
const REDO = 'ControlOrMeta+Shift+z'

let runtime
test.beforeAll(async () => { runtime = await startOwnRuntime(PORT) })
test.afterAll(async () => { await runtime?.remove() })

// ── What is on a board, on screen and in its file ───────────────────────────

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

/** Every shape on the open board, whole, so any change to one shows. */
const shapesOn = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))

const idsOn = async (page) => Object.keys(await shapesOn(page)).sort()

async function shapesInFile({ kind, id }) {
  const text = await readFile(canvasFile(runtime.vault, kind, id), 'utf8').catch(() => null)
  if (text === null) return {}
  const board = JSON.parse(text)
  return board.shapes || board.snapshot?.shapes || {}
}

const expectFileHolds = (board, ids) => expect
  .poll(async () => Object.keys(await shapesInFile(board)).sort(), { timeout: 20_000 }).toEqual([...ids].sort())

// ── What a person does ──────────────────────────────────────────────────────

/** Notes already there: put on the board without an undo step. */
const seedNotes = (page, ids) => page.evaluate((list) => {
  list.forEach((id, i) => window.__canvasStore().addShape({
    id, type: 'note', x: 420 + i * 260, y: 160, w: 200, h: 200, props: { content: `Note ${id}`, variant: 'sticky', color: 'yellow' },
  }))
}, ids)

async function deleteNote(page, id) {
  await page.locator(`.nce-shape[data-id="${id}"]`).click()
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([id])
  await page.keyboard.press('Backspace')
  await expect.poll(() => idsOn(page)).not.toContain(id)
}

/** Draw a frame: one undo step. Returns its id. */
async function drawFrame(page) {
  const before = await idsOn(page)
  await page.keyboard.press('f')
  await page.mouse.move(760, 520)
  await page.mouse.down()
  await page.mouse.move(940, 640, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => idsOn(page)).toHaveLength(before.length + 1)
  return (await idsOn(page)).find((id) => !before.includes(id))
}

/**
 * Go to another board and wait until it is the one on screen. The address
 * changes a moment before the board does, so the board left is marked, and
 * only one without the mark counts.
 */
async function goToBoard(page, url, go) {
  await page.evaluate(() => { document.querySelector('.nce-root').dataset.boardLeft = 'yes' })
  await go()
  await expect(page).toHaveURL(url)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]:not([data-board-left])', { timeout: 30_000 })
}

/** Go there without passing Home, and check the canvas view stayed mounted on the way. */
async function goStraightTo(page, path, go) {
  await page.evaluate(() => { document.querySelector('.nce-view').dataset.sameView = 'yes' })
  await goToBoard(page, new RegExp(`${path}$`), go)
  await expect(page.locator('.nce-view')).toHaveAttribute('data-same-view', 'yes')
}

async function pickInSwitcher(page, title) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('board-switcher-input').fill(title)
  await expect(page.getByTestId('board-switcher-option')).toHaveCount(1)
  await expect(page.getByTestId('board-switcher-option')).toContainText(title)
  await page.keyboard.press('Enter')
}

// ── The checks every case shares ────────────────────────────────────────────

/** Keep every undo notice shown and every save sent, from now on. */
async function watch(page) {
  const saves = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/canvas/save')) saves.push(request.postDataJSON())
  })
  await page.addInitScript(() => {
    window.__undoNotices = []
    window.addEventListener('a6:toast', (event) => {
      if (event.detail?.replaceKey === 'canvas-undo') window.__undoNotices.push(event.detail.title)
    })
  })
  return saves
}

const undoNotices = (page) => page.evaluate(() => window.__undoNotices)
const clearNotices = (page) => page.evaluate(() => { window.__undoNotices.length = 0 })

/**
 * On a board just opened: undo and redo do nothing at all, then undo and redo
 * of something done here work, and the file and a reload agree.
 */
async function expectUndoToBeThisBoardsOwn(page, { board, foreign, saves, key }) {
  const before = await shapesOn(page)
  expect(Object.keys(before)).toEqual(['there'])
  await clearNotices(page)

  // The key that used to bring the other board's content here, then the other one.
  await page.keyboard.press(key)
  expect(await shapesOn(page), 'the other board stays off this one').toEqual(before)
  await page.keyboard.press(key === UNDO ? REDO : UNDO)
  expect(await shapesOn(page), 'the other board stays off this one').toEqual(before)
  // The notice and the save after an undo both start from the same event, so no notice means no save.
  expect(await undoNotices(page)).toEqual([])
  await expect(page.locator('[data-testid^="undo-toast-"]')).toHaveCount(0)

  // Undo and redo of what is done here still work, and stop where this board began.
  const frame = await drawFrame(page)
  const drawn = await shapesOn(page)
  await page.keyboard.press(UNDO)
  expect(await shapesOn(page)).toEqual(before)
  await page.keyboard.press(UNDO)
  expect(await shapesOn(page)).toEqual(before)
  await page.keyboard.press(REDO)
  expect(await shapesOn(page)).toEqual(drawn)
  expect(await undoNotices(page)).toHaveLength(2)

  // The folder holds this board's shapes and no others, before and after a reload.
  await expectFileHolds(board, ['there', frame])
  // (A save sent as the page hides is a beacon, whose body cannot be read here; the file covers it.)
  const sent = saves.filter((save) => save?.canvasId === `${board.kind}-${board.id}`)
  expect(sent.length).toBeGreaterThan(0)
  for (const save of sent) expect(Object.keys(save.snapshot.shapes)).not.toContain(foreign)
  await page.reload()
  await ready(page)
  const reloaded = await shapesOn(page)
  expect(Object.keys(reloaded).sort()).toEqual([frame, 'there'].sort())
  expect(reloaded.there).toEqual(before.there)
}

/** Two saved projects, "from" open. */
async function openTwoProjects(page, [fromTitle, toTitle]) {
  const make = async (title) => {
    const res = await page.request.post(`${runtime.baseUrl}/api/canvas/create`, { data: { title } })
    const { canvasId } = await res.json()
    const id = canvasId.replace(/^project-/, '')
    return { kind: 'project', id, title, path: `/project/${id}` }
  }
  const from = await make(fromTitle)
  const to = await make(toTitle)
  await page.goto(`${runtime.baseUrl}${to.path}`)
  await ready(page)
  await seedNotes(page, ['there'])
  await expectFileHolds(to, ['there'])
  await page.goto(`${runtime.baseUrl}${from.path}`)
  await ready(page)
  return { from, to }
}

/** Two saved days, the first one open. `days` are positions in this month's calendar. */
async function openTwoDays(page, days) {
  const cell = (n) => page.getByTestId('sidebar-calendar').locator('button:not([disabled])').nth(n)
  await page.goto(`${runtime.baseUrl}/home`)
  await ready(page)
  await openNav(page)
  const open = async (n) => {
    const url = new RegExp(`/canvas/\\d{4}-\\d{2}-${String(n + 1).padStart(2, '0')}$`)
    await goToBoard(page, url, () => cell(n).click())
    const path = new URL(page.url()).pathname
    return { kind: 'daily', id: path.split('/').pop(), path, click: () => cell(n).click() }
  }
  const to = await open(days[1])
  await seedNotes(page, ['there'])
  await expectFileHolds(to, ['there'])
  const from = await open(days[0])
  return { from, to }
}

/** Delete a note on `from`, go to `to`, press Undo. */
async function deletedNoteStaysAway(page, saves, { from, to }, go) {
  await seedNotes(page, ['keep', 'gone'])
  await expectFileHolds(from, ['keep', 'gone'])
  await deleteNote(page, 'gone')
  await goStraightTo(page, to.path, go)
  await expectUndoToBeThisBoardsOwn(page, { board: to, foreign: 'gone', saves, key: UNDO })
  await expectFileHolds(from, ['keep'])
}

/** Draw a frame on `from` and undo it, go to `to`, press Redo. */
async function undoneFrameStaysAway(page, saves, { from, to }, go) {
  await seedNotes(page, ['keep'])
  await expectFileHolds(from, ['keep'])
  const frame = await drawFrame(page)
  await page.keyboard.press(UNDO)
  await expect.poll(() => idsOn(page)).toEqual(['keep'])
  await goStraightTo(page, to.path, go)
  await expectUndoToBeThisBoardsOwn(page, { board: to, foreign: frame, saves, key: REDO })
  await expectFileHolds(from, ['keep'])
}

// ── The cases ───────────────────────────────────────────────────────────────

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('A note deleted on one project does not come back on the next when you press Undo there', async ({ page }) => {
  const saves = await watch(page)
  const boards = await openTwoProjects(page, ['Harbour', 'Orchard'])
  await deletedNoteStaysAway(page, saves, boards, () => pickInSwitcher(page, boards.to.title))
})

test('A frame taken back on one project does not appear on the next when you press Redo there', async ({ page }) => {
  const saves = await watch(page)
  const boards = await openTwoProjects(page, ['Kitchen', 'Balcony'])
  await openNav(page)
  await undoneFrameStaysAway(page, saves, boards, () => page.getByTestId(`sidebar-board-${boards.to.id}`).click())
})

test('A note deleted on one day does not come back on another when you press Undo there', async ({ page }) => {
  const saves = await watch(page)
  const days = await openTwoDays(page, [4, 5])
  await deletedNoteStaysAway(page, saves, days, days.to.click)
})

test('A frame taken back on one day does not appear on another when you press Redo there', async ({ page }) => {
  const saves = await watch(page)
  const days = await openTwoDays(page, [11, 12])
  await undoneFrameStaysAway(page, saves, days, days.to.click)
})
