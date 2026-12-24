/**
 * A locked item looks like any other. The lock shows when it is selected: a
 * lock button where the format toolbar sits, and in a mixed selection a badge
 * on each locked item.
 */
import { expect, test } from '@playwright/test'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

const sticky = (id, x, locked = false) => ({
  id, type: 'note', x, y: 260, w: 180, h: 180, locked, props: { content: id, variant: 'sticky', color: 'yellow' },
})

async function openWith(page, shapes, selected = []) {
  await page.goto('/canvas-bench?test=1', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(([list, ids]) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    for (const shape of list) store.addShape(shape)
    store.setSelection(ids)
  }, [shapes, selected])
  await expect(page.locator('.nce-shape')).toHaveCount(shapes.length)
}

const item = (page, id) => page.locator(`.nce-shape[data-id="${id}"]`)
const opacityOf = (page, id) => item(page, id).evaluate((el) => getComputedStyle(el).opacity)
const lockedIds = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.locked).map((s) => s.id).sort())
const xOf = (page, id) => page.evaluate((key) => window.__canvasStore().shapes[key].x, id)
const lockPill = (page) => page.getByTestId('nce-lock-toolbar')
const formatToolbar = (page) => page.locator('.nce-rich-text-toolbar:not([data-testid="nce-lock-toolbar"])')
const badges = (page) => page.locator('[data-lock-badge]')

async function middleOf(page, id) {
  const box = await item(page, id).boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('at rest a locked item is drawn like an unlocked one, and ignores the pointer', async ({ page }) => {
  await openWith(page, [sticky('free', 200), sticky('held', 420, true)])
  expect(await opacityOf(page, 'held')).toBe('1')
  expect(await opacityOf(page, 'free')).toBe('1')

  const at = await middleOf(page, 'held')
  await page.mouse.move(at.x, at.y)
  await expect(page.locator('.nce-shape--hovered')).toHaveCount(0)
  await expect(lockPill(page)).toHaveCount(0)
  await expect(badges(page)).toHaveCount(0)

  await page.mouse.down()
  await page.mouse.move(at.x + 80, at.y + 40, { steps: 5 })
  await page.mouse.up()
  expect(await xOf(page, 'held')).toBe(420)
})

test('one locked item: the lock button replaces the toolbar, unlocks, and one undo locks again', async ({ page }) => {
  await openWith(page, [sticky('held', 420, true)])
  const at = await middleOf(page, 'held')
  await page.mouse.click(at.x, at.y)

  const unlock = lockPill(page).getByRole('button', { name: 'Unlock', exact: true })
  await expect(unlock).toBeVisible()
  await expect(unlock).toHaveAttribute('title', 'Unlock')
  await expect(unlock).toHaveText('')
  await expect(formatToolbar(page)).toHaveCount(0)
  await expect(page.locator('[data-resize-anchor]')).toHaveCount(0)

  await unlock.click()
  await expect(formatToolbar(page)).toBeVisible()
  await expect(lockPill(page)).toHaveCount(0)
  expect(await lockedIds(page)).toEqual([])

  await page.keyboard.press(`${MOD}+z`)
  await expect(lockPill(page)).toBeVisible()
  await expect(formatToolbar(page)).toHaveCount(0)
  expect(await lockedIds(page)).toEqual(['held'])
})

test('Enter on the lock button unlocks and does not start an edit', async ({ page }) => {
  await openWith(page, [sticky('held', 420, true)], ['held'])
  await lockPill(page).getByRole('button').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => lockedIds(page)).toEqual([])
  expect(await page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
})

test('several locked items: one lock for all of them, and one undo', async ({ page }) => {
  await openWith(page, [sticky('a', 200, true), sticky('b', 420, true), sticky('c', 640, true)], ['a', 'b', 'c'])
  const unlock = lockPill(page).getByRole('button', { name: 'Unlock 3 items' })
  await expect(unlock).toBeVisible()
  await expect(unlock).toHaveText('')
  await expect(badges(page)).toHaveCount(0)

  await unlock.click()
  await expect.poll(() => lockedIds(page)).toEqual([])
  await page.keyboard.press(`${MOD}+z`)
  await expect.poll(() => lockedIds(page)).toEqual(['a', 'b', 'c'])
})

test('a mixed selection: the count, a badge on each locked item, and only those unlock', async ({ page }) => {
  await openWith(page, [sticky('a', 200, true), sticky('b', 420), sticky('c', 640), sticky('d', 860, true)], ['a', 'b', 'c', 'd'])
  const unlock = lockPill(page).getByRole('button', { name: 'Unlock 2 locked items' })
  await expect(unlock).toHaveText('2')
  await expect(badges(page)).toHaveCount(2)
  await expect(page.locator('[data-lock-badge="a"]')).toBeVisible()
  await expect(page.locator('[data-lock-badge="d"]')).toBeVisible()

  // The badges tell the truth: a drag leaves the locked ones where they are.
  const at = await middleOf(page, 'b')
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x, at.y + 90, { steps: 5 })
  await page.mouse.up()
  const ys = await page.evaluate(() => Object.fromEntries(Object.values(window.__canvasStore().shapes).map((s) => [s.id, s.y])))
  expect(ys.a).toBe(260)
  expect(ys.d).toBe(260)
  expect(ys.b).toBeGreaterThan(260)

  await unlock.click()
  await expect.poll(() => lockedIds(page)).toEqual([])
  await expect(badges(page)).toHaveCount(0)
  await expect(lockPill(page)).toHaveCount(0)
  await page.keyboard.press(`${MOD}+z`)
  await expect.poll(() => lockedIds(page)).toEqual(['a', 'd'])
})
