import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'
import { removeDreamNote, writeDreamNote } from '../../src/vault/dream-notes.js'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'

async function createBoard(request, title) {
  const made = await (await request.post('/api/canvas/create', { data: { title } })).json()
  const shapes = {
    'desk-note': { id: 'desk-note', type: 'note', x: 0, y: 0, w: 220, h: 180, props: { content: 'Less, but better', color: 'yellow' } },
  }
  await request.post('/api/canvas/save', {
    data: { canvasId: `project-${made.id}`, baseUpdatedAt: made.rev, snapshot: { version: 2, shapes, pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }, currentPageId: 'page-1' } },
  })
  return made
}

// The shared test vault may hold fewer than three boards; these tests are about the returning Desk.
async function settled(page) {
  await page.addInitScript(() => localStorage.setItem('a6:desk-settled', '1'))
}

// The real /api/home with a few fields set, so each state is the same on every run.
async function homeAs(page, patch) {
  await page.route(/\/api\/home\?/, async (route) => {
    const real = await (await route.fetch()).json()
    const days = real.days.map((day) => ({ ...day, hasBoard: false, shapes: undefined, note: null }))
    await route.fulfill({ json: { ...real, days, summary: null, ...patch } })
  })
}

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }) })

test.describe('Home desk', () => {
  test.beforeEach(async ({ page }) => { await settled(page) })

  test('lands on Home with boards as pictures and the week', async ({ page, request }) => {
    const board = await createBoard(request, 'Desk proof board')
    await page.goto('/')
    const desk = page.getByTestId('home-desk')
    await expect(desk).toBeVisible()
    await expect(page.getByTestId('canvas-place')).toHaveText('Home')
    // Notes and Em belong to boards; the Desk has neither control.
    await expect(page.getByTestId('notes-toggle')).toHaveCount(0)
    await expect(page.getByTestId('em-toggle')).toHaveCount(0)

    const card = page.getByTestId(`desk-board-project-${board.id}`)
    await expect(card).toContainText('Desk proof board')
    await expect(card.locator('svg')).toHaveCount(1)
    await expect(desk.locator('.desk-week .desk-day')).toHaveCount(7)
    await expect(desk.locator('.desk-day--today')).toContainText('Today')

    await openNav(page)
    await expect(page.getByTestId('sidebar-desk')).toHaveAttribute('aria-current', 'page')

    await card.click()
    await expect(page).toHaveURL(new RegExp(`/project/${board.id}$`))
  })

  test('slash finds a board by what is on it, and Enter opens it', async ({ page, request }) => {
    const board = await createBoard(request, 'Search proof board')
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await page.keyboard.press('/')
    await expect(page.getByTestId('desk-search')).toBeFocused()
    await page.keyboard.type('less but')
    await expect(page.getByTestId(`desk-board-project-${board.id}`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('desk-search')).toHaveValue('')
    await page.getByTestId('desk-search').fill('search proof')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/project/${board.id}$`))
  })

  test('a board past the newest 24 shows its words, not a blank frame', async ({ page, request }) => {
    const old = await createBoard(request, 'Old text board')
    for (let i = 0; i < 24; i += 1) await createBoard(request, `Newer board ${i}`)
    await page.goto('/')
    const card = page.getByTestId(`desk-board-project-${old.id}`)
    await expect(card.getByTestId('desk-card-lines')).toHaveText('Less, but better')
    await expect(card.locator('svg')).toHaveCount(0)
  })

  test('the summary greets by name and links what Em finished and the boards it names', async ({ page, request }) => {
    const title = `Offsite ${Date.now().toString(36)}`
    const board = await createBoard(request, title)
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000)
    const key = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
    await writeDreamNote(VAULT, key, {
      meta: { day: key },
      body: `# Day\n\n## What you worked on\n- planned the ${title} agenda\n\n## Open threads / follow-ups\n- book the cabin for ${title}\n- call Ida about dates\n`,
    }, { replace: true })
    await request.post('/api/profile', { data: { name: 'Espen Haugen' } })
    await page.route((url) => url.pathname === '/api/muse/jobs/ready', (route) => route.fulfill({
      json: { boards: [{ surfaceId: `project-${board.id}`, title, href: `/project/${board.id}`, count: 1, jobs: [{ jobId: 'j1', title: 'Cabin options near Tromsø' }] }], reminder: null },
    }))
    try {
      await page.goto('/')
      await expect(page.getByTestId('desk-greeting')).toHaveText(/^Good (night|morning|afternoon|evening), Espen$/)
      const summary = page.getByTestId('desk-summary')
      await expect(summary).toContainText(`Planned the ${title} agenda.`)
      await expect(page.getByTestId('desk-summary-runs')).toHaveText(`Em finished Cabin options near Tromsø on ${title}.`)
      await expect(summary.getByRole('listitem').nth(1)).toHaveText('call Ida about dates')
      await expect(summary.getByRole('listitem').nth(1).getByRole('link')).toHaveCount(0)
      await summary.getByRole('listitem').first().getByRole('link', { name: title }).click()
      await expect(page).toHaveURL(new RegExp(`/project/${board.id}$`))
      await page.goBack()
      await page.getByRole('link', { name: 'Cabin options near Tromsø' }).click()
      await expect(page).toHaveURL(new RegExp(`/project/${board.id}$`))
    } finally {
      await request.post('/api/profile', { data: { name: '' } })
      await removeDreamNote(VAULT, key)
    }
  })

  test('without a name the greeting is plain', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('desk-greeting')).toHaveText(/^Good (night|morning|afternoon|evening)$/)
  })

  test('an empty Inbox is not shown; one with something on it is, and it archives', async ({ page, request }) => {
    // The Inbox file may hold work from earlier specs: empty it first. The save needs the
    // current version, or the server refuses it as stale and the old work stays.
    const before = await (await request.get('/api/canvas/load?canvasId=home')).json()
    const emptied = await request.post('/api/canvas/save', { data: { canvasId: 'home', baseUpdatedAt: before.updatedAt, snapshot: { version: 2, shapes: {}, pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }, currentPageId: 'page-1' } } })
    expect(emptied.ok()).toBe(true)
    await page.goto('/')
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await expect(page.getByTestId('desk-board-home')).toHaveCount(0)
    await openNav(page)
    await expect(page.getByTestId('sidebar-home')).toHaveCount(0)

    // An old link still opens it, and it keeps a row while open.
    await page.goto('/home')
    await page.waitForSelector('.nce-root', { timeout: 20_000 })
    await expect(page.getByTestId('canvas-place')).toHaveText('Inbox')
    await openNav(page)
    await expect(page.getByTestId('sidebar-home')).toContainText('Inbox')

    const loaded = await (await request.get('/api/canvas/load?canvasId=home')).json()
    const note = { id: 'inbox-proof', type: 'note', x: 0, y: 0, w: 200, h: 160, props: { content: 'Pricing scan', color: 'yellow' } }
    await request.post('/api/canvas/save', { data: { canvasId: 'home', baseUpdatedAt: loaded.updatedAt, snapshot: { ...loaded.snapshot, shapes: { [note.id]: note } } } })
    await page.goto('/')
    await expect(page.getByTestId('desk-board-home')).toContainText('Inbox')
    await openNav(page)
    await page.getByTestId('sidebar-home').hover()
    await page.getByTestId('sidebar-board-archive-home').click()
    await expect(page.getByTestId('sidebar-home')).toHaveCount(0)
    await request.post('/api/canvas/patch', { data: { canvasId: 'home', archived: false } })
  })
})

