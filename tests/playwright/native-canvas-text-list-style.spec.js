/**
 * Native Canvas — text shape list styling regression tests.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const TEXT_SHAPE_ID = 'text-list-style-shape'
const LIST_HTML = '<ul><li><p>First text list item</p></li><li><p>Second text list item</p></li></ul>'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function seedTextListShape({ editing = false } = {}) {
  await page.evaluate(({ id, html, isEditing }) => {
    const store = window.__canvasStore()
    store.addShape({
      id,
      type: 'text',
      x: 220,
      y: 180,
      w: 320,
      h: 80,
      props: {
        content: 'First text list item\nSecond text list item',
        htmlContent: html,
        fontSize: 18,
        color: 'rgba(0,0,0,0.85)',
        fontFamily: 'sans',
        textAlign: 'left',
      },
    })
    store.setSelection([id])
    store.setEditingId(isEditing ? id : null)
  }, { id: TEXT_SHAPE_ID, html: LIST_HTML, isEditing: editing })
}

async function listComputedStyle(selector) {
  return page.locator(selector).evaluate((el) => {
    const style = window.getComputedStyle(el)
    const firstItem = el.querySelector('li')
    const itemStyle = firstItem ? window.getComputedStyle(firstItem) : null
    return {
      listStyleType: style.listStyleType,
      display: style.display,
      itemDisplay: itemStyle?.display ?? null,
    }
  })
}

test('text shape rich list renders visible bullet markers in view mode', async () => {
  await resetCanvas()
  await seedTextListShape()

  const list = `.nce-shape[data-id="${TEXT_SHAPE_ID}"] .nce-text__content--rich ul`
  await expect(page.locator(list)).toBeVisible()

  await expect.poll(() => listComputedStyle(list)).toEqual({
    listStyleType: 'disc',
    display: 'block',
    itemDisplay: 'list-item',
  })
})

test('text shape rich list renders visible bullet markers while editing', async () => {
  await resetCanvas()
  await seedTextListShape({ editing: true })

  const list = `.nce-shape[data-id="${TEXT_SHAPE_ID}"] .nce-text__tiptap-wrap .ProseMirror ul`
  await expect(page.locator(list)).toBeVisible()

  await expect.poll(() => listComputedStyle(list)).toEqual({
    listStyleType: 'disc',
    display: 'block',
    itemDisplay: 'list-item',
  })
})
