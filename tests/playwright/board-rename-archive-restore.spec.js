/**
 * Your places: rename a board, archive it, and bring it back.
 *
 * What you left is what you find. After each step the board's name and the
 * notes on it are the same in three places: in the app (the sidebar and the
 * Desk), in the folder (the board's own file), and in a second browser that
 * remembers nothing, so nothing can come from the window's memory.
 *
 * Every step after the board is made is the one a person takes: a
 * double-click on its row in the sidebar to rename it, the row's Archive
 * button, the sidebar's "Archived" link to the Desk, and the Unarchive button
 * on the board's row.
 */
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openNav } from './helpers/nav.js'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort())

async function addNote(page, id, text, x) {
  await page.evaluate(({ id, text, x }) => {
    window.__canvasStore().addShape({ id, type: 'note', x, y: 120, w: 200, h: 200, props: { content: text, variant: 'sticky', color: 'yellow' } })
  }, { id, text, x })
}

/** The board as its file in the folder has it: name, archived or not, and the words on its notes. */
async function inTheFolder(slug) {
  try {
    const file = JSON.parse(await readFile(join(VAULT, 'canvases', 'projects', `${slug}.json`), 'utf8'))
    const notes = Object.values(file.shapes || {})
      .filter((shape) => shape.type === 'note').map((shape) => shape.props?.content).sort()
    return { title: file.title, archived: Boolean(file.archived), notes }
  } catch {
    return null
  }
}

/** Open a path in a browser that remembers nothing, and hand the page to `look`. */
async function inAFreshBrowser(browser, baseURL, path, look) {
  const context = await browser.newContext({ baseURL })
  try {
    const page = await context.newPage()
    await page.goto(path)
    return await look(page)
  } finally {
    await context.close()
  }
}

/** What a fresh browser finds: the notes on the board, and the board's row in A6's list. */
const whatAFreshBrowserSees = (browser, baseURL, slug) => inAFreshBrowser(browser, baseURL, `/project/${slug}`, async (page) => {
  await ready(page)
  const notes = await notesOn(page)
  const list = await (await page.request.get('/api/canvas/list')).json()
  const row = list.boards.find((board) => board.kind === 'project' && board.id === slug)
  return { title: row?.title, archived: Boolean(row?.archived), notes }
})

const sidebarRow = (page, slug) => page.getByTestId(`sidebar-board-${slug}`)

/** A row's Archive / Unarchive button shows when the pointer is on the row, as it does for a person. */
async function pressArchiveOnItsRow(page, slug) {
  await sidebarRow(page, slug).hover()
  await page.getByTestId(`sidebar-board-archive-${slug}`).click()
}

test('A board you rename, archive and bring back keeps its name and what is on it', async ({ page, browser, baseURL }) => {
  test.setTimeout(150_000)
  const stamp = Date.now().toString(36)
  const firstName = `Kitchen ideas ${stamp}`
  const newName = `Kitchen, final plan ${stamp}`
  const twoNotes = ['Oak worktop', 'Open shelves'].sort()
  const threeNotes = [...twoNotes, 'Brass taps'].sort()

  // A board of its own. Made with a name of its own, so its file name cannot
  // clash with a board another spec makes at the same moment.
  const made = await (await page.request.post('/api/canvas/create', { data: { title: firstName } })).json()
  const slug = made.id
  await page.goto(`/project/${slug}`)
  await ready(page)

  // Two notes, saved the ordinary way.
  await addNote(page, 'k1', 'Oak worktop', 120)
  await addNote(page, 'k2', 'Open shelves', 360)
  await expect.poll(() => inTheFolder(slug), { timeout: 20_000 })
    .toEqual({ title: firstName, archived: false, notes: twoNotes })

  // Rename it: double-click its row in the sidebar, type, Enter.
  await openNav(page)
  await sidebarRow(page, slug).dblclick()
  await page.getByTestId('sidebar-board-title-input').fill(newName)
  await page.keyboard.press('Enter')
  await expect(sidebarRow(page, slug)).toContainText(newName)
  await expect.poll(() => inTheFolder(slug), { timeout: 20_000 })
    .toEqual({ title: newName, archived: false, notes: twoNotes })

  // Keep working on the open board. The next save keeps the new name.
  await addNote(page, 'k3', 'Brass taps', 600)
  await expect.poll(() => inTheFolder(slug), { timeout: 20_000 })
    .toEqual({ title: newName, archived: false, notes: threeNotes })
  expect(await notesOn(page)).toEqual(threeNotes)
  await expect(sidebarRow(page, slug)).toContainText(newName)

  // Archive it from its row. The board leaves for Home and its row leaves the sidebar.
  await pressArchiveOnItsRow(page, slug)
  await expect(page).not.toHaveURL(new RegExp(`/project/${slug}$`))
  await openNav(page)
  await expect(sidebarRow(page, slug)).toHaveCount(0)
  await expect(page.getByTestId('sidebar-archived-link')).toBeVisible()
  await expect.poll(() => inTheFolder(slug), { timeout: 20_000 })
    .toEqual({ title: newName, archived: true, notes: threeNotes })
  expect(await whatAFreshBrowserSees(browser, baseURL, slug))
    .toEqual({ title: newName, archived: true, notes: threeNotes })

  // On the Desk it waits under Archived, by its new name.
  await page.getByTestId('sidebar-archived-link').click()
  await expect(page.getByTestId('desk-show-archived')).toHaveAttribute('aria-pressed', 'true')
  const card = page.getByTestId('desk-archived').getByTestId(`desk-board-project-${slug}`)
  await expect(card).toContainText(newName)

  // Bring it back: open it from the Desk, then Unarchive on its row.
  await card.click()
  await expect(page).toHaveURL(new RegExp(`/project/${slug}$`))
  await ready(page)
  expect(await notesOn(page)).toEqual(threeNotes)
  await openNav(page)
  await pressArchiveOnItsRow(page, slug)
  await expect(page.getByTestId(`sidebar-board-pin-${slug}`)).toBeVisible()
  await expect.poll(() => inTheFolder(slug), { timeout: 20_000 })
    .toEqual({ title: newName, archived: false, notes: threeNotes })

  // Back where it was: listed in the sidebar by its new name, with all three notes,
  // here and in a browser that remembers nothing.
  await page.goto('/home')
  await openNav(page)
  await expect(sidebarRow(page, slug)).toContainText(newName)
  expect(await whatAFreshBrowserSees(browser, baseURL, slug))
    .toEqual({ title: newName, archived: false, notes: threeNotes })
  await inAFreshBrowser(browser, baseURL, '/home', async (fresh) => {
    await openNav(fresh)
    await expect(sidebarRow(fresh, slug)).toContainText(newName)
  })
})