test.describe('Desk first run', () => {
  test('no key: a welcome with three doors, no week strip, and Meet Em connects in Em’s panel', async ({ page, request }) => {
    const welcome = await createBoard(request, 'Welcome proof board')
    await homeAs(page, { firstRun: true, started: 1, firstRunBoards: 3, muse: 'needs-key', welcomeHref: welcome.href })
    await page.goto('/')
    const card = page.getByTestId('desk-welcome')
    await expect(card).toContainText('Welcome to A6')
    await expect(page.getByTestId('desk-welcome-count')).toHaveText('Your Desk fills in as you make boards. 1 of 3 so far.')
    await expect(page.getByTestId('desk-door-today')).toBeVisible()
    await expect(page.getByTestId('desk-door-em')).toHaveText('Meet Em')
    await expect(page.getByTestId('desk-tip')).toHaveCount(0)
    await expect(page.locator('.desk-week')).toHaveCount(0)
    await expect(page.getByText('Each night Em writes')).toHaveCount(0)

    // Meet Em opens the Welcome board with Em's panel, where Em is connected.
    await page.getByTestId('desk-door-em').click()
    await expect(page).toHaveURL(new RegExp(`${welcome.href}$`))
    await expect(page.getByTestId('em-connect-chatgpt')).toBeVisible()
    await expect(page.getByTestId('settings-modal')).toHaveCount(0)
  })

  test('with a key: Meet Em opens the Welcome board', async ({ page, request }) => {
    const welcome = await createBoard(request, 'Meet Em proof board')
    await homeAs(page, { firstRun: true, started: 0, firstRunBoards: 3, muse: 'ready', welcomeHref: welcome.href })
    await page.goto('/')
    await expect(page.getByTestId('desk-door-key')).toHaveCount(0)
    await page.getByTestId('desk-door-em').click()
    await expect(page).toHaveURL(new RegExp(`${welcome.href}$`))
  })

  test('Hide welcome settles the Desk for good', async ({ page }) => {
    await homeAs(page, { firstRun: true, started: 0, firstRunBoards: 3, muse: 'needs-key', welcomeHref: null })
    await page.goto('/')
    await expect(page.getByTestId('desk-door-welcome')).toHaveCount(0)
    await page.getByTestId('desk-welcome-hide').click()
    await expect(page.getByTestId('desk-welcome')).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('home-desk')).toBeVisible()
    await expect(page.getByTestId('desk-welcome')).toHaveCount(0)
  })
})

test.describe('Desk without a key', () => {
  test.beforeEach(async ({ page }) => { await settled(page) })

  test('promises no nightly note and offers Settings', async ({ page }) => {
    await homeAs(page, { firstRun: false, muse: 'needs-key' })
    await page.goto('/')
    const note = page.getByTestId('desk-summary-no-key')
    await expect(note).toContainText('once you add a model key')
    await expect(page.getByText('Each night Em writes')).toHaveCount(0)
    await expect(page.getByText('Em’s note for each day')).toHaveCount(0)
    await expect(page.locator('.desk-week .desk-day')).toHaveCount(7)
    await page.getByTestId('desk-add-key').click()
    await expect(page.getByTestId('settings-modal')).toBeVisible()
    // Lands on Settings › Em, where Em is connected, not on General.
    await expect(page.getByTestId('settings-em-connect')).toBeVisible()
  })

  test('with a key, the nightly note copy is true and stays', async ({ page }) => {
    await homeAs(page, { firstRun: false, muse: 'ready' })
    await page.goto('/')
    await expect(page.getByTestId('desk-summary-empty')).toContainText('Each night Em writes')
    await expect(page.getByText('Em’s note for each day')).toBeVisible()
  })
})
