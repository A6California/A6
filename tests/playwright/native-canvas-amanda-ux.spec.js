/**
 * Amanda session canvas UX — note margins, text clipping, export, line grab.
 * Target: /canvas-bench. Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page.close() })

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

test('card notes keep a generous left margin', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'ux-card-margin',
      type: 'note',
      x: 80,
      y: 80,
      w: 280,
      h: 160,
      props: {
        content: 'A left edge that can take a breath.',
        variant: 'card',
        color: '#F5CA49',
        textAlign: 'left',
        fontSize: 16,
      },
    })
  })
  await page.waitForTimeout(250)

  const pad = await page.evaluate(() => {
    const body = document.querySelector('.nce-shape[data-id="ux-card-margin"] .nce-note__body')
    if (!body) return null
    const cs = getComputedStyle(body)
    return {
      left: parseFloat(cs.paddingLeft),
      right: parseFloat(cs.paddingRight),
      top: parseFloat(cs.paddingTop),
      bottom: parseFloat(cs.paddingBottom),
    }
  })
  expect(pad).toBeTruthy()
  expect(pad.left).toBeGreaterThanOrEqual(28)
  // Even 32px margins since the paper card (6 Dec); the left is never the narrow side.
  expect(pad.left).toBeGreaterThanOrEqual(pad.right)
  expect(pad.right).toBeGreaterThanOrEqual(18)
  expect(pad.top).toBeGreaterThanOrEqual(16)
  expect(pad.bottom).toBeGreaterThanOrEqual(16)
  // Still a note: horizontal padding stays under a third of a 280px card.
  expect(pad.left + pad.right).toBeLessThan(90)
})

test('sticky notes keep generous, equal side margins', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'ux-sticky-margin',
      type: 'note',
      x: 80,
      y: 80,
      w: 240,
      h: 240,
      props: {
        content: 'Deep breath',
        variant: 'sticky',
        color: '#F5CA49',
        textAlign: 'left',
        fontSize: 28,
        fontFamily: 'serif',
      },
    })
  })
  await page.waitForTimeout(250)

  const pad = await page.evaluate(() => {
    const body = document.querySelector('.nce-shape[data-id="ux-sticky-margin"] .nce-note__body')
    if (!body) return null
    const cs = getComputedStyle(body)
    return {
      left: parseFloat(cs.paddingLeft),
      right: parseFloat(cs.paddingRight),
    }
  })
  // Generous on both sides, and equal, so centered text sits on the note's center.
  expect(pad.left).toBeGreaterThanOrEqual(30)
  expect(pad.right).toBe(pad.left)
  expect(pad.left + pad.right).toBeLessThan(120)
})

test('zoomed text keeps descenders inside the box', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'ux-descenders',
      type: 'text',
      x: 80,
      y: 120,
      w: 420,
      h: 36,
      props: {
        content: 'going up quickly',
        fontSize: 36,
        lineHeight: 1.2,
      },
    })
    store.setCamera({ x: 0, y: 0, z: 2 })
  })
  await page.waitForTimeout(400)

  const metrics = await page.evaluate(() => {
    const shapeEl = document.querySelector('.nce-shape[data-id="ux-descenders"]')
    const textEl = shapeEl?.querySelector('.nce-text__content, .ProseMirror')
    if (!shapeEl || !textEl) return null
    const range = document.createRange()
    range.selectNodeContents(textEl)
    const ink = range.getBoundingClientRect()
    const box = shapeEl.getBoundingClientRect()
    return { gap: box.bottom - ink.bottom, boxH: box.height, inkH: ink.height }
  })
  expect(metrics).toBeTruthy()
  expect(metrics.inkH).toBeGreaterThan(10)
  expect(metrics.gap).toBeGreaterThan(1)
})

test('export keeps a selected line with the notes', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux-export-note',
      type: 'note',
      x: 80,
      y: 80,
      w: 200,
      h: 120,
      props: { content: 'Note', variant: 'card', color: '#F5CA49' },
    })
    store.addShape({
      id: 'ux-export-line',
      type: 'line',
      x: 300,
      y: 130,
      w: 180,
      h: 12,
      props: {
        points: [{ x: 4, y: 6 }, { x: 176, y: 6 }],
        spline: 'line',
        color: '#111111',
        strokeWidth: 4,
      },
    })
    store.setSelection(['ux-export-note', 'ux-export-line'])
  })
  await page.waitForTimeout(300)

  const dark = await page.evaluate(async () => {
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const blob = await captureSelectionAsPng(['ux-export-note', 'ux-export-line'], { scale: 1 })
    if (!blob) return { error: 'no blob' }
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let ink = 0
    const rightStart = Math.floor(width * 0.55)
    for (let y = 0; y < height; y++) {
      for (let x = rightStart; x < width; x++) {
        const i = (y * width + x) * 4
        if (data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80) ink += 1
      }
    }
    return { bytes: blob.size, ink, width, height }
  })
  expect(dark.bytes).toBeGreaterThan(1000)
  expect(dark.ink).toBeGreaterThan(20)
})

test('a thin line can be grabbed off the ink and dragged', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux-thin-line',
      type: 'line',
      x: 480,
      y: 640,
      w: 220,
      h: 8,
      props: {
        points: [{ x: 0, y: 4 }, { x: 220, y: 4 }],
        spline: 'line',
        color: '#2A2928',
        strokeWidth: 1,
      },
    })
  })
  await page.waitForTimeout(200)

  const start = await page.evaluate(() => {
    const store = window.__canvasStore()
    const line = store.shapes['ux-thin-line']
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const { x: cx, y: cy, z } = store.camera
    return {
      x: root.left + (line.x + 110 + cx) * z,
      y: root.top + (line.y + 4 + cy) * z,
      y0: line.y,
    }
  })

  // 10px above the 1px stroke — not on the ink, and not on a shape.
  await page.mouse.move(start.x, start.y - 10)
  await page.mouse.down()
  await page.mouse.move(start.x, start.y + 36, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await page.evaluate(() => window.__canvasStore().shapes['ux-thin-line'])
  expect(after.y).toBeGreaterThan(start.y0 + 8)
  expect(after.props.points[1].y).toBe(4)
})

test('a bound arrow can be dragged off its shapes', async () => {
  await resetCanvas()
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux-arrow-a',
      type: 'note',
      x: 80,
      y: 80,
      w: 140,
      h: 90,
      props: { content: 'A', variant: 'card', color: '#F5CA49' },
    })
    store.addShape({
      id: 'ux-arrow-b',
      type: 'note',
      x: 360,
      y: 80,
      w: 140,
      h: 90,
      props: { content: 'B', variant: 'card', color: '#F5CA49' },
    })
    store.addShape({
      id: 'ux-bound-arrow',
      type: 'arrow',
      x: 200,
      y: 110,
      w: 160,
      h: 8,
      props: {
        startX: 0,
        startY: 0,
        endX: 160,
        endY: 0,
        startBinding: { shapeId: 'ux-arrow-a' },
        endBinding: { shapeId: 'ux-arrow-b' },
        routing: 'direct',
        color: '#2A2928',
        strokeWidth: 2,
        arrowheadEnd: 'arrow',
      },
    })
  })
  await page.waitForTimeout(250)

  const start = await page.evaluate(() => {
    const store = window.__canvasStore()
    const arrow = store.shapes['ux-bound-arrow']
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const { x: cx, y: cy, z } = store.camera
    return {
      // Press on the drawn line (between the notes' centres). The bench has
      // other notes under this spot, and over a shape the press must hit the ink.
      x: root.left + (arrow.x + arrow.w / 2 + cx) * z,
      y: root.top + (80 + 90 / 2 + cy) * z,
      y0: arrow.y,
    }
  })

  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x, start.y + 50, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await page.evaluate(() => window.__canvasStore().shapes['ux-bound-arrow'])
  expect(after.props.startBinding).toBeFalsy()
  expect(after.props.endBinding).toBeFalsy()
  expect(after.y).toBeGreaterThan(start.y0 + 8)
})

test('export highlight follows the marked words', async ({ browser }) => {
  // Drawn at 2x like the export, so the canvas can be measured the same way.
  const hl = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  await hl.goto(BENCH_URL)
  await hl.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  // The bench lays out its own board once it opens; add the text after that.
  const html = '<p>Capture runs after a turn completes and never blocks the session. Grok reviews the <mark style="background-color:#ffffff;color:#1a1a1a">finished turn, writes anything worth keeping as a markdown note, and continues.</mark> Over time, notes fold into topic files.</p>'
  await hl.evaluate((html) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux-hl-wrap',
      type: 'text',
      x: 40,
      y: 40,
      w: 480,
      h: 220,
      props: {
        fontSize: 22,
        lineHeight: 1.45,
        content: 'Capture runs after a turn completes',
        htmlContent: html,
      },
    })
  }, html)
  await expect.poll(() => hl.evaluate(() => Boolean(document.querySelector('.nce-shape[data-id="ux-hl-wrap"] mark')))).toBe(true)
  await hl.evaluate(() => document.fonts.ready)

  // The canvas itself, only this text on plain paper.
  await hl.waitForTimeout(300)
  const box = await hl.evaluate(() => {
    const r = document.querySelector('.nce-shape[data-id="ux-hl-wrap"]').getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  })
  const canvasShot = (await hl.screenshot({
    clip: box,
    animations: 'disabled',
    style: '.nce-grid-layer, [class*="toolbar"] { display: none !important } .nce-root > *:not(:has(.nce-shape[data-id="ux-hl-wrap"])), .nce-shape:not([data-id="ux-hl-wrap"]), .nce-shape:not([data-id="ux-hl-wrap"]) * { visibility: hidden !important }',
  })).toString('base64')

  const measure = (fromCanvas) => hl.evaluate(async ([fromCanvas, canvasShot]) => {
    const el = document.querySelector('.nce-shape[data-id="ux-hl-wrap"]')
    const liveText = el?.innerText || ''
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const blob = fromCanvas
      ? await (await fetch(`data:image/png;base64,${canvasShot}`)).blob()
      : await captureSelectionAsPng(['ux-hl-wrap'], { scale: 2 })
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const isYellow = (i) => {
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      return r > 220 && g > 170 && g < 230 && b < 140 && (g - b) > 50
    }
    const isDark = (i) => data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80
    const bands = []
    for (let y = 0; y < height; y++) {
      let n = 0
      let x0 = width
      let x1 = 0
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (!isYellow(i)) continue
        n += 1
        if (x < x0) x0 = x
        if (x > x1) x1 = x
      }
      if (n < 8) continue
      const prev = bands[bands.length - 1]
      if (prev && y <= prev.y1 + 2) {
        prev.y1 = y
        prev.x0 = Math.min(prev.x0, x0)
        prev.x1 = Math.max(prev.x1, x1)
      } else {
        bands.push({ y0: y, y1: y, x0, x1 })
      }
    }
    const first = bands[0]
    let darkInLeftHalf = 0
    if (first) {
      const mid = first.x0 + (first.x1 - first.x0) * 0.45
      for (let y = first.y0; y <= first.y1; y++) {
        for (let x = first.x0; x < mid; x++) {
          if (isDark((y * width + x) * 4)) darkInLeftHalf += 1
        }
      }
    }
    // A letter sits on the baseline when yellow is above the ink and still
    // below it (the em descent). Hanging ink is the old miss.
    let surrounded = 0
    let hanging = 0
    const seen = new Set()
    for (const band of bands) {
      for (let x = band.x0; x <= band.x1; x += 2) {
        if (seen.has(x)) continue
        let run = null
        const runs = []
        for (let y = Math.max(0, band.y0 - 4); y <= Math.min(height - 1, band.y1 + 16); y++) {
          if (isDark((y * width + x) * 4)) {
            if (!run) run = [y, y]
            else run[1] = y
          } else if (run) {
            if (run[1] - run[0] >= 12) runs.push(run)
            run = null
          }
        }
        if (run && run[1] - run[0] >= 12) runs.push(run)
        for (const [y0, y1] of runs) {
          let above = false
          let below = false
          for (let y = y0 - 1; y >= Math.max(0, y0 - 14); y--) {
            if (isYellow((y * width + x) * 4)) { above = true; break }
          }
          for (let y = y1 + 1; y <= Math.min(height - 1, y1 + 14); y++) {
            if (isYellow((y * width + x) * 4)) { below = true; break }
          }
          if (above && below) surrounded += 1
          else if (above && !below) hanging += 1
          seen.add(x)
        }
      }
    }
    const padDeltas = []
    for (const band of bands) {
      const cols = []
      for (let x = band.x0; x <= band.x1; x++) {
        let top = -1
        let bot = -1
        for (let y = band.y0; y <= band.y1; y++) {
          if (!isDark((y * width + x) * 4)) continue
          if (top < 0) top = y
          bot = y
        }
        if (top >= 0 && bot - top >= 8) cols.push([top, bot])
      }
      if (cols.length < 8) continue
      const minTop = Math.min(...cols.map((c) => c[0]))
      const maxBot = Math.max(...cols.map((c) => c[1]))
      const above = cols.filter((c) => c[0] <= minTop + 1 && c[1] <= maxBot - 8).map((c) => c[0] - band.y0)
      const below = cols.filter((c) => c[1] >= maxBot - 1).map((c) => band.y1 - c[1])
      if (above.length < 3 || below.length < 3) continue
      above.sort((a, b) => a - b)
      below.sort((a, b) => a - b)
      const aboveMed = above[above.length >> 1]
      const belowMed = below[below.length >> 1]
      // Skip a line whose lowest ink is only x-height. A descender
      // and an ascender both leave a short yellow pad.
      if (aboveMed > 12 || belowMed > 12) continue
      padDeltas.push(belowMed - aboveMed)
    }
    return { liveText, bands, darkInLeftHalf, surrounded, hanging, width, height, padDeltas }
  }, [fromCanvas, canvasShot])
  const result = await measure(false)
  const onCanvas = await measure(true)
  await hl.close()

  expect(result.liveText).toContain('finished turn')
  expect(result.bands.length).toBeGreaterThanOrEqual(2)
  const tallest = Math.max(...result.bands.map((b) => b.y1 - b.y0))
  expect(tallest).toBeLessThan(80)
  expect(result.bands[0].x1 - result.bands[0].x0).toBeLessThan(result.bands[1].x1 - result.bands[1].x0)
  expect(result.darkInLeftHalf).toBeGreaterThan(15)
  expect(result.surrounded).toBeGreaterThan(20)
  expect(result.hanging).toBe(0)
  expect(result.padDeltas.length).toBeGreaterThan(0)
  // The export draws the canvas itself (since 6 Dec), so the bar sits around the
  // words as it does on the canvas: within 2 px (4 at 2x) on every line measured.
  expect(result.padDeltas.length).toBe(onCanvas.padDeltas.length)
  result.padDeltas.forEach((delta, i) => expect(Math.abs(delta - onCanvas.padDeltas[i])).toBeLessThanOrEqual(4))
})
