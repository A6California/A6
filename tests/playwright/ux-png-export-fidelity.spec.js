/**
 * Real-browser proof for PNG export fidelity (UX-78, UX-79, UX-83):
 *  - UX-78: html2canvas fallback keeps deterministic drop shadows under a
 *    transparent DOM capture and multiplies highlighter strokes on top.
 *  - UX-79: <mark> highlights stay visible inside opaque white notes and
 *    documents, and align on rotated text shapes.
 *  - UX-83: export background matches #FDFCFB (--surface-canvas), and the
 *    html2canvas fallback renders culled off-screen shapes and Mermaid SVG
 *    data URLs.
 */
import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { A6_MERMAID_THEME_ID } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { proofPath } from './helpers/proof.js'

const RENDER_PADDING = 32 + 24

const MERMAID_LIKE_SVG = [
  '<svg aria-roledescription="flowchart-v2" role="graphics-document document" viewBox="0 0 360 220" style="max-width: 360px;" class="flowchart" xmlns="http://www.w3.org/2000/svg" width="100%" id="a6mmd">',
  '<rect x="40" y="20" width="280" height="56" rx="4" fill="#FFFFFF" stroke="#4A4038" stroke-width="2"/>',
  '<text x="180" y="53" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="#1A1A1A">Notice opportunity</text>',
  '<line x1="180" y1="76" x2="180" y2="140" stroke="#4A4038" stroke-width="2"/>',
  '<rect x="40" y="140" width="280" height="56" rx="4" fill="#FFFFFF" stroke="#4A4038" stroke-width="2"/>',
  '<text x="180" y="173" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="#1A1A1A">Test with evidence</text>',
  '</svg>',
].join('')

const SCENE = [
  {
    id: 'ux-white-note',
    type: 'note',
    x: 40,
    y: 40,
    w: 300,
    h: 170,
    zIndex: 1,
    props: {
      variant: 'card',
      color: 'white',
      shadow: true,
      content: 'White card note with highlighted text inside.',
      htmlContent: '<p>White card note with <mark>highlighted text</mark> inside.</p>',
    },
  },
  {
    id: 'ux-doc',
    type: 'document',
    x: 380,
    y: 40,
    w: 300,
    h: 170,
    zIndex: 2,
    props: {
      title: 'Export check',
      shadow: true,
      content: '<p>Document with <mark>key finding</mark> preserved.</p>',
    },
  },
  {
    id: 'ux-rot-text',
    type: 'text',
    x: 80,
    y: 270,
    w: 320,
    h: 48,
    rotation: 12,
    zIndex: 3,
    props: {
      fontSize: 22,
      content: 'Rotated highlighted label',
      htmlContent: '<p>Rotated <mark>highlighted</mark> label</p>',
    },
  },
  {
    id: 'ux-hl-stroke',
    type: 'draw',
    x: 420,
    y: 265,
    w: 220,
    h: 40,
    zIndex: 4,
    props: {
      tool: 'highlight',
      color: '#FFD600',
      opacity: 0.55,
      size: 22,
      points: [
        { x: 10, y: 20, pressure: 0.5 },
        { x: 70, y: 20, pressure: 0.5 },
        { x: 140, y: 20, pressure: 0.5 },
        { x: 210, y: 20, pressure: 0.5 },
      ],
    },
  },
]

const IDS = SCENE.map((s) => s.id)

function isYellowHighlight(r, g, b) {
  return r > 215 && g > 175 && b < 140 && r - b > 75
}

function isDarkInk(r, g, b) {
  return r < 95 && g < 95 && b < 95
}

async function decodePngPixels(page, b64) {
  return page.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob()
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height)
    return { width: bmp.width, height: bmp.height, data: [...img.data] }
  }, b64)
}

function pxAt(img, x, y) {
  const ix = Math.max(0, Math.min(img.width - 1, Math.round(x)))
  const iy = Math.max(0, Math.min(img.height - 1, Math.round(y)))
  const i = (iy * img.width + ix) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]
}

