/**
 * A6-653 — rich text pasted onto the canvas must look the same before and
 * after you click into it. The edit-mode schema decides what the text is.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PLAIN = [
  '### Draft Pillar 1 — **The Canvas** *(Lead)*',
  '',
  '> **Feels like ink on good paper, never in your way.**',
  '',
  '---',
  '',
  '1. Writing & typography [Lead]',
  '',
  '```',
  'Good: zero mode friction.',
  '```',
].join('\n')

const HTML = [
  '<html><body><!--StartFragment-->',
  '<h3>Draft Pillar 1 — <strong>The Canvas</strong> <em>(Lead)</em></h3>',
  '<blockquote><p><strong>Feels like ink on good paper, never in your way.</strong></p></blockquote>',
  '<hr>',
  '<ol><li><p>Writing &amp; typography [Lead]</p></li></ol>',
  '<pre><code>Good: zero mode friction.</code></pre>',
  '<!--EndFragment--></body></html>',
].join('')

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
  await page.evaluate(() => {
    window.__resetCanvas?.()
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
  })
  await page.waitForTimeout(200)
}

async function installRichClipboard(text, html) {
  await page.evaluate(([t, h]) => {
    window.__testClipboardItems = [{
      types: ['text/plain', 'text/html'],
      getType: async (type) => {
        if (type === 'text/plain') return new Blob([t], { type })
        if (type === 'text/html') return new Blob([h], { type })
        throw new Error(`Unexpected clipboard type: ${type}`)
      },
    }]
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => window.__testClipboardItems,
        readText: async () => t,
        writeText: async () => {},
      },
    })
  }, [text, html])
}

function blockShape(root) {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector)
    if (!el) return null
    return [...el.querySelectorAll('h1,h2,h3,h4,h5,h6,blockquote,hr,pre,ol,ul')]
      .map((node) => node.tagName.toLowerCase())
  }, root)
}

test('pasted rich text keeps its blocks when you click into it', async () => {
  await resetCanvas()
  await page.locator('.nce-root').click({ position: { x: 80, y: 80 } })
  await page.keyboard.press('Escape')
  await installRichClipboard(PLAIN, HTML)

  await page.keyboard.press('Control+V')
  await page.waitForTimeout(400)

  const id = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes)
    return shapes.filter((s) => s.type === 'text' && !String(s.id).includes('bench')).at(-1)?.id
  })
  expect(id).toBeTruthy()

  const shown = await blockShape(`.nce-shape[data-id="${id}"] .nce-text__content`)

  await page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, id)
  await page.locator('.nce-shape--editing .ProseMirror').waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForTimeout(200)
  const editing = await blockShape(`.nce-shape[data-id="${id}"] .ProseMirror`)

  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.waitForTimeout(400)
  const afterEdit = await blockShape(`.nce-shape[data-id="${id}"] .nce-text__content`)

  expect(shown).toEqual(expect.arrayContaining(['h3', 'ol']))
  expect(editing).toEqual(shown)
  expect(afterEdit).toEqual(shown)

  const words = await page.evaluate((shapeId) =>
    document.querySelector(`.nce-shape[data-id="${shapeId}"] .nce-text__content`)?.innerText || '', id)
  expect(words).toContain('Feels like ink on good paper')
  expect(words).toContain('Good: zero mode friction.')
})
