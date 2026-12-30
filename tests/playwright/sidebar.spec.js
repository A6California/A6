import { expect, test } from '@playwright/test'
import { openNav } from './helpers/nav.js'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** A /api/canvas/list body: `count` boards edited one hour apart, made in the reverse order. */
function listBody({ count = 300, pins = 0, archived = 0, extra = [] } = {}) {
  const now = Date.now()
  const boards = Array.from({ length: count }, (_, i) => ({
    id: `b${i}`,
    kind: 'project',
    title: `Board ${i}`,
    canvasId: `project-b${i}`,
    href: `/project/b${i}`,
    starred: i >= count - pins,
    archived: i >= 1 && i <= archived,
    createdAt: now - (count - i) * DAY,
    editedAt: now - (i + 1) * 60 * MINUTE,
  }))
  boards.push({ id: 'home', kind: 'home', title: 'Inbox', canvasId: 'home', href: '/home', starred: false, archived: false, editedAt: now - 400 * DAY })
  return { boards: [...boards, ...extra], canvases: [] }
}

async function mockList(page, body) {
  await page.route('**/api/canvas/list', (route) => route.fulfill({ json: body }))
}

test.describe('sidebar jump list', () => {
  test('300 boards: fixed actions, labeled Pinned and Recent, capped lists, See all', async ({ page }) => {
    await mockList(page, listBody({ count: 300, pins: 12, archived: 30 }))
    await page.goto('/')
    await openNav(page)
    const nav = page.getByTestId('persistent-sidebar')

    await expect(page.getByTestId('sidebar-top').locator('button')).toHaveText([/New board/, /Search/, /Home/])
    await expect(page.getByTestId('sidebar-desk')).toHaveAttribute('aria-current', 'page')
    await expect(nav.getByRole('heading', { name: 'Pinned', exact: true })).toBeVisible()
    await expect(nav.getByRole('heading', { name: 'Recent', exact: true })).toBeVisible()

    // Recent is the newest edits, not the newest made: Board 0 was made first and edited last.
    const recent = page.getByTestId('sidebar-boards').locator('[data-board-row]')
    await expect(recent).toHaveCount(10)
    await expect(recent.first()).toContainText('Board 0')
    await expect(recent.first().getByTestId('sidebar-board-time')).toHaveText('1h')
    await expect(page.getByTestId('sidebar-boards')).not.toContainText('Board 299')

    // Five pins, then "7 more", remembered across reloads.
    const pins = page.getByTestId('sidebar-pins').locator('[data-board-row]')
    await expect(pins).toHaveCount(5)
    await page.getByTestId('sidebar-more-pins').click()
    await expect(pins).toHaveCount(12)
    await page.reload()
    await expect(page.getByTestId('sidebar-pins').locator('[data-board-row]')).toHaveCount(12)
    await page.getByTestId('sidebar-more-pins').click()
    await expect(page.getByTestId('sidebar-more-pins')).toHaveText('7 more')

    // The whole sidebar is a few dozen rows, not 300.
    expect(await nav.locator('[data-board-row]').count()).toBeLessThan(20)
    await expect(page.getByTestId('sidebar-see-all')).toHaveAccessibleName('See all 271 boards on Home')
    await expect(page.getByTestId('sidebar-archived-link')).toHaveText('Archived 30')

    // Scrolling the lists never moves the top actions.
    const before = await page.getByTestId('sidebar-new-board').boundingBox()
    await page.getByTestId('sidebar-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
    expect(await page.getByTestId('sidebar-new-board').boundingBox()).toEqual(before)
  })

  test('no pins: no Pinned label', async ({ page }) => {
    await mockList(page, listBody({ count: 12 }))
    await page.goto('/')
    await openNav(page)
    await expect(page.getByTestId('sidebar-pins')).toHaveCount(0)
    await expect(page.getByTestId('persistent-sidebar').getByRole('heading', { name: 'Pinned' })).toHaveCount(0)
  })

  test('an old open board keeps a temporary row at the top of Recent', async ({ page }) => {
    const old = { id: 'old-one', kind: 'project', title: 'Old sketch', canvasId: 'project-old-one', href: '/project/old-one', starred: false, archived: false, editedAt: Date.now() - 200 * DAY }
    await mockList(page, listBody({ count: 40, extra: [old] }))
    await page.goto('/project/old-one')
    await openNav(page)
    const row = page.getByTestId('sidebar-transient-row')
    await expect(row).toContainText('Old sketch')
    await expect(row.locator('[data-board-row]')).toHaveAttribute('aria-current', 'page')
    await expect(row).toBeInViewport()
    await expect(page.getByTestId('sidebar-boards').locator('[data-board-row]').first()).toContainText('Old sketch')
  })

  test('short window, 15 pins: only the lists scroll, with a fade', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await mockList(page, listBody({ count: 60, pins: 15 }))
    await page.goto('/')
    await openNav(page)
    const scroll = page.getByTestId('sidebar-scroll')
    await expect(page.getByTestId('sidebar-more-pins')).toHaveText('10 more')
    expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(scroll).toHaveAttribute('data-fade', 'bottom')
    await scroll.evaluate((el) => { el.scrollTop = 120 })
    await expect(scroll).toHaveAttribute('data-fade', 'top bottom')
    await expect(page.getByTestId('sidebar-new-board')).toBeInViewport()
    await expect(page.getByTestId('sidebar-search')).toBeInViewport()
    await expect(page.getByTestId('sidebar-desk')).toBeInViewport()
  })

  test('the list scroll bar hides at rest and shows only while scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await mockList(page, listBody({ count: 60, pins: 15 }))
    await page.goto('/')
    await openNav(page)
    const scroll = page.getByTestId('sidebar-scroll')
    await expect(scroll).not.toHaveAttribute('data-scrolling')
    await scroll.hover()
    await page.mouse.wheel(0, 200)
    await expect(scroll).toHaveAttribute('data-scrolling', 'true')
    await expect(scroll).not.toHaveAttribute('data-scrolling', { timeout: 3000 })
  })

  test('⌘K finds a board by a word on it, from a board, with arrows and Enter', async ({ page }) => {
    const index = {
      boards: [
        { surfaceId: 'home', kind: 'home', id: 'home', title: 'Inbox', href: '/home', updatedAt: Date.now() - DAY, lines: [], words: '' },
        { surfaceId: 'project-fjord', kind: 'project', id: 'fjord', title: 'Client — Nordlys', href: '/project/fjord', updatedAt: Date.now() - 2 * DAY, lines: ['Fjord palette'], words: 'fjord palette' },
        { surfaceId: 'project-cafe', kind: 'project', id: 'cafe', title: 'Café plan', href: '/project/cafe', updatedAt: Date.now() - 3 * DAY, lines: [], words: '' },
      ],
    }
    await page.route('**/api/boards/index', (route) => route.fulfill({ json: index }))
    await page.goto('/home')
    await page.waitForSelector('.nce-root')
    await page.keyboard.press('ControlOrMeta+k')
    const dialog = page.getByRole('dialog', { name: 'Find a board' })
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('board-switcher-input')).toBeFocused()
    await expect(page.getByTestId('board-switcher-option')).toHaveCount(3)

    await page.keyboard.type('cafe')
    await expect(page.getByTestId('board-switcher-option')).toHaveCount(1)
    await expect(page.getByTestId('board-switcher-option')).toContainText('Café plan')
    await page.getByTestId('board-switcher-input').fill('palette')
    await expect(page.getByTestId('board-switcher-option')).toContainText('Fjord palette')
    await page.getByTestId('board-switcher-input').fill('')
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('board-switcher-option').nth(1)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/project\/fjord$/)
    await expect(dialog).toHaveCount(0)

    await openNav(page)
    await page.getByTestId('sidebar-search').click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('persistent-sidebar')).toBeVisible()
    await expect(page.getByTestId('sidebar-search')).toBeFocused()
  })

  test('⌘K keeps its field and footer the same size while you type', async ({ page }) => {
    const boards = Array.from({ length: 40 }, (_, i) => ({
      surfaceId: `project-b${i}`, kind: 'project', id: `b${i}`, title: i < 2 ? `Brand study ${i}` : `Board ${i}`,
      href: `/project/b${i}`, updatedAt: Date.now() - (i + 1) * DAY, lines: [`Notes for board ${i}`], words: `notes for board ${i}`,
    }))
    await page.route('**/api/boards/index', (route) => route.fulfill({ json: { boards } }))
    await page.goto('/home')
    await page.waitForSelector('.nce-root')
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('board-switcher-option')).toHaveCount(40)
    const heights = () => page.evaluate(() => ['field', 'foot'].map((part) => Math.round(document.querySelector(`.board-switcher__${part}`).getBoundingClientRect().height)))
    const settled = await heights()
    expect(settled[0]).toBeGreaterThanOrEqual(48)
    // Empty, one letter and two letters overflow the list; the search field must not squeeze.
    for (const query of ['b', 'br', 'bra']) {
      await page.getByTestId('board-switcher-input').fill(query)
      expect(await heights()).toEqual(settled)
    }
  })

  test('See all and Archived open the Desk library; arrows walk the rows', async ({ page, request }) => {
    const made = await (await request.post('/api/canvas/create', { data: { title: 'Shelved study' } })).json()
    await request.post('/api/canvas/patch', { data: { canvasId: made.canvasId, archived: true } })
    await page.goto('/home')
    await openNav(page)
    await page.getByTestId('sidebar-archived-link').click()
    await expect(page).toHaveURL(/\/#archived$/)
    await expect(page.getByTestId('desk-archived')).toContainText('Shelved study')
    await expect(page.getByTestId('desk-show-archived')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('desk-archived')).toBeInViewport()

    await page.getByTestId('sidebar-new-board').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('sidebar-search')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('sidebar-desk')).toBeFocused()
    await page.keyboard.press('End')
    await expect(page.getByTestId('sidebar-see-all')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/#all-boards$/)
    await expect(page.locator('#all-boards')).toBeInViewport()
  })
})
