/**
 * Em can turn the drop shadow off on stickies, cards, and documents.
 * The style popover already writes props.shadow. This checks the board tool path.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

const SHAPES = [
  { id: 'em-sticky', type: 'note', x: 80, y: 160, w: 200, h: 200, props: { variant: 'sticky', color: 'yellow', content: 'Sticky' } },
  { id: 'em-card', type: 'note', x: 340, y: 160, w: 280, h: 180, props: { variant: 'card', color: '#F4F3EE', content: 'Card' } },
  { id: 'em-doc', type: 'document', x: 680, y: 160, w: 240, h: 200, props: { title: 'Document', content: '<p>Document</p>' } },
]

async function boxShadow(page, id, sel) {
  return page.locator(`.nce-shape[data-id="${id}"] ${sel}`).evaluate((el) => getComputedStyle(el).boxShadow)
}

async function groupClip(page) {
  const box = await page.locator('.nce-shape[data-id="em-sticky"], .nce-shape[data-id="em-card"], .nce-shape[data-id="em-doc"]').evaluateAll((els) => {
    const rects = els.map((el) => el.getBoundingClientRect())
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    }
  })
  const pad = 48
  return {
    x: Math.max(0, Math.floor(box.left - pad)),
    y: Math.max(0, Math.floor(box.top - pad)),
    width: Math.ceil(box.right - box.left + pad * 2),
    height: Math.ceil(box.bottom - box.top + pad * 2),
  }
}

test('Em style shadow false flattens stickies, cards, and documents', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 720 })
  await page.goto(`${BENCH_PATH}?test=1`)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.addStyleTag({ content: '.nce-grid-layer { display: none !important; }' })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(250)
  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes))
    for (const shape of shapes) store.addShape(shape)
    store.setSelection([])
    store.setCamera({ x: 0, y: 0, z: 1 })
  }, SHAPES)
  await page.waitForSelector('.nce-shape[data-id="em-doc"] .nce-document')

  expect(await boxShadow(page, 'em-sticky', '.nce-note')).not.toBe('none')
  expect(await boxShadow(page, 'em-card', '.nce-note')).not.toBe('none')
  expect(await boxShadow(page, 'em-doc', '.nce-document')).not.toBe('none')
  const clip = await groupClip(page)
  await page.screenshot({ path: proofPath('sticky-card-document-shadow-on.png'), clip })

  const turnedOff = await page.evaluate(() => window.__executeEmAction('manipulate', {
    operation: 'style',
    targets: ['em-sticky', 'em-card', 'em-doc'],
    params: { shadow: 'off' },
  }))
  expect(turnedOff.success).toBe(true)

  const stored = await page.evaluate(() => {
    const shapes = window.__canvasStore().shapes
    return {
      sticky: shapes['em-sticky'].props.shadow,
      card: shapes['em-card'].props.shadow,
      doc: shapes['em-doc'].props.shadow,
    }
  })
  expect(stored).toEqual({ sticky: false, card: false, doc: false })
  expect(await boxShadow(page, 'em-sticky', '.nce-note')).toBe('none')
  expect(await boxShadow(page, 'em-card', '.nce-note')).toBe('none')
  // Documents fade box-shadow over 200ms. Wait until the paint is actually flat.
  await expect.poll(() => boxShadow(page, 'em-doc', '.nce-document')).toBe('none')
  await page.screenshot({ path: proofPath('sticky-card-document-shadow-off.png'), clip })

  await page.evaluate(() => window.__executeEmAction('manipulate', {
    operation: 'style',
    targets: ['em-sticky'],
    params: { shadow: true },
  }))
  expect(await boxShadow(page, 'em-sticky', '.nce-note')).not.toBe('none')
  expect(await boxShadow(page, 'em-card', '.nce-note')).toBe('none')
})
