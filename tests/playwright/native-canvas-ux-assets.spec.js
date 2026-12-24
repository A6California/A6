/**
 * Native canvas — pill primitive + Lucide icon picker
 *
 * Route: /canvas-bench (DEV). Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { activateMarkTool } from './helpers/toolbar.js'
import { defaultPrimitiveSize } from '../../src/canvas-engine/utils/primitiveGeo.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await page.waitForTimeout(300)
}

async function primitives() {
  return page.evaluate(() => {
    const shapes = window.__canvasStore?.()?.shapes ?? {}
    return Object.values(shapes)
      .filter((s) => s.type === 'primitive')
      .map((s) => ({
        geo: s.props?.geo,
        icon: s.props?.icon,
        w: s.w,
        h: s.h,
      }))
  })
}

async function clickEmptyCanvas() {
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 170)
}

test('bottom bar uses the content icon family and a More menu', async () => {
  const marks = page.getByTestId('native-toolbar-marks')
  await activateMarkTool(page, 'Sticky')
  await expect(marks.locator('svg')).toHaveClass(/lucide-sticky-notes/)
  await activateMarkTool(page, 'Card')
  await expect(marks.locator('svg')).toHaveClass(/lucide-square-text/)
  await activateMarkTool(page, 'Document')
  await expect(marks.locator('svg')).toHaveClass(/lucide-file-text/)
  await activateMarkTool(page, 'Text')
  await expect(marks.locator('svg')).toHaveClass(/lucide-type/)
  await expect(page.getByRole('button', { name: 'Comment', exact: true }).locator('svg')).toHaveClass(/lucide-message-circle-spark/)

  const more = page.getByRole('button', { name: 'More', exact: true })
  await expect(more.locator('svg')).toHaveClass(/lucide-shapes/)
  await more.click()
  await expect(page.getByText('More tools', { exact: true })).toBeVisible()
  await expect(page.getByText('PDFs', { exact: true })).toBeVisible()
  await expect(page.getByText('Docs', { exact: true })).toBeVisible()
  await expect(page.getByText('Icons', { exact: true })).toBeVisible()
  await more.click()
  await expect(page.getByText('More tools', { exact: true })).toBeHidden()
})

test('Shapes folder includes Pill and places a capsule', async () => {
  await resetCanvas()
  const before = await primitives()

  await page.getByTestId('native-toolbar-shapes-menu').click()
  await page.getByTitle('Pill').click()
  await clickEmptyCanvas()

  await expect.poll(async () => {
    const after = await primitives()
    return after.length
  }, { timeout: 8000 }).toBe(before.length + 1)

  const pills = (await primitives()).filter((s) => s.geo === 'pill')
  expect(pills.length).toBeGreaterThan(0)
  expect(pills[0].w).toBe(defaultPrimitiveSize('pill').w)
  expect(pills[0].h).toBe(defaultPrimitiveSize('pill').h)
})

test('Icons picker replaces Core idea and stamps a Lucide icon', async () => {
  await resetCanvas()
  const before = await primitives()

  await page.getByTestId('native-toolbar-shapes-menu').click()
  await expect(page.getByTestId('native-core-idea-import-btn')).toHaveCount(0)
  await page.getByTestId('native-icon-picker-btn').click()
  await expect(page.getByTestId('native-icon-picker')).toBeVisible()
  await expect(page.locator('.nce-icon-picker__btn')).toHaveCount(36)
  await page.getByTestId('native-icon-heart').click()
  await clickEmptyCanvas()

  await expect.poll(async () => {
    const after = await primitives()
    return after.filter((s) => s.geo === 'icon' && s.icon === 'heart').length
  }, { timeout: 8000 }).toBeGreaterThan(0)

  const icons = (await primitives()).filter((s) => s.geo === 'icon')
  expect(icons[0].w).toBe(80)
  expect(icons[0].h).toBe(80)
  expect(before.length).toBeLessThan((await primitives()).length)
})
