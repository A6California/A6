/**
 * Native Canvas — toolbar Text (T) + Sticky placement → immediate edit.
 *
 * Adapted from the hosted /canvas-bench pack to use window.__canvasStore
 * (a6-local has no __NCE_EDITOR__ tldraw adapter).
 */
import { test, expect } from '@playwright/test'
import { activateMarkTool } from './helpers/toolbar.js'
import { BENCH_PATH } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function clearCanvas() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
  })
  await page.waitForTimeout(120)
}

async function clickPlacementPoint(offsetX = 0, offsetY = 170) {
  const canvas = page.locator('.nce-root')
  const box = await canvas.boundingBox()
  await page.mouse.click(
    box.x + box.width / 2 + offsetX,
    box.y + box.height / 2 + offsetY,
  )
}

async function activateTool(ariaLabel) {
  if (['Card', 'Sticky', 'Document', 'Text'].includes(ariaLabel)) return activateMarkTool(page, ariaLabel)
  const btn = page.locator(`button.nce-toolbar__btn[aria-label="${ariaLabel}"]`)
  await expect(btn).toBeVisible({ timeout: 5000 })
  await btn.click()
  await page.waitForTimeout(100)
}

test('Text tool → click places text → edit mode → type works', async () => {
  await clearCanvas()
  await activateTool('Text')
  await clickPlacementPoint()

  const state = await page.evaluate(() => {
    const store = window.__canvasStore()
    const shapes = Object.values(store.shapes).filter(s => s.type === 'text')
    const shape = shapes[0]
    return {
      count: shapes.length,
      editing: shape ? store.editingId === shape.id : false,
      tool: store.currentTool,
      id: shape?.id ?? null,
    }
  })
  expect(state.count).toBe(1)
  expect(state.editing).toBe(true)
  expect(state.tool).toBe('select')

  await page.waitForSelector('.nce-text .ProseMirror', { timeout: 5000 })
  await page.waitForTimeout(120)
  await page.keyboard.type('Hello from Text tool')
  await page.keyboard.press('Escape')

  const content = await page.evaluate((id) => {
    return window.__canvasStore().shapes[id]?.props?.content ?? ''
  }, state.id)
  expect(content).toContain('Hello from Text tool')
})

test('Sticky tool → click places sticky note → edit mode → type works', async () => {
  await clearCanvas()
  await activateTool('Sticky')
  await clickPlacementPoint(40, 170)

  const state = await page.evaluate(() => {
    const store = window.__canvasStore()
    const shapes = Object.values(store.shapes).filter(
      s => s.type === 'note' && s.props?.variant === 'sticky',
    )
    const shape = shapes[0]
    return {
      count: shapes.length,
      editing: shape ? store.editingId === shape.id : false,
      tool: store.currentTool,
      id: shape?.id ?? null,
    }
  })
  expect(state.count).toBe(1)
  expect(state.editing).toBe(true)
  expect(state.tool).toBe('select')

  await page.waitForSelector('.nce-note--sticky .ProseMirror', { timeout: 5000 })
  await page.waitForTimeout(120)
  await page.keyboard.type('Sticky thought')
  await page.keyboard.press('Escape')

  const content = await page.evaluate((id) => {
    return window.__canvasStore().shapes[id]?.props?.content ?? ''
  }, state.id)
  expect(content).toContain('Sticky thought')
})