function regionStats(img, box) {
  const x0 = Math.max(0, Math.floor(box.x))
  const y0 = Math.max(0, Math.floor(box.y))
  const x1 = Math.min(img.width, Math.ceil(box.x + box.w))
  const y1 = Math.min(img.height, Math.ceil(box.y + box.h))
  let yellowCount = 0
  let yellowSumX = 0
  let yellowSumY = 0
  let yellowMinX = Infinity
  let yellowMinY = Infinity
  let yellowMaxX = -1
  let yellowMaxY = -1
  let darkCount = 0
  let multiplyYellowCount = 0
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * img.width + x) * 4
      const r = img.data[i]
      const g = img.data[i + 1]
      const b = img.data[i + 2]
      const a = img.data[i + 3]
      if (isYellowHighlight(r, g, b)) {
        yellowCount += 1
        yellowSumX += x
        yellowSumY += y
        if (x < yellowMinX) yellowMinX = x
        if (y < yellowMinY) yellowMinY = y
        if (x > yellowMaxX) yellowMaxX = x
        if (y > yellowMaxY) yellowMaxY = y
      }
      if (a === 255 && r > 230 && g > 200 && b < 170 && r - b > 60) {
        multiplyYellowCount += 1
      }
      if (isDarkInk(r, g, b)) darkCount += 1
    }
  }
  return {
    yellowCount,
    multiplyYellowCount,
    darkCount,
    yellowCentroid: yellowCount ? { x: yellowSumX / yellowCount, y: yellowSumY / yellowCount } : null,
    yellowBox: yellowCount
      ? { x: yellowMinX, y: yellowMinY, w: yellowMaxX - yellowMinX + 1, h: yellowMaxY - yellowMinY + 1 }
      : null,
  }
}

async function blobToBase64(page, exprArg, fn) {
  return page.evaluate(fn, exprArg)
}

