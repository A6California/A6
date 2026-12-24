/**
 * Em can set the look fields the style bar and menus already write.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAYAAAB1p1+kAAAAIElEQVR4nO3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAA8GqQAAAa0n0n0AAAAASUVORK5CYII='

const SHAPES = [
  { id: 'look-sticky', type: 'note', x: 40, y: 80, w: 180, h: 160, props: { variant: 'sticky', color: 'yellow', content: 'Sticky' } },
  { id: 'look-card', type: 'note', x: 250, y: 80, w: 220, h: 140, props: { variant: 'card', color: '#F4F3EE', content: 'Card' } },
  { id: 'look-text', type: 'text', x: 500, y: 90, w: 140, h: 48, props: { content: 'Label', fontSize: 28 } },
  { id: 'look-doc', type: 'document', x: 680, y: 70, w: 220, h: 180, props: { title: 'Paper', content: '<p>Document</p>' } },
  { id: 'look-box', type: 'primitive', x: 40, y: 300, w: 160, h: 110, props: { geo: 'rectangle', fill: '#F5CA49', stroke: 'rgba(0,0,0,0.15)', label: 'Shape' } },
  { id: 'look-photo', type: 'image', x: 250, y: 300, w: 180, h: 110, props: { src: PIXEL, alt: 'Photo' } },
]

async function clipOf(page) {
  const box = await page.locator('[data-id^="look-"]').evaluateAll((els) => {
    const rects = els.map((el) => el.getBoundingClientRect())
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    }
  })
  const pad = 36
  return {
    x: Math.max(0, Math.floor(box.left - pad)),
    y: Math.max(0, Math.floor(box.top - 28)),
    width: Math.ceil(box.right - box.left + pad * 2),
    height: Math.ceil(box.bottom - box.top + pad * 2 + 28),
  }
}

test('Em sets align, paper, outline, frame, and rotation', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 640 })
  await page.goto(`${BENCH_PATH}?test=1`)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.addStyleTag({ content: '.nce-grid-layer { display: none !important; }' })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes))
    for (const shape of shapes) store.addShape(shape)
    store.setSelection([])
    store.setCamera({ x: 0, y: 0, z: 1 })
  }, SHAPES)
  await page.waitForSelector('.nce-shape[data-id="look-doc"] .nce-document')
  const before = await clipOf(page)
  await page.screenshot({ path: proofPath('shape-look-before.png'), clip: before })

  const jobs = [
    ['look-sticky', { verticalAlign: 'top', textAlign: 'left' }],
    ['look-card', { verticalAlign: 'top', textAlign: 'left' }],
    ['look-text', { textAlign: 'right' }],
    ['look-doc', { title: 'Field notes', background: '#F3EDE2' }],
    ['look-box', { stroke: '#1F1F1F', dash: 'dashed', opacity: 0.55, geo: 'ellipse' }],
    ['look-photo', { matteFrame: true, hairlineBorder: true, rotation: 90 }],
  ]
  for (const [id, params] of jobs) {
    const result = await page.evaluate(({ id, params }) => window.__executeEmAction('manipulate', {
      operation: 'style',
      targets: [id],
      params,
    }), { id, params })
    expect(result.success).not.toBe(false)
  }

  await expect.poll(async () => page.locator('.nce-shape[data-id="look-sticky"] .nce-note').getAttribute('class')).toContain('nce-note--valign-top')
  const stickyAlign = await page.locator('.nce-shape[data-id="look-sticky"] .nce-note').evaluate((el) => getComputedStyle(el).textAlign)
  expect(stickyAlign).toBe('left')
  const textAlign = await page.locator('.nce-shape[data-id="look-text"] .nce-text, .nce-shape[data-id="look-text"] .nce-text-block').first().evaluate((el) => getComputedStyle(el).textAlign).catch(() => null)
  const paper = await page.locator('.nce-shape[data-id="look-doc"] .nce-document').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(paper).toBe('rgb(243, 237, 226)')
  await expect(page.locator('.nce-shape[data-id="look-doc"]')).toContainText('Field notes')
  const box = await page.locator('.nce-shape[data-id="look-box"] .nce-primitive').evaluate((el) => ({
    opacity: getComputedStyle(el).opacity,
    dash: el.querySelector('ellipse, circle, rect, polygon')?.getAttribute('stroke-dasharray'),
    stroke: el.querySelector('ellipse, circle, rect, polygon')?.getAttribute('stroke'),
  }))
  expect(Number(box.opacity)).toBeCloseTo(0.55, 2)
  expect(box.dash).toBeTruthy()
  expect(box.stroke?.toLowerCase()).toBe('#1f1f1f')
  await expect(page.locator('.nce-shape[data-id="look-photo"] .nce-image--matte')).toBeVisible()
  await expect(page.locator('.nce-shape[data-id="look-photo"] .nce-image--hairline')).toBeVisible()
  const spin = await page.locator('.nce-shape[data-id="look-photo"]').evaluate((el) => getComputedStyle(el).transform)
  expect(spin).not.toBe('none')

  const stored = await page.evaluate(() => {
    const shapes = window.__canvasStore().shapes
    return {
      stickyOpacity: shapes['look-sticky'].props.opacity,
      textAlign: shapes['look-text'].props.textAlign,
      cardAlign: shapes['look-card'].props.verticalAlign,
    }
  })
  expect(stored.stickyOpacity).toBeUndefined()
  expect(stored.textAlign).toBe('right')
  expect(stored.cardAlign).toBe('top')

  const after = await clipOf(page)
  await page.screenshot({ path: proofPath('shape-look-after.png'), clip: after })
})
