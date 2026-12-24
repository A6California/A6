/**
 * A longer PDF comes in whole: ten pages of mixed sizes land as readable
 * pages, in order, and are saved in the folder.
 *
 * The PDF is made here, in the test: ten pages of seven different sizes
 * (A4, Letter, A4 on its side, a small square, A3, A5, a tall receipt, a wide
 * banner, Letter on its side). Each page shows its number in large type and,
 * along the top, as many black squares as its number, so page 7 carries seven
 * squares. The squares can be counted in the stored picture without reading
 * text, which is how this spec knows which page is which.
 *
 * It is imported the way a person does it, through the board's PDF input,
 * onto a board of its own. PDF.js runs in the browser from the app's own
 * files; nothing is fetched from the web and no model is used.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'

// name, width and height in points (1/72 inch), as the PDF stores them.
const PAGES = [
  ['A4', 595.28, 841.89],
  ['Letter', 612, 792],
  ['A4 on its side', 841.89, 595.28],
  ['Square', 288, 288],
  ['A3', 841.89, 1190.55],
  ['A5', 419.53, 595.28],
  ['A4', 595.28, 841.89],
  ['Receipt', 216, 576],
  ['Banner', 720, 288],
  ['Letter on its side', 792, 612],
]

// The import draws a page at twice its printed size, or smaller so that its
// long side is 1800 pixels (src/utils/pdfToImages.js).
const LONG_SIDE_CAP = 1800
const MOST_ZOOM = 2
const drawnAt = (w, h) => Math.min(LONG_SIDE_CAP / Math.max(w, h), MOST_ZOOM)
// Readable: every page is drawn at 1.5 times its printed size or more, which
// is 108 dots per inch or better. Here the smallest is A3, at about 1.51.
const READABLE_ZOOM = 1.5

/** A ten-page PDF with mixed page sizes, printed by the test browser. */
async function tenPagePdf(browser) {
  const css = PAGES.map(([, w, h], i) => `@page p${i + 1} { size: ${w}pt ${h}pt; margin: 0 }`).join('\n')
  const body = PAGES.map(([name, w, h], i) => {
    const W = (w * 96) / 72
    const H = (h * 96) / 72
    const s = W / 25
    const squares = Array.from({ length: i + 1 }, (_, k) =>
      `<i style="left:${s * (1 + 2 * k)}px;top:${s}px;width:${s}px;height:${s}px"></i>`).join('')
    return `<section style="page:p${i + 1};width:${W}px;height:${H - 2}px">${squares}`
      + `<b style="font-size:${Math.min(W, H) / 3}px">${i + 1}</b><small>Page ${i + 1}, ${name}</small></section>`
  }).join('')
  const html = `<style>${css}\n* { margin: 0 }
    section { position: relative; overflow: hidden; break-after: page }
    i { position: absolute; background: #000 }
    b { position: absolute; left: 10%; top: 30%; font-family: sans-serif }
    small { position: absolute; left: 10%; bottom: 10%; font: 20px sans-serif }</style>${body}`
  const printer = await browser.newPage()
  try {
    await printer.setContent(html)
    return await printer.pdf({ preferCSSPageSize: true, printBackground: true })
  } finally {
    await printer.close()
  }
}

/** The page sizes the PDF really holds, in points, read from its MediaBoxes. */
function pageSizesIn(pdf) {
  return [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)]
    .map((m) => ({ w: Number(m[1]), h: Number(m[2]) }))
}

async function newBoard(request, title) {
  const res = await request.post('/api/canvas/create', { data: { title } })
  expect(res.ok()).toBe(true)
  return res.json()
}

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

/** The PDF's pages on the open board, top to bottom. */
const pdfPagesOn = (page, fileName) => page.evaluate((name) =>
  Object.values(window.__canvasStore?.().shapes || {})
    .filter((shape) => shape.type === 'image' && String(shape.props?.alt || '').startsWith(`${name} page `))
    .sort((a, b) => a.y - b.y)
    .map((shape) => ({ x: shape.x, y: shape.y, w: shape.w, h: shape.h, alt: shape.props.alt, src: shape.props.src })), fileName)

const stored = (pages) => pages.filter((p) => /^a6-asset:\/\/[a-f0-9]{64}$/.test(p.src))

/**
 * Look at one stored page picture: its size in pixels, and how many black
 * squares run along its top (the page's number).
 */
const lookAt = (page, src) => page.evaluate(async (href) => {
  const img = new Image()
  img.src = href
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const g = canvas.getContext('2d')
  g.drawImage(img, 0, 0)
  // The squares are W/25 wide and sit W/25 from the top: scan through their middle.
  const y = Math.round((img.naturalWidth / 25) * 1.5)
  const row = g.getImageData(0, y, img.naturalWidth, 1).data
  let squares = 0
  let inDark = false
  for (let x = 0; x < img.naturalWidth; x += 1) {
    const dark = (row[x * 4] + row[x * 4 + 1] + row[x * 4 + 2]) / 3 < 100
    if (dark && !inDark) squares += 1
    inDark = dark
  }
  return { width: img.naturalWidth, height: img.naturalHeight, squares }
}, `/a6-asset/${src.slice('a6-asset://'.length)}`)

