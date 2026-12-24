/**
 * Wave 8 Cluster C25 — exportScene z-order & off-screen line export,
 * measureTextAnchors scroll clipping & rotation, and sampleColorsInBrowser
 * rotated vault image sampling.
 *
 * Target: /canvas-bench?test=1 (isolated vault).
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })

async function waitForCanvas(page) {
  await page.goto('/canvas-bench?test=1')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset?.()
    store.setCamera?.({ x: 0, y: 0, z: 1 })
  })
}

test('exported PNG paints arrows above high-z shapes and mind-map edges above frames', async ({ page }) => {
  await waitForCanvas(page)

  const scene = [
    {
      id: 'c25-frame',
      type: 'frame',
      x: 40,
      y: 40,
      w: 620,
      h: 430,
      zIndex: 5,
      props: { label: 'Export Z-Order Proof', background: '#F8F4EC' },
    },
    {
      id: 'c25-mm-root',
      type: 'mindnode',
      x: 80,
      y: 125,
      w: 140,
      h: 48,
      zIndex: 6,
      parentId: 'c25-frame',
      props: { label: 'Root Topic' },
      meta: { mindmap: { mapId: 'c25-map', parentId: null } },
    },
    {
      id: 'c25-mm-c1',
      type: 'mindnode',
      x: 330,
      y: 85,
      w: 150,
      h: 48,
      zIndex: 7,
      parentId: 'c25-frame',
      props: { label: 'Branch A' },
      meta: { mindmap: { mapId: 'c25-map', parentId: 'c25-mm-root' } },
    },
    {
      id: 'c25-mm-c2',
      type: 'mindnode',
      x: 330,
      y: 165,
      w: 150,
      h: 48,
      zIndex: 8,
      parentId: 'c25-frame',
      props: { label: 'Branch B' },
      meta: { mindmap: { mapId: 'c25-map', parentId: 'c25-mm-root' } },
    },
    {
      id: 'c25-box-a',
      type: 'primitive',
      x: 80,
      y: 310,
      w: 130,
      h: 76,
      zIndex: 10,
      parentId: 'c25-frame',
      props: { geo: 'rectangle', label: 'Start', fill: '#FFFFFF', stroke: '#94A3B8', strokeWidth: 1.5, borderRadius: 10 },
    },
    {
      id: 'c25-box-b',
      type: 'primitive',
      x: 450,
      y: 310,
      w: 130,
      h: 76,
      zIndex: 11,
      parentId: 'c25-frame',
      props: { geo: 'rectangle', label: 'Target', fill: '#FFFFFF', stroke: '#94A3B8', strokeWidth: 1.5, borderRadius: 10 },
    },
    {
      id: 'c25-mid',
      type: 'primitive',
      x: 265,
      y: 295,
      w: 130,
      h: 106,
      zIndex: 12,
      parentId: 'c25-frame',
      props: { geo: 'rectangle', label: 'Overlap', fill: '#DBEAFE', stroke: '#93C5FD', strokeWidth: 1.5, borderRadius: 10 },
    },
    {
      id: 'c25-arrow',
      type: 'arrow',
      x: 0,
      y: 0,
      zIndex: 9,
      props: {
        startX: 0,
        startY: 0,
        endX: 100,
        endY: 0,
        startBinding: { shapeId: 'c25-box-a' },
        endBinding: { shapeId: 'c25-box-b' },
        color: '#111827',
        strokeWidth: 3,
        arrowheadStart: 'none',
        arrowheadEnd: 'arrow',
        bend: 0,
      },
    },
  ]
  const ids = scene.map((s) => s.id)

  await page.evaluate((list) => {
    const store = window.__canvasStore()
    for (const s of list) store.addShape(s)
  }, scene)
  await page.waitForFunction(
    (shapeIds) => shapeIds.every((id) => Boolean(document.querySelector(`[data-id="${id}"]`))),
    ids,
  )
  await page.evaluate(() => document.fonts.ready)

  const exported = await page.evaluate(async (shapeIds) => {
    const { renderSelectionAsPng } = await import('/src/canvas-engine/export/exportRender.js')
    const { EXPORT_PADDING } = await import('/src/canvas-engine/export/exportScene.js')
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const { bounds } = resolveExportSet(shapeIds)
    const blob = await renderSelectionAsPng(shapeIds, { scale: 2 })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const bmp = await createImageBitmap(blob)
    const c = new OffscreenCanvas(bmp.width, bmp.height)
    const g = c.getContext('2d')
    g.drawImage(bmp, 0, 0)
    const img = g.getImageData(0, 0, bmp.width, bmp.height)

    const countPixels = (bx0, by0, bx1, by1, match) => {
      const scale = 2
      const x0 = Math.max(0, Math.floor((bx0 - bounds.x + EXPORT_PADDING) * scale))
      const y0 = Math.max(0, Math.floor((by0 - bounds.y + EXPORT_PADDING) * scale))
      const x1 = Math.min(img.width, Math.ceil((bx1 - bounds.x + EXPORT_PADDING) * scale))
      const y1 = Math.min(img.height, Math.ceil((by1 - bounds.y + EXPORT_PADDING) * scale))
      let hits = 0
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * img.width + x) * 4
          if (match(img.data[i], img.data[i + 1], img.data[i + 2])) hits += 1
        }
      }
      return hits
    }

    // Frame fill is #F8F4EC (248, 244, 236). Mind-map edges between x=225..325, y=95..205 differ noticeably.
    const mindEdgePixels = countPixels(225, 95, 325, 205, (r, g, b) => (
      Math.abs(r - 248) + Math.abs(g - 244) + Math.abs(b - 236) > 40
    ))
    // Arrow (#111827) spans across c25-mid (z=12) at x=275..385, y=330..366.
    const arrowOverMidPixels = countPixels(275, 330, 385, 366, (r, g, b) => (
      r < 80 && g < 80 && b < 80
    ))

    return {
      b64: btoa(bin),
      width: bmp.width,
      height: bmp.height,
      mindEdgePixels,
      arrowOverMidPixels,
    }
  }, ids)

  const png = Buffer.from(exported.b64, 'base64')
  fs.writeFileSync(proofPath('ux-export-scene-and-sampling-after.png'), png)

  expect(exported.mindEdgePixels, 'mind-map edges should paint above the opaque frame fill').toBeGreaterThan(200)
  expect(exported.arrowOverMidPixels, 'arrow should paint above higher-z overlapping shape c25-mid').toBeGreaterThan(200)
})

test('off-screen line mounts for buildExportBoard and releases captureKeepIds', async ({ page }) => {
  await waitForCanvas(page)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.addShape({
      id: 'c25-offscreen-line',
      type: 'line',
      x: 5000,
      y: 5000,
      w: 200,
      h: 40,
      props: {
        points: [{ x: 0, y: 0 }, { x: 200, y: 40 }],
        color: '#111827',
        strokeWidth: 3,
      },
    })
  })

  const mountedBefore = await page.evaluate(() => Boolean(document.querySelector('.nce-line[data-id="c25-offscreen-line"]')))
  expect(mountedBefore).toBe(false)

  const result = await page.evaluate(async () => {
    const { buildExportBoard } = await import('/src/canvas-engine/export/exportScene.js')
    const built = await buildExportBoard(['c25-offscreen-line'])
    const hasLine = Boolean(built.board?.querySelector('.nce-line[data-id="c25-offscreen-line"]'))
    const keepAfter = [...(window.__canvasStore().captureKeepIds || [])]
    const missing = [...(built.missing || [])]
    built.dispose?.()
    return { hasLine, keepAfter, missing }
  })

  expect(result.missing).toEqual([])
  expect(result.hasLine).toBe(true)
  expect(result.keepAfter).toEqual([])
})

test('live DOM measureTextAnchors clips scrolled docs & handles rotation; sampleColorsInBrowser un-rotates vault image', async ({ page }) => {
  await waitForCanvas(page)

  const href = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 200
    c.height = 100
    const g = c.getContext('2d')
    g.fillStyle = '#ef4444'
    g.fillRect(0, 0, 100, 100)
    g.fillStyle = '#2563eb'
    g.fillRect(100, 0, 100, 100)
    const res = await fetch('/api/images/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileData: c.toDataURL('image/png') }),
    })
    return (await res.json()).href
  })
  expect(href).toMatch(/^a6-asset:\/\//)

  const fillers = Array.from({ length: 18 }, (_, i) => `<p>Filler line ${i + 1} keeping bottom text out of view.</p>`).join('')
  await page.evaluate(({ href, fillers }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'c25-doc',
      type: 'document',
      x: 40,
      y: 40,
      w: 320,
      h: 160,
      props: {
        title: 'Scroll Clip Check',
        content: `<p>Visible top phrase</p>${fillers}<p>Hidden bottom phrase</p>`,
      },
    })
    store.addShape({
      id: 'c25-rot-text',
      type: 'text',
      x: 450,
      y: 120,
      w: 220,
      h: 80,
      rotation: 90,
      props: { content: 'Rotated label', fontSize: 20, color: '#18181b' },
    })
    store.addShape({
      id: 'c25-rot-img',
      type: 'image',
      x: 780,
      y: 140,
      w: 200,
      h: 100,
      rotation: 90,
      props: { src: href, naturalW: 200, naturalH: 100 },
    })
  }, { href, fillers })

  await page.waitForFunction(() => (
    Boolean(document.querySelector('[data-id="c25-doc"] .nce-document__scroll'))
    && Boolean(document.querySelector('[data-id="c25-rot-text"]'))
    && Boolean(document.querySelector('[data-id="c25-rot-img"] img'))
  ))
  await page.waitForFunction(() => [...document.querySelectorAll('[data-id="c25-rot-img"] img')].every((el) => el.complete && el.naturalWidth > 0))
  await page.evaluate(() => document.fonts.ready)

  const check = await page.evaluate(async () => {
    const { measureTextAnchors } = await import('/src/canvas-engine/utils/measureTextAnchors.js')
    const { sampleColorsInBrowser } = await import('/src/canvas-engine/utils/sampleShapeColors.js')
    const store = window.__canvasStore()

    const docAnchor = measureTextAnchors(store.shapes['c25-doc'], ['Visible top phrase', 'Hidden bottom phrase'])
    const rotTextAnchor = measureTextAnchors(store.shapes['c25-rot-text'], ['Rotated label'])

    const imgShape = store.shapes['c25-rot-img']
    // Shape box is x:780..980, y:140..240, center (880, 190). Rotated 90° CW -> page box is x:830..930, y:90..290.
    // Left half (#ef4444) rotates to top half (y:90..190); right half (#2563eb) rotates to bottom half (y:190..290).
    const colorSample = await sampleColorsInBrowser(
      { getShape: (id) => store.shapes[id] },
      {
        shapeIds: ['c25-rot-img'],
        regionsByShape: {
          'c25-rot-img': [
            { label: 'top', rect: { x: 840, y: 100, w: 80, h: 80 } },
            { label: 'bottom', rect: { x: 840, y: 200, w: 80, h: 80 } },
          ],
        },
      },
    )

    return {
      docFound: docAnchor.anchors.map((a) => a.phrase),
      docMissing: docAnchor.missing,
      rotTextRect: rotTextAnchor.anchors[0]?.rect || null,
      imgRegions: colorSample.images[0]?.regions || [],
      imgShapeCenter: { x: imgShape.x + imgShape.w / 2, y: imgShape.y + imgShape.h / 2 },
    }
  })

  expect(check.docFound).toEqual(['Visible top phrase'])
  expect(check.docMissing).toEqual(['Hidden bottom phrase'])
  expect(check.rotTextRect).not.toBeNull()
  // Center of c25-rot-text is (560, 160); rotated 90° bounds span x: 520..600, y: 50..270.
  const rotCenterX = check.rotTextRect.x + check.rotTextRect.w / 2
  const rotCenterY = check.rotTextRect.y + check.rotTextRect.h / 2
  expect(rotCenterX).toBeGreaterThanOrEqual(510)
  expect(rotCenterX).toBeLessThanOrEqual(610)
  expect(rotCenterY).toBeGreaterThanOrEqual(50)
  expect(rotCenterY).toBeLessThanOrEqual(270)

  const top = check.imgRegions.find((r) => r.label === 'top')
  const bottom = check.imgRegions.find((r) => r.label === 'bottom')
  expect(top?.hex).toBe('#ef4444')
  expect(bottom?.hex).toBe('#2563eb')
})
