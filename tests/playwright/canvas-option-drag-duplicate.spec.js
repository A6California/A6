import { expect, test } from '@playwright/test'

/**
 * Option+drag copies, Figma style, whenever Option is down during the drag:
 * press it mid-drag and the original snaps back while a copy follows the
 * pointer; let go mid-drag and the copy goes away and the original moves.
 * A still Option+click is a plain click (comments live on the Comment tool, C).
 */

test.describe.configure({ mode: 'serial' })

let page
let cardId = ''

const shapes = () => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((s) => s.props?.content === 'Copy me')
  .map((s) => ({ x: Math.round(s.x), y: Math.round(s.y) }))
  .sort((a, b) => a.x - b.x || a.y - b.y))

async function centerOf(id) {
  const box = await page.locator(`[data-id="${id}"]`).first().boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.goto(`/project/option-drag-${Date.now().toString(36)}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
})

test.afterAll(async () => { await page.close() })

test.beforeEach(async () => {
  // A fresh id per test, so the last test's press never reads as a double-click.
  cardId = `od-card-${Date.now().toString(36)}`
  await page.evaluate((id) => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    store.setCurrentTool('select')
    store.addShape({
      id, type: 'note', x: 200, y: 200, w: 220, h: 150,
      props: { variant: 'sticky', color: 'pink', content: 'Copy me', fontSize: 20 },
    })
  }, cardId)
  await page.mouse.move(10, 400)
})

test('Option pressed mid-drag leaves the original in place and drags a copy', async () => {
  const at = await centerOf(cardId)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 60, at.y + 40, { steps: 5 })
  expect(await shapes()).toEqual([{ x: 260, y: 240 }])

  // Option down with the pointer still: the switch happens right away.
  await page.keyboard.down('Alt')
  await expect.poll(shapes).toEqual([{ x: 200, y: 200 }, { x: 260, y: 240 }])
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.nce-root')).cursor)).toBe('copy')

  await page.mouse.move(at.x + 300, at.y + 100, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  expect(await shapes()).toEqual([{ x: 200, y: 200 }, { x: 500, y: 300 }])

  // The copy is selected, and one undo takes it away.
  const selected = await page.evaluate(() => [...window.__canvasStore().selectedIds])
  expect(selected).toHaveLength(1)
  expect(selected[0]).not.toBe(cardId)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(shapes).toEqual([{ x: 200, y: 200 }])
})

test('Option let go mid-drag drops the copy and moves the original', async () => {
  const at = await centerOf(cardId)
  await page.keyboard.down('Alt')
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 60, at.y + 40, { steps: 5 })
  expect(await shapes()).toEqual([{ x: 200, y: 200 }, { x: 260, y: 240 }])

  await page.keyboard.up('Alt')
  await expect.poll(shapes).toEqual([{ x: 260, y: 240 }])

  await page.mouse.move(at.x + 300, at.y + 100, { steps: 5 })
  await page.mouse.up()
  expect(await shapes()).toEqual([{ x: 500, y: 300 }])
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(shapes).toEqual([{ x: 200, y: 200 }])
})

test('toggling Option on, off and on again ends with exactly one copy', async () => {
  const at = await centerOf(cardId)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 40, at.y, { steps: 4 })
  for (let i = 0; i < 2; i++) {
    await page.keyboard.down('Alt')
    await page.mouse.move(at.x + 80 + i * 40, at.y, { steps: 2 })
    await page.keyboard.up('Alt')
    await page.mouse.move(at.x + 100 + i * 40, at.y, { steps: 2 })
  }
  await page.keyboard.down('Alt')
  await page.mouse.move(at.x + 200, at.y + 20, { steps: 3 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  expect(await shapes()).toEqual([{ x: 200, y: 200 }, { x: 400, y: 220 }])
})

test('a still Option+click selects and opens no comment', async () => {
  const at = await centerOf(cardId)
  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await page.keyboard.down('Alt')
  await page.mouse.click(at.x, at.y)
  await page.keyboard.up('Alt')
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([cardId])
  await expect(page.getByTestId('comment-composer')).toHaveCount(0)
  expect(await shapes()).toEqual([{ x: 200, y: 200 }])
})
