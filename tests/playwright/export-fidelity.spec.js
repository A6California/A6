/**
 * Export fidelity — what you download is what the canvas shows.
 *
 * One board with every look that has drifted before (shadows, the serif
 * sticky, Inter text, shape labels, an arrow, a document with orange list
 * bullets, a vault image, a pen stroke, a frame) is exported as SVG and as
 * PNG through the same calls the Export popover and Copy as image use. Each
 * export is drawn and compared pixel by pixel with a screenshot of the live
 * canvas. The SVG is also opened on its own, as a file, the way Finder,
 * Preview or a browser tab opens it: it must parse as XML, carry its fonts
 * and images inside, and still look like the canvas.
 *
 * Old exporter on this board: SVG did not open at all (invalid XML); PNG
 * differed on ~1.3% of pixels. Today both differ on well under 1%.
 *
 * Target: /canvas-bench?test=1 (no fixtures). Shared page.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { proofPath } from './helpers/proof.js'

const PAD = 32
// A pixel "differs" when its RGB channels differ by more than this in sum (0–765).
const PIXEL_TOLERANCE = 48
// Share of pixels allowed to differ: antialiasing at glyph and shape edges.
const MAX_DIFFERING = 0.01
// The browser can place exported text a pixel from where the canvas does; within
// 2 px counts as the same picture (Espen, 7 Dec).
const REACH = 2

const SCENE = [
  { id: 'xf-frame', type: 'frame', x: 40, y: 40, w: 560, h: 330, props: { label: 'Planning' } },
  { id: 'xf-note-y', type: 'note', x: 70, y: 90, w: 220, h: 150, parentId: 'xf-frame', props: { content: 'Yellow note\nWith two lines of text', color: 'yellow' } },
  { id: 'xf-note-b', type: 'note', x: 330, y: 90, w: 220, h: 150, parentId: 'xf-frame', props: { content: 'Blue note', color: 'blue' } },
  { id: 'xf-sticky', type: 'note', x: 660, y: 60, w: 200, h: 200, props: { content: 'hello\nworld,\nthis is me', color: 'yellow', variant: 'sticky', fontFamily: 'serif', textAlign: 'center', fontSize: 30 } },
  { id: 'xf-sticky-2', type: 'note', x: 900, y: 60, w: 200, h: 200, rotation: 4, props: { content: 'Ship it', color: 'pink', variant: 'sticky', fontSize: 28 } },
  { id: 'xf-title', type: 'text', x: 70, y: 420, w: 360, h: 50, props: { content: 'Board title in Inter', fontSize: 28, color: 'rgba(0,0,0,0.85)' } },
  { id: 'xf-serif', type: 'text', x: 70, y: 480, w: 360, h: 40, props: { content: 'A quieter serif line', fontSize: 18, fontFamily: 'serif', color: 'rgba(0,0,0,0.6)' } },
  { id: 'xf-box', type: 'primitive', x: 480, y: 420, w: 160, h: 100, props: { geo: 'rectangle', label: 'Box', fill: '#7BB3D6', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5, borderRadius: 12 } },
  { id: 'xf-oval', type: 'primitive', x: 680, y: 420, w: 140, h: 100, props: { geo: 'ellipse', label: 'Oval', fill: '#F5CA49', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5 } },
  { id: 'xf-diamond', type: 'primitive', x: 860, y: 410, w: 130, h: 120, props: { geo: 'diamond', fill: '#8ECFA0', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5 } },
  { id: 'xf-arrow', type: 'arrow', x: 0, y: 0, props: { startX: 0, startY: 0, endX: 100, endY: 0, startBinding: { shapeId: 'xf-box' }, endBinding: { shapeId: 'xf-oval' }, color: '#2A2929', strokeWidth: 1.5, arrowheadStart: 'none', arrowheadEnd: 'arrow', bend: 0 } },
  { id: 'xf-doc', type: 'document', x: 70, y: 580, w: 420, h: 260, props: { content: '<h2>Document heading</h2><p>Body text with <strong>bold</strong> and <em>italic</em> words.</p><ul><li><p>First point</p></li><li><p>Second point</p></li></ul><ol><li><p>Numbered</p></li></ol>' } },
  { id: 'xf-image', type: 'image', x: 540, y: 580, w: 260, h: 180, props: { src: '__IMG__', naturalW: 520, naturalH: 360 } },
  { id: 'xf-ink', type: 'draw', x: 860, y: 600, w: 200, h: 120, props: { tool: 'draw', color: '#2b6cb0', size: 4, points: [[0, 60], [40, 10], [80, 90], [120, 20], [160, 100], [200, 40]].map(([x, y]) => ({ x, y, z: 0.5 })) } },
]
const IDS = SCENE.map(s => s.id)

let page
let liveShot

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

  // A photo-like picture in the vault, so the export must embed a vault asset.
  const href = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 520
    c.height = 360
    const g = c.getContext('2d')
    const gr = g.createLinearGradient(0, 0, 520, 360)
    gr.addColorStop(0, '#f6d365')
    gr.addColorStop(1, '#2b6cb0')
    g.fillStyle = gr
    g.fillRect(0, 0, 520, 360)
    g.fillStyle = '#fff'
    g.beginPath()
    g.arc(160, 140, 70, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = '#c53030'
    g.fillRect(300, 200, 150, 100)
    const res = await fetch('/api/images/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileData: c.toDataURL('image/png') }),
    })
    return (await res.json()).href
  })
  expect(href).toMatch(/^a6-asset:\/\//)

  await page.evaluate(({ scene, href }) => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setCamera?.({ x: 0, y: 0, z: 1 })
    for (const s of scene) {
      const shape = structuredClone(s)
      if (shape.props?.src === '__IMG__') shape.props.src = href
      store.addShape(shape)
    }
  }, { scene: SCENE, href })
  await page.waitForFunction((ids) => ids.every(id => document.querySelector(`[data-id="${id}"]`)), IDS)
  await page.waitForFunction(() => [...document.querySelectorAll('.nce-shape img')].every(img => img.complete && img.naturalWidth > 0))
  await page.evaluate(() => document.fonts.ready)

  liveShot = await shootLiveCanvas()
  fs.writeFileSync(proofPath('export-fidelity-live.png'), liveShot)
})

test.afterAll(async () => { await page?.close() })

/** The canvas itself, cropped to the export area, without grid or chrome. */
async function shootLiveCanvas() {
  const { bounds, root, cam } = await page.evaluate(async (ids) => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const r = document.querySelector('.nce-root').getBoundingClientRect()
    return { bounds: resolveExportSet(ids).bounds, root: { x: r.x, y: r.y }, cam: window.__canvasStore().camera }
  }, IDS)
  expect(cam.z).toBe(1)
  return page.screenshot({
    clip: {
      x: root.x + bounds.x - PAD + cam.x,
      y: root.y + bounds.y - PAD + cam.y,
      width: Math.ceil(bounds.w + PAD * 2),
      height: Math.ceil(bounds.h + PAD * 2),
    },
    animations: 'disabled',
    style: '.nce-grid-layer, .nce-toolbar, [class*="bottom-toolbar"], [class*="floating-toolbar"] { display: none !important }',
  })
}

