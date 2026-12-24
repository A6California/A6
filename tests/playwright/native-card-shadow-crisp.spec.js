/**
 * Card shadows keep the top edge crisp.
 *
 * Light cards on a light canvas looked blurred along the top: the old stacked
 * shadow spilled ~10px of blur above the card. Cards now use one drop shadow
 * pushed below the card. The band just above each card's top edge must match
 * the bare canvas at every zoom.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

const CARDS = [
  { id: 'shadow-card', type: 'note', x: 40, y: 300, w: 200, h: 160, props: { variant: 'card', color: '#F4F3EE', content: 'Light card' } },
  { id: 'shadow-sticky', type: 'note', x: 280, y: 300, w: 160, h: 160, props: { variant: 'sticky', color: 'yellow', content: 'Sticky' } },
  { id: 'shadow-doc', type: 'document', x: 480, y: 300, w: 200, h: 160, props: { title: 'Doc', content: '' } },
  { id: 'shadow-image', type: 'image', x: 720, y: 300, w: 160, h: 160, props: { src: PIXEL_PNG, matteFrame: true } },
]

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.addStyleTag({ content: '.nce-grid-layer { display: none !important; }' })
  await page.waitForTimeout(800)
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  await page.evaluate((cards) => {
    const store = window.__canvasStore()
    store.deleteShapes(Object.keys(store.shapes))
    for (const card of cards) store.addShape(card)
    store.setSelection([])
  }, CARDS)
  await page.waitForSelector('.nce-shape[data-id="shadow-image"]')
  await page.mouse.move(2, 790)
})

test.afterAll(async () => {
  await page?.close()
})

/** Max per-channel difference between a screen band and the canvas color sampled far above it. */
async function topBandDeviation(box) {
  const band = { x: box.x + box.width * 0.2, y: box.y - 11, width: box.width * 0.6, height: 10 }
  const refY = box.y - 61
  const shot = await page.screenshot({ clip: { x: band.x, y: refY, width: band.width, height: band.y + band.height - refY } })
  return page.evaluate(async ({ data, refRows }) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const px = ctx.getImageData(0, 0, c.width, c.height).data
    const at = (x, y) => (y * c.width + x) * 4
    const ref = [px[at(1, 1)], px[at(1, 1) + 1], px[at(1, 1) + 2]]
    const scale = c.height / refRows.total
    const startRow = Math.floor(refRows.bandStart * scale)
    let max = 0
    for (let y = startRow; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = at(x, y)
        for (let k = 0; k < 3; k++) max = Math.max(max, Math.abs(px[i + k] - ref[k]))
      }
    }
    return max
  }, { data: shot.toString('base64'), refRows: { total: band.y + band.height - refY, bandStart: band.y - refY } })
}

test('card shadows are one drop shadow that stays below the top edge', async () => {
  for (const sel of ['.nce-note--card', '.nce-note--sticky', '.nce-document', '.nce-image--matte']) {
    const shadow = await page.locator(`.nce-shape[data-id^="shadow-"] ${sel}`).first().evaluate((el) => getComputedStyle(el).boxShadow)
    const layers = shadow.split(/,(?![^(]*\))/).map((s) => s.trim())
    expect(layers, `${sel}: ${shadow}`).toHaveLength(1)
    const [, oy, blur, spread] = layers[0].match(/ 0px (\d+)px (\d+)px (-\d+)px$/).map(Number)
    expect(oy - spread, `${sel}: ${shadow}`).toBeGreaterThanOrEqual(blur)
  }
})

for (const z of [0.5, 1, 2]) {
  test(`no shadow blur above the top edge at zoom ${z}`, async () => {
    await page.evaluate((zoom) => window.__canvasStore().setCamera({ x: 0, y: 0, z: zoom }), z)
    await page.waitForTimeout(150)
    const ids = z === 2 ? ['shadow-card', 'shadow-sticky'] : CARDS.map((c) => c.id)
    for (const id of ids) {
      const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
      expect(box, id).toBeTruthy()
      expect(await topBandDeviation(box), `${id} at zoom ${z}`).toBeLessThanOrEqual(2)
    }
  })
}