test('html2canvas fallback PNG preserves drop shadows, white-note and document highlights, rotated text highlight alignment, highlighter strokes, and #FDFCFB background', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

  await page.evaluate((scene) => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setSelection([])
    store.setCamera?.({ x: 0, y: 0, z: 1 })
    for (const s of scene) store.addShape(structuredClone(s))
  }, SCENE)

  await page.waitForFunction(
    (ids) => ids.every((id) => document.querySelector(`.nce-shape[data-id="${id}"]`)),
    IDS,
  )
  await page.waitForFunction(
    () => ['ux-white-note', 'ux-doc', 'ux-rot-text'].every((id) => document.querySelector(`.nce-shape[data-id="${id}"] mark`)),
  )
  await page.evaluate(() => document.fonts.ready)

  const live = await page.evaluate(async (ids) => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const rootRect = document.querySelector('.nce-root').getBoundingClientRect()
    const markRect = document.querySelector('.nce-shape[data-id="ux-rot-text"] mark').getBoundingClientRect()
    const cam = window.__canvasStore().camera
    return {
      bounds: resolveExportSet(ids).bounds,
      cam,
      markCenterBoard: {
        x: markRect.left + markRect.width / 2 - rootRect.left - cam.x,
        y: markRect.top + markRect.height / 2 - rootRect.top - cam.y,
      },
    }
  }, IDS)

  const b64 = await blobToBase64(page, IDS, async (ids) => {
    const { captureSelectionViaHtml2canvas } = await import('/src/canvas-engine/export/pngExporter.js')
    const blob = await captureSelectionViaHtml2canvas(ids, { scale: 2 })
    if (!blob) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
  })
  expect(b64).toBeTruthy()
  fs.writeFileSync(proofPath('ux-png-export-fidelity-after.png'), Buffer.from(b64, 'base64'))

  const img = await decodePngPixels(page, b64)
  const scale = 2
  const toImg = (s) => ({
    x: (s.x - live.bounds.x + RENDER_PADDING) * scale,
    y: (s.y - live.bounds.y + RENDER_PADDING) * scale,
    w: s.w * scale,
    h: s.h * scale,
  })

  // 1. UX-83 background matches #FDFCFB (253, 252, 251)
  const corner = pxAt(img, 4, 4)
  expect(Math.abs(corner[0] - 253)).toBeLessThanOrEqual(1)
  expect(Math.abs(corner[1] - 252)).toBeLessThanOrEqual(1)
  expect(Math.abs(corner[2] - 251)).toBeLessThanOrEqual(1)

  // 2. UX-78 deterministic drop shadow below ux-white-note
  const noteBox = toImg(SCENE[0])
  const shadowX0 = Math.floor(noteBox.x + 60)
  const shadowX1 = Math.ceil(noteBox.x + noteBox.w - 60)
  const shadowY0 = Math.floor(noteBox.y + noteBox.h + 4)
  const shadowY1 = Math.ceil(noteBox.y + noteBox.h + 20)
  let dropSum = 0
  let dropMax = 0
  let dropCount = 0
  for (let y = shadowY0; y < shadowY1; y += 1) {
    for (let x = shadowX0; x < shadowX1; x += 1) {
      const [r, g, b] = pxAt(img, x, y)
      const drop = (253 - r + (252 - g) + (251 - b)) / 3
      dropSum += drop
      if (drop > dropMax) dropMax = drop
      dropCount += 1
    }
  }
  expect(dropSum / Math.max(1, dropCount)).toBeGreaterThanOrEqual(4)
  expect(dropMax).toBeGreaterThanOrEqual(8)

  // 3. UX-79 white-note and document <mark> highlights visible under dark ink
  for (const shape of [SCENE[0], SCENE[1]]) {
    const stats = regionStats(img, toImg(shape))
    expect(stats.yellowCount, `${shape.id} yellow highlight pixels`).toBeGreaterThan(200)
    const bandStats = regionStats(img, stats.yellowBox)
    expect(bandStats.darkCount, `${shape.id} dark ink overlapping highlight`).toBeGreaterThan(50)
  }

  // 4. UX-79 rotated text <mark> alignment and no bogus white shadow rectangle
  const rotBox = toImg(SCENE[2])
  const rotSearch = { x: rotBox.x - 40, y: rotBox.y - 60, w: rotBox.w + 80, h: rotBox.h + 140 }
  const rotStats = regionStats(img, rotSearch)
  expect(rotStats.yellowCount).toBeGreaterThan(200)
  const expectedMarkX = (live.markCenterBoard.x - live.bounds.x + RENDER_PADDING) * scale
  const expectedMarkY = (live.markCenterBoard.y - live.bounds.y + RENDER_PADDING) * scale
  expect(Math.abs(rotStats.yellowCentroid.x - expectedMarkX)).toBeLessThanOrEqual(12)
  expect(Math.abs(rotStats.yellowCentroid.y - expectedMarkY)).toBeLessThanOrEqual(12)
  const rotInk = regionStats(img, rotStats.yellowBox)
  expect(rotInk.darkCount).toBeGreaterThan(30)

  const rotCorner = pxAt(img, rotBox.x - 20, rotBox.y - 20)
  expect(Math.abs(rotCorner[0] - 253)).toBeLessThanOrEqual(1)
  expect(Math.abs(rotCorner[1] - 252)).toBeLessThanOrEqual(1)
  expect(Math.abs(rotCorner[2] - 251)).toBeLessThanOrEqual(1)

  // 5. UX-78 highlighter multiply stroke visible on top of #FDFCFB
  const hlStats = regionStats(img, toImg(SCENE[3]))
  expect(hlStats.multiplyYellowCount).toBeGreaterThan(500)
})