/**
 * Compare two pictures in the browser: the share of pixels that differ, at
 * the best alignment within ±2 px (a screenshot crop can land a pixel off).
 */
async function compare(expectedPng, actualPng, { reach = REACH } = {}) {
  return page.evaluate(async ({ a, b, tolerance, reach }) => {
    const load = async (b64) => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob())
    const pixels = (bmp) => {
      const c = new OffscreenCanvas(bmp.width, bmp.height)
      const g = c.getContext('2d')
      g.drawImage(bmp, 0, 0)
      return g.getImageData(0, 0, bmp.width, bmp.height)
    }
    const [ea, eb] = await Promise.all([load(a), load(b)])
    const A = pixels(ea)
    const B = pixels(eb)
    const M = 2
    const w = Math.min(A.width, B.width) - 2 * M
    const h = Math.min(A.height, B.height) - 2 * M
    const ox = Math.round((B.width - A.width) / 2)
    const oy = Math.round((B.height - A.height) / 2)
    let best = null
    for (let dy = -M; dy <= M; dy += 1) {
      for (let dx = -M; dx <= M; dx += 1) {
        let over = 0
        for (let y = M; y < h; y += 1) {
          for (let x = M; x < w; x += 1) {
            const i = (y * A.width + x) * 4
            const j = ((y + oy + dy) * B.width + (x + ox + dx)) * 4
            const d = Math.abs(A.data[i] - B.data[j]) + Math.abs(A.data[i + 1] - B.data[j + 1]) + Math.abs(A.data[i + 2] - B.data[j + 2])
            if (d > tolerance) over += 1
          }
        }
        const share = over / ((w - M) * (h - M))
        if (!best || share < best.share) best = { share, dx, dy }
      }
    }
    // With reach, a pixel the export draws up to `reach` px from where the canvas
    // draws it still matches (text the browser places a pixel apart).
    if (reach > 0) {
      const near = (x, y, i) => {
        for (let ry = -reach; ry <= reach; ry += 1) {
          for (let rx = -reach; rx <= reach; rx += 1) {
            const bx = x + ox + best.dx + rx
            const by = y + oy + best.dy + ry
            if (bx < 0 || by < 0 || bx >= B.width || by >= B.height) continue
            const j = (by * B.width + bx) * 4
            const d = Math.abs(A.data[i] - B.data[j]) + Math.abs(A.data[i + 1] - B.data[j + 1]) + Math.abs(A.data[i + 2] - B.data[j + 2])
            if (d <= tolerance) return true
          }
        }
        return false
      }
      let over = 0
      for (let y = M; y < h; y += 1) {
        for (let x = M; x < w; x += 1) {
          if (!near(x, y, (y * A.width + x) * 4)) over += 1
        }
      }
      best = { ...best, share: over / ((w - M) * (h - M)) }
    }
    return { ...best, sizeA: [A.width, A.height], sizeB: [B.width, B.height] }
  }, { a: expectedPng.toString('base64'), b: actualPng.toString('base64'), tolerance: PIXEL_TOLERANCE, reach })
}