test('a ten-page PDF with mixed page sizes lands as readable pages, in order, saved in the folder', async ({ browser, page, request }) => {
  test.setTimeout(180_000)
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  // The PDF really has ten pages, of the sizes listed.
  const pdf = await tenPagePdf(browser)
  const sizes = pageSizesIn(pdf)
  expect(sizes).toHaveLength(10)
  sizes.forEach((size, i) => {
    expect(Math.abs(size.w - PAGES[i][1]), `page ${i + 1} width`).toBeLessThan(1)
    expect(Math.abs(size.h - PAGES[i][2]), `page ${i + 1} height`).toBeLessThan(1)
  })

  // A board of its own, opened the way a person opens it.
  const board = await newBoard(request, `Long PDF ${Date.now()}`)
  await page.goto(board.href)
  await ready(page)

  // The person picks the PDF.
  const fileName = 'ten-pages.pdf'
  await page.locator('input[accept*="pdf"]').setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: pdf })

  // All ten pages land, and each is stored in the folder as a picture.
  await expect.poll(async () => stored(await pdfPagesOn(page, fileName)).length, { timeout: 120_000 }).toBe(10)
  const pages = await pdfPagesOn(page, fileName)

  // Top to bottom they are pages 1 to 10, in one column, none on top of another.
  expect(pages.map((p) => p.alt)).toEqual(PAGES.map((_, i) => `${fileName} page ${i + 1}`))
  const middle = pages[0].x + pages[0].w / 2
  pages.forEach((p, i) => {
    expect(Math.abs(p.x + p.w / 2 - middle), `page ${i + 1} sits in the same column`).toBeLessThan(1)
    if (i > 0) expect(p.y, `page ${i + 1} starts below page ${i}`).toBeGreaterThanOrEqual(pages[i - 1].y + pages[i - 1].h)
  })

  // Each page keeps its own shape, and is drawn large enough to read.
  pages.forEach((p, i) => {
    const { w, h } = sizes[i]
    const zoom = drawnAt(w, h)
    expect(zoom, `page ${i + 1} is drawn at ${READABLE_ZOOM}x or more`).toBeGreaterThanOrEqual(READABLE_ZOOM)
    // Within a pixel: the drawing rounds down to whole pixels.
    expect(Math.abs(p.w - w * zoom), `page ${i + 1} width on the board`).toBeLessThanOrEqual(1)
    expect(Math.abs(p.h - h * zoom), `page ${i + 1} height on the board`).toBeLessThanOrEqual(1)
  })

  // The stored pictures are those pages, at that size: count the squares on each.
  for (const [i, p] of pages.entries()) {
    const res = await page.request.get(`/a6-asset/${p.src.slice('a6-asset://'.length)}`)
    expect(res.ok(), `page ${i + 1} is served`).toBe(true)
    expect(res.headers()['content-type']).toBe('image/jpeg')
    const seen = await lookAt(page, p.src)
    expect(seen, `stored picture of page ${i + 1}`).toEqual({ width: p.w, height: p.h, squares: i + 1 })
  }
  await expect(page.locator('.nce-shape[data-type="image"]').first()).toBeVisible()
  // A picture of the whole column, for the person reviewing.
  await page.evaluate(() => window.__canvasStore().zoomToFit())
  await expect(page.locator('.nce-shape[data-type="image"]')).toHaveCount(10)
  await page.screenshot({ path: 'test-results/pdf-import-long-after.png' })

  // The folder holds the ten pictures and a board file that lists them in order.
  for (const p of pages) {
    const hash = p.src.slice('a6-asset://'.length)
    expect((await stat(join(VAULT, 'assets', `${hash}.jpg`))).size).toBeGreaterThan(0)
  }
  const fromFolder = async () => {
    try {
      const doc = JSON.parse(await readFile(join(VAULT, 'canvases', 'projects', `${board.id}.json`), 'utf8'))
      return Object.values(doc.shapes || {})
        .filter((shape) => shape.type === 'image' && String(shape.props?.alt || '').startsWith(`${fileName} page `))
        .sort((a, b) => a.y - b.y)
        .map((shape) => shape.props.src)
    } catch {
      return []
    }
  }
  await expect.poll(fromFolder, { timeout: 20_000 }).toEqual(pages.map((p) => p.src))

  // A browser that remembers nothing opens the board and finds the ten pages, in order.
  const fresh = await browser.newContext()
  try {
    const second = await fresh.newPage()
    await second.goto(board.href)
    await ready(second)
    await expect.poll(async () => (await pdfPagesOn(second, fileName)).map((p) => p.src), { timeout: 20_000 })
      .toEqual(pages.map((p) => p.src))
  } finally {
    await fresh.close()
  }

  expect(pageErrors).toEqual([])
})
