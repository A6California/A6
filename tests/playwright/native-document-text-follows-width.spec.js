/**
 * Document body text must follow the shape width — no internal measure cap
 * (e.g. the old research-doc 68ch) that leaves an empty column when the user
 * widens the card past ~800px.
 *
 * Shared-page /canvas-bench pattern. Visual proof is a DOCUMENT card only —
 * fixtures/notes are cleared so the screenshot cannot be mistaken for stickies.
 */
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'fs'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const LONG =
  'When the document card is widened past eight hundred pixels the paragraph ' +
  'should keep using the full content column so the user controls line length ' +
  'by resizing the shape rather than fighting a hidden internal max-width. ' +
  'Extra words help show the wrap at the true card edge across the full measure.'

const SNAP_DIR = 'test-results/doc-width-proof'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  mkdirSync(SNAP_DIR, { recursive: true })
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(400)
})

test.afterAll(async () => {
  await page?.close()
})

/** Clear every shape — including bench fixtures re-applied by __resetCanvas. */
async function clearAllShapes() {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setCurrentTool?.('select')
  })
  await page.waitForTimeout(80)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const ids = Object.keys(store.shapes || {})
    if (ids.length && store.deleteShapes) store.deleteShapes(ids)
    else if (store.reset) store.reset()
  })
  await page.waitForTimeout(80)
  // Fixtures must not sneak back (reset schedules applyFixtures in non-test mode).
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const ids = Object.keys(store.shapes || {})
    if (ids.length) store.deleteShapes?.(ids)
  })
  await page.waitForTimeout(40)
}

test('research document text widens with a 1100px card (no 68ch measure cap)', async () => {
  await clearAllShapes()
  await page.evaluate(({ text }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'doc-wide-measure',
      type: 'document',
      x: 40,
      y: 60,
      w: 1100,
      h: 480,
      meta: { a6Kind: 'research-report' },
      props: {
        content: `<p>${text}</p>`,
        htmlContent: `<p>${text}</p>`,
        tags: [],
        background: '#FFFFFF',
        fontSize: 17,
        fontFamily: 'serif',
        textAlign: 'left',
        title: 'Wide measure proof',
      },
    })
    store.setSelection(['doc-wide-measure'])
  }, { text: LONG })
  await page.waitForSelector('.nce-shape[data-id="doc-wide-measure"] .nce-document', { timeout: 5000 })
  await page.waitForTimeout(150)

  // Visual contract: only a document on the board — never stickies/notes.
  const inventory = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes)
    return {
      types: shapes.map(s => s.type),
      noteCount: shapes.filter(s => s.type === 'note').length,
      documentCount: shapes.filter(s => s.type === 'document').length,
      hasDocEl: !!document.querySelector('.nce-shape[data-id="doc-wide-measure"] .nce-document'),
      hasNoteEl: !!document.querySelector('.nce-note'),
    }
  })
  expect(inventory.documentCount).toBe(1)
  expect(inventory.noteCount).toBe(0)
  expect(inventory.hasDocEl).toBe(true)
  expect(inventory.hasNoteEl).toBe(false)
  expect(inventory.types).toEqual(['document'])

  const metrics = await page.evaluate(() => {
    const root = document.querySelector('.nce-shape[data-id="doc-wide-measure"]')
    const content = root?.querySelector('.nce-document__content')
    const pm = root?.querySelector('.ProseMirror')
    const p = root?.querySelector('.ProseMirror p, .nce-document__content p')
    if (!root || !content || !p) return null
    const shape = window.__canvasStore().shapes['doc-wide-measure']
    const pStyle = getComputedStyle(p)
    const ch0 = (() => {
      const probe = document.createElement('span')
      probe.style.cssText = 'position:absolute;visibility:hidden;font:17px Georgia,serif'
      probe.textContent = '0'
      document.body.appendChild(probe)
      const w = probe.getBoundingClientRect().width
      probe.remove()
      return w * 68
    })()
    return {
      shapeW: shape.w,
      shapeType: shape.type,
      contentW: content.getBoundingClientRect().width,
      pW: p.getBoundingClientRect().width,
      pMaxWidth: pStyle.maxWidth,
      pmMaxWidth: pm ? getComputedStyle(pm).maxWidth : null,
      approx68ch: ch0,
      isResearch: content.classList.contains('a6-research-doc'),
      textSample: (p.textContent || '').slice(0, 40),
    }
  })

  expect(metrics).toBeTruthy()
  expect(metrics.shapeType).toBe('document')
  expect(metrics.isResearch).toBe(true)
  expect(metrics.shapeW).toBe(1100)
  expect(metrics.textSample).toContain('document card')
  expect(metrics.pMaxWidth === 'none' || metrics.pMaxWidth === '100%').toBe(true)
  expect(metrics.pW).toBeGreaterThan(metrics.approx68ch + 80)
  expect(metrics.pW).toBeGreaterThan(800)
  expect(metrics.pW / metrics.contentW).toBeGreaterThan(0.85)

  // Crop to the document shape so the proof cannot be confused with notes.
  const doc = page.locator('.nce-shape[data-id="doc-wide-measure"]')
  await expect(doc).toBeVisible()
  await doc.screenshot({ path: `${SNAP_DIR}/research-doc-1100-wide.png` })
  await page.screenshot({ path: `${SNAP_DIR}/board-document-only.png` })
})

test('ordinary document text also fills a widened card', async () => {
  await clearAllShapes()
  await page.evaluate(({ text }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'doc-wide-plain',
      type: 'document',
      x: 40,
      y: 60,
      w: 1100,
      h: 420,
      props: {
        content: `<p>${text}</p>`,
        htmlContent: `<p>${text}</p>`,
        tags: [],
        background: '#FFFFFF',
        fontSize: 16,
        fontFamily: 'sans',
        textAlign: 'left',
        title: 'Ordinary wide doc',
      },
    })
    store.setSelection(['doc-wide-plain'])
  }, { text: LONG })
  await page.waitForSelector('.nce-shape[data-id="doc-wide-plain"] .nce-document', { timeout: 5000 })
  await page.waitForTimeout(80)

  const inventory = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes)
    return {
      types: shapes.map(s => s.type),
      hasNoteEl: !!document.querySelector('.nce-note'),
    }
  })
  expect(inventory.types).toEqual(['document'])
  expect(inventory.hasNoteEl).toBe(false)

  const metrics = await page.evaluate(() => {
    const root = document.querySelector('.nce-shape[data-id="doc-wide-plain"]')
    const content = root.querySelector('.nce-document__content')
    const p = root.querySelector('p')
    return {
      contentW: content.getBoundingClientRect().width,
      pW: p.getBoundingClientRect().width,
      pMaxWidth: getComputedStyle(p).maxWidth,
    }
  })
  expect(metrics.pMaxWidth === 'none' || metrics.pMaxWidth === '100%').toBe(true)
  expect(metrics.pW).toBeGreaterThan(800)
  expect(metrics.pW / metrics.contentW).toBeGreaterThan(0.85)

  await page.locator('.nce-shape[data-id="doc-wide-plain"]').screenshot({
    path: `${SNAP_DIR}/ordinary-doc-1100-wide.png`,
  })
})
