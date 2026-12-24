/**
 * Bottom toolbar stays on one line when the canvas is narrow.
 *
 * A doc panel on the right can leave the canvas only a few hundred pixels
 * wide. The bar must collapse lower-priority tools into the More menu
 * instead of wrapping onto a second row.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(500)
})

test.afterAll(async () => {
  await page?.close()
})

async function setCanvasWidth(width) {
  await page.evaluate((w) => {
    const view = document.querySelector('.nce-view')
    view.style.flex = w == null ? '' : `0 0 ${w}px`
  }, width)
  await page.waitForTimeout(150)
}

async function toolbarRows() {
  return page.evaluate(() => {
    const bar = document.querySelector('.nce-toolbar')
    const tops = new Set()
    for (const el of bar.children) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      tops.add(Math.round(r.top + r.height / 2))
    }
    const barRect = bar.getBoundingClientRect()
    const viewRect = document.querySelector('.nce-view').getBoundingClientRect()
    return {
      rows: tops.size,
      height: barRect.height,
      insideView: barRect.left >= viewRect.left - 0.5 && barRect.right <= viewRect.right + 0.5,
    }
  })
}

const toolbar = () => page.locator('.nce-toolbar')
const moreBtn = () => page.getByTestId('native-toolbar-shapes-menu')

test('wide canvas shows every tool and no overflow items', async () => {
  await setCanvasWidth(null)
  for (const label of ['Image', 'Comment', 'Mind map', 'Style']) {
    await expect(toolbar().locator(`button.nce-toolbar__btn[aria-label="${label}"]`)).toBeVisible()
  }
  await moreBtn().click()
  await expect(page.locator('[data-testid^="native-toolbar-overflow-"]')).toHaveCount(0)
  await moreBtn().click()
  expect((await toolbarRows()).rows).toBe(1)
})

for (const width of [420, 360, 300, 240]) {
  test(`${width}px canvas keeps the bar on one line`, async () => {
    await setCanvasWidth(width)
    const { rows, height, insideView } = await toolbarRows()
    expect(rows).toBe(1)
    expect(height).toBeLessThanOrEqual(48)
    expect(insideView).toBe(true)
    await expect(page.getByTestId('native-toolbar-pointer')).toBeVisible()
    await expect(page.locator('.nce-toolbar__zoom-chip')).toBeVisible()
    await expect(moreBtn()).toBeVisible()
  })
}

test('collapsed tools are reachable from the More menu', async () => {
  await setCanvasWidth(300)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('select'))
  await expect(toolbar().locator('button.nce-toolbar__btn[aria-label="Comment"]')).toHaveCount(0)
  await moreBtn().click()
  const commentItem = page.getByTestId('native-toolbar-overflow-comment')
  await expect(commentItem).toBeVisible()
  await expect(page.getByTestId('native-toolbar-overflow-mindmap')).toBeVisible()
  await commentItem.click()
  expect(await page.evaluate(() => window.__canvasStore().currentTool)).toBe('comment')
  await expect(page.locator('[data-testid^="native-toolbar-overflow-"]')).toHaveCount(0)
  await expect(moreBtn()).toHaveClass(/nce-toolbar__btn--active/)
})

test('collapsed Style opens from the More menu', async () => {
  await setCanvasWidth(240)
  await expect(page.getByTestId('native-toolbar-style')).toHaveCount(0)
  await moreBtn().click()
  await page.getByTestId('native-toolbar-overflow-style').click()
  await expect(page.locator('.nce-spa')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('widening the canvas brings the tools back', async () => {
  await setCanvasWidth(null)
  await expect(toolbar().locator('button.nce-toolbar__btn[aria-label="Comment"]')).toBeVisible()
  await expect(page.getByTestId('native-toolbar-style')).toBeVisible()
  expect((await toolbarRows()).rows).toBe(1)
})
