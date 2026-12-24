/**
 * Native Canvas — Line z-order
 *
 * Regression for: "Send to back" on a line had no visible effect and lines
 * always drew in front of sticky notes. Lines used to paint in their own SVG
 * layer above every shape, and their hit targets sat above shapes too, so a
 * click on a sticky over a line grabbed the line.
 *
 * Run: npx playwright test tests/playwright/native-line-zorder.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

const LINE_RGB = [230, 20, 20]

// A sticky with a thick red horizontal line drawn across its middle, line on top.
async function seedScenario() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const st = window.__canvasStore()
    Object.keys(st.shapes).forEach(id => st.deleteShape(id))
    st.setSelection([])
    st.setCamera({ x: 0, y: 0, z: 1 })
    st.addShape({
      id: 'lz-sticky', type: 'note', x: 400, y: 260, w: 260, h: 260, zIndex: 5,
      props: { variant: 'sticky', color: 'yellow', content: 'amanda', fontSize: 20 },
    })
    st.addShape({
      id: 'lz-line', type: 'line', x: 240, y: 380, w: 580, h: 20, zIndex: 10,
      props: {
        points: [{ x: 0, y: 10 }, { x: 580, y: 10 }],
        spline: 'line', color: 'rgb(230, 20, 20)', strokeWidth: 8, dash: 'solid',
      },
    })
  })
  await page.waitForTimeout(300)
}

/** Screen points: one on the line inside the sticky, one on the line outside it. */
async function probePoints() {
  const box = await page.locator('.nce-shape[data-id="lz-sticky"]').boundingBox()
  const cam = await page.evaluate(() => window.__canvasStore().camera)
  const root = await page.locator('.nce-root').boundingBox()
  const lineY = root.y + (390 + cam.y) * cam.z
  return {
    inside: { x: box.x + box.width * 0.8, y: lineY },
    outside: { x: root.x + (290 + cam.x) * cam.z, y: lineY },
  }
}

async function pixelAt({ x, y }) {
  await page.mouse.move(5, 5)
  await page.waitForTimeout(100)
  const buf = await page.screenshot({ clip: { x: Math.round(x) - 1, y: Math.round(y) - 1, width: 3, height: 3 } })
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(1, 1, 1, 1).data
    return [d[0], d[1], d[2]]
  }, buf.toString('base64'))
}

function isLineInk(rgb) {
  return rgb.every((v, i) => Math.abs(v - LINE_RGB[i]) < 40)
}

async function openShapeMenu(point) {
  await page.mouse.click(point.x, point.y)
  await page.waitForTimeout(150)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.waitForSelector('.nce-context-menu', { timeout: 3000 })
}

/** Leave the line where the menu's Send to back puts it: the same board rule, without opening the menu. */
async function sendLineToBack() {
  await page.evaluate(async () => {
    const { shapesSentToBack } = await import('/src/canvas-engine/core/boardRules.js')
    window.__canvasStore().applyBoardRule('Send to back', board => ({ shapes: shapesSentToBack(board, ['lz-line']) }))
  })
}

async function selected() {
  return page.evaluate(() => [...window.__canvasStore().selectedIds])
}

test('a new line draws over the sticky it crosses', async () => {
  await seedScenario()
  const { inside, outside } = await probePoints()
  expect(isLineInk(await pixelAt(inside))).toBe(true)
  expect(isLineInk(await pixelAt(outside))).toBe(true)
})

test('Send to back puts the line under the sticky', async () => {
  await seedScenario()
  const { inside, outside } = await probePoints()

  await openShapeMenu(outside)
  expect(await selected()).toEqual(['lz-line'])
  await page.locator('.nce-context-menu__item', { hasText: 'Send to back' }).click()
  await page.waitForTimeout(250)

  const z = await page.evaluate(() => {
    const s = window.__canvasStore().shapes
    return { line: s['lz-line'].zIndex, sticky: s['lz-sticky'].zIndex }
  })
  expect(z.line).toBeLessThan(z.sticky)

  // Covered by the sticky inside it, still visible on open canvas.
  expect(isLineInk(await pixelAt(inside))).toBe(false)
  expect(isLineInk(await pixelAt(outside))).toBe(true)
})

test('a click on the sticky over a sent-back line selects the sticky', async () => {
  // Same state the menu leaves: line at the back and still selected.
  await seedScenario()
  await sendLineToBack()
  await page.evaluate(() => window.__canvasStore().setSelection(['lz-line']))
  await page.waitForTimeout(200)
  const { inside } = await probePoints()

  // The topmost element at that point is the sticky, not a line hit target.
  const top = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return {
      id: el?.closest('.nce-shape[data-id]')?.dataset.id ?? el?.closest('[data-id]')?.dataset.id ?? null,
      tag: `${el?.tagName}.${el?.getAttribute('class')}`,
    }
  }, inside)
  expect(top.id, top.tag).toBe('lz-sticky')

  await page.mouse.click(inside.x, inside.y)
  await page.waitForTimeout(200)
  expect(await selected()).toEqual(['lz-sticky'])
})