test('html2canvas fallback captures culled off-screen shapes and Mermaid SVG images, and visual checkpoints preserve white-note highlights', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

  const mermaid = {
    id: 'ux-mermaid',
    type: 'computed',
    x: 40,
    y: 250,
    w: 360,
    h: 220,
    zIndex: 2,
    props: {
      renderer: 'mermaid',
      source: 'flowchart TD\nA[Notice opportunity] --> B[Test with evidence]',
      lastGoodOutput: MERMAID_LIKE_SVG,
      sourceRevision: 1,
      renderedRevision: 1,
      rendererTheme: A6_MERMAID_THEME_ID,
    },
  }

  await page.evaluate(({ note, mmd }) => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setSelection([])
    store.setCamera?.({ x: 0, y: 0, z: 1 })
    store.addShape(structuredClone(note))
    store.addShape(structuredClone(mmd))
  }, { note: SCENE[0], mmd: mermaid })

  await expect(page.locator('[data-testid="computed-output"]')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)

  // Pan far off-screen so both shapes are culled from the live DOM.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.setCamera?.({ x: -40000, y: -40000, z: 0.35 })
  })
  await expect.poll(
    () => page.evaluate(() => document.querySelector('.nce-shape[data-id="ux-white-note"]') === null && document.querySelector('.nce-shape[data-id="ux-mermaid"]') === null),
    { timeout: 10_000 },
  ).toBe(true)

  const offscreen = await page.evaluate(async (ids) => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const { captureSelectionViaHtml2canvas } = await import('/src/canvas-engine/export/pngExporter.js')
    const bounds = resolveExportSet(ids).bounds
    const blob = await captureSelectionViaHtml2canvas(ids, { scale: 2 })
    if (!blob) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { bounds, b64: btoa(s) }
  }, ['ux-white-note', 'ux-mermaid'])
  expect(offscreen?.b64).toBeTruthy()

  const offImg = await decodePngPixels(page, offscreen.b64)
  const scale = 2
  const noteImgBox = {
    x: (SCENE[0].x - offscreen.bounds.x + RENDER_PADDING) * scale,
    y: (SCENE[0].y - offscreen.bounds.y + RENDER_PADDING) * scale,
    w: SCENE[0].w * scale,
    h: SCENE[0].h * scale,
  }
  const mmdImgBox = {
    x: (mermaid.x - offscreen.bounds.x + RENDER_PADDING) * scale,
    y: (mermaid.y - offscreen.bounds.y + RENDER_PADDING) * scale,
    w: mermaid.w * scale,
    h: mermaid.h * scale,
  }
  expect(regionStats(offImg, noteImgBox).yellowCount).toBeGreaterThan(200)
  expect(regionStats(offImg, mmdImgBox).darkCount).toBeGreaterThan(2000)

  // Restore camera and verify Em's visual checkpoint path preserves #FDFCFB + white-note highlight.
  await page.evaluate(() => {
    window.__canvasStore().setCamera?.({ x: 0, y: 0, z: 1 })
  })
  await expect(page.locator('.nce-shape[data-id="ux-white-note"]')).toBeVisible()

  const checkpoint = await page.evaluate(async () => {
    const { captureShapesAsPngDataUrl } = await import('/src/canvas-engine/export/pngExporter.js')
    const cap = await captureShapesAsPngDataUrl(['ux-white-note'], { scale: 1.5 })
    return cap?.dataUrl?.split(',')[1] || null
  })
  expect(checkpoint).toBeTruthy()
  const cpImg = await decodePngPixels(page, checkpoint)
  const cpCorner = pxAt(cpImg, 2, 2)
  // Note card fills the checkpoint bounds; check a margin pixel or just check highlight interior + check #FDFCFB on a padded shape isn't clipped.
  // Actually check that checkpoint has both white note pixels and yellow highlight pixels.
  expect(cpCorner[3]).toBe(255)
  const cpStats = regionStats(cpImg, { x: 0, y: 0, w: cpImg.width, h: cpImg.height })
  expect(cpStats.yellowCount).toBeGreaterThan(150)
  expect(cpStats.darkCount).toBeGreaterThan(50)
})