test('the canvas paper and the export background are the same colour', async () => {
  const { canvas, exportBg } = await page.evaluate(async () => {
    const { EXPORT_BACKGROUND } = await import('/src/canvas-engine/export/exportScene.js')
    const probe = document.createElement('div')
    probe.style.color = EXPORT_BACKGROUND
    document.body.appendChild(probe)
    const exportBg = getComputedStyle(probe).color
    probe.remove()
    return { canvas: getComputedStyle(document.querySelector('.nce-root')).backgroundColor, exportBg }
  })
  expect(exportBg).toBe(canvas)
})

test('Download SVG opens on its own as a file and looks like the canvas', async ({ browser }) => {
  const svg = await page.evaluate(async (ids) => {
    const { renderSelectionForSvgDownload } = await import('/src/canvas-engine/export/svgSerializer.js')
    return renderSelectionForSvgDownload(ids)
  }, IDS)

  // Self-contained: Inter travels inside, the vault image is embedded, nothing points back at the app.
  expect(svg).toContain('@font-face')
  expect(svg).toMatch(/font-family:\s*["']?Inter/)
  expect(svg).not.toContain('a6-asset://')
  expect(svg).not.toContain('/a6-asset/')
  expect(svg).toContain('data:image/png;base64,')

  const file = path.resolve(proofPath('export-fidelity.svg'))
  fs.writeFileSync(file, svg)

  // Opened as a file, the way Finder, Preview or a browser tab opens it: strict XML.
  const viewer = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
  try {
    await viewer.goto(`file://${file}`)
    const parseError = await viewer.evaluate(() => document.querySelector('parsererror')?.textContent || '')
    expect(parseError).toBe('')
    expect(await viewer.evaluate(() => document.documentElement.localName)).toBe('svg')
    await viewer.evaluate(() => document.fonts.ready)
    const size = await viewer.evaluate(() => ({ w: +document.documentElement.getAttribute('width'), h: +document.documentElement.getAttribute('height') }))
    const shot = await viewer.screenshot({ clip: { x: 0, y: 0, width: size.w, height: size.h } })
    fs.writeFileSync(proofPath('export-fidelity-svg.png'), shot)
    const diff = await compare(liveShot, shot)
    test.info().annotations.push({ type: 'svg-differs', description: `${(diff.share * 100).toFixed(3)}%` })
    expect(diff.share, `SVG differs from the canvas on ${(diff.share * 100).toFixed(2)}% of pixels`).toBeLessThan(MAX_DIFFERING)
  } finally {
    await viewer.close()
  }
})

test('PNG export (Export popover, Copy as image) looks like the canvas', async () => {
  const b64 = await page.evaluate(async (ids) => {
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const blob = await captureSelectionAsPng(ids, { scale: 1 })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
  }, IDS)
  const png = Buffer.from(b64, 'base64')
  fs.writeFileSync(proofPath('export-fidelity-png.png'), png)
  const diff = await compare(liveShot, png)
  test.info().annotations.push({ type: 'png-differs', description: `${(diff.share * 100).toFixed(3)}%` })
  expect(diff.share, `PNG differs from the canvas on ${(diff.share * 100).toFixed(2)}% of pixels`).toBeLessThan(MAX_DIFFERING)
})

test('export does not depend on where the view is or what is selected', async () => {
  // Far away and zoomed out: every shape is off-screen, and all are selected.
  await page.evaluate((ids) => {
    const store = window.__canvasStore()
    store.setSelection(ids)
    store.setCamera({ x: -40000, y: -40000, z: 0.35 })
  }, IDS)
  const b64 = await page.evaluate(async (ids) => {
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const blob = await captureSelectionAsPng(ids, { scale: 1 })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
  }, IDS)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  const diff = await compare(liveShot, Buffer.from(b64, 'base64'))
  expect(diff.share, `off-screen PNG differs on ${(diff.share * 100).toFixed(2)}% of pixels`).toBeLessThan(MAX_DIFFERING)
})

test('Export… → SVG → Download writes a file that parses', async () => {
  await page.evaluate((ids) => window.__canvasStore().setSelection(ids), IDS)
  const box = await page.locator('[data-id="xf-box"]').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
  await page.getByText('Export…', { exact: false }).first().click()
  await page.locator('.nce-export-popover__toggle-btn', { hasText: 'SVG' }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.nce-export-popover__download').click(),
  ])
  const svg = fs.readFileSync(await download.path(), 'utf8')
  const parseError = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
    return doc.querySelector('parsererror')?.textContent || ''
  }, svg)
  expect(parseError).toBe('')
  expect(svg).toContain('@font-face')
  expect(svg).not.toContain('a6-asset://')
  await page.evaluate(() => window.__canvasStore().setSelection([]))
})