test('the open part of a sent-back line is still selectable and draggable', async () => {
  const { outside } = await probePoints()
  await page.mouse.click(outside.x, outside.y)
  await page.waitForTimeout(200)
  expect(await selected()).toEqual(['lz-line'])

  const before = await page.evaluate(() => window.__canvasStore().shapes['lz-line'].x)
  await page.mouse.move(outside.x, outside.y)
  await page.mouse.down()
  await page.mouse.move(outside.x - 20, outside.y + 30, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const after = await page.evaluate(() => window.__canvasStore().shapes['lz-line'])
  expect(after.x).toBeLessThan(before)
  expect(after.zIndex).toBeLessThan(await page.evaluate(() => window.__canvasStore().shapes['lz-sticky'].zIndex))
})

test('Bring to front puts the line back over the sticky', async () => {
  await seedScenario()
  const { inside, outside } = await probePoints()
  await sendLineToBack()
  await page.waitForTimeout(200)
  expect(isLineInk(await pixelAt(inside))).toBe(false)

  await openShapeMenu(outside)
  await page.locator('.nce-context-menu__item', { hasText: 'Bring to front' }).click()
  await page.waitForTimeout(250)
  expect(isLineInk(await pixelAt(inside))).toBe(true)

  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await page.mouse.click(inside.x, inside.y)
  await page.waitForTimeout(200)
  expect(await selected()).toEqual(['lz-line'])
})

/**
 * Export the sticky + line selection and read the pixel where the line crosses
 * the sticky (page point 600,390) in the PNG export, the visual-checkpoint
 * capture, and the SVG export.
 */
async function exportedInk() {
  return page.evaluate(async () => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const png = await import('/src/canvas-engine/export/pngExporter.js')
    const { serializeSelectionAsSvg } = await import('/src/canvas-engine/export/svgSerializer.js')
    const ids = ['lz-sticky', 'lz-line']
    const { bounds } = resolveExportSet(ids)
    const probe = { x: 600, y: 390 }

    const pixel = async (src, scale, pad) => {
      const img = new Image()
      img.src = src
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const padding = pad ?? (img.naturalWidth / scale - bounds.w) / 2
      const x = Math.round((probe.x - bounds.x + padding) * scale)
      const y = Math.round((probe.y - bounds.y + padding) * scale)
      const d = ctx.getImageData(x, y, 1, 1).data
      return [d[0], d[1], d[2]]
    }

    const blob = await png.captureSelectionAsPng(ids, { scale: 1 })
    const blobUrl = URL.createObjectURL(blob)
    const pngExport = await pixel(blobUrl, 1)
    URL.revokeObjectURL(blobUrl)

    const cap = await png.captureShapesAsPngDataUrl(ids, { scale: 1, maxChars: 50_000_000 })
    const checkpoint = await pixel(cap.dataUrl, 1, 0)

    const svg = serializeSelectionAsSvg(ids)
    const lineAt = svg.indexOf('stroke="rgb(230, 20, 20)"')
    const noteAt = svg.indexOf('amanda')
    return { pngExport, checkpoint, svgLineAfterNote: lineAt > noteAt, svgHasLine: lineAt > -1 }
  })
}

test('PNG and SVG exports keep the line under a sticky after Send to back', async () => {
  await seedScenario()
  const front = await exportedInk()
  expect(front.svgHasLine).toBe(true)
  expect(front.svgLineAfterNote).toBe(true)
  expect(isLineInk(front.pngExport)).toBe(true)
  expect(isLineInk(front.checkpoint)).toBe(true)

  await sendLineToBack()
  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await page.waitForTimeout(250)
  const back = await exportedInk()
  expect(back.svgHasLine).toBe(true)
  expect(back.svgLineAfterNote).toBe(false)
  expect(isLineInk(back.pngExport)).toBe(false)
  expect(isLineInk(back.checkpoint)).toBe(false)
})

test('Send backward and Bring forward step the line past the sticky', async () => {
  await seedScenario()
  const { inside, outside } = await probePoints()

  await openShapeMenu(outside)
  await page.locator('.nce-context-menu__item', { hasText: 'Send backward' }).click()
  await page.waitForTimeout(250)
  expect(isLineInk(await pixelAt(inside))).toBe(false)

  await openShapeMenu(outside)
  await page.locator('.nce-context-menu__item', { hasText: 'Bring forward' }).click()
  await page.waitForTimeout(250)
  expect(isLineInk(await pixelAt(inside))).toBe(true)
})
