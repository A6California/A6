/**
 * Flow-diagram export — every connector between mind-map nodes reaches PNG
 * export, SVG export, and screen capture, on the same curve as the canvas.
 * Target: /canvas-bench. Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PROOF_DIR = path.join('test-results', 'flow-export')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.evaluate(async () => {
    window.__mindmap ??= await import('/src/canvas-engine/mindmap/index.js')
  })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

// A four-level Roots map (grows up from the root), with generic labels.
async function buildFlowDiagram() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  const ids = await page.evaluate(async () => {
    const { applyLayout } = await import('/src/canvas-engine/mindmap/layout.js')
    const mm = window.__mindmap
    const store = window.__canvasStore()
    store.reset?.()
    const { mapId, rootId } = mm.createMap({ label: 'Root gpy', x: 300, y: 900, direction: 'up' })
    const tree = {
      'Branch A gpy': {
        'Branch A1 gpy': {
          'Branch A1a gpy': { 'Leaf A1a-1 gpy': {}, 'Leaf A1a-2 gpy': {} },
          'Branch A1b gpy': { 'Leaf A1b gpy': {} },
          'Branch A1c gpy': { 'Leaf A1c gpy': {} },
        },
        'Branch A2 gpy': {
          'Branch A2a gpy': { 'Leaf A2a gpy': {} },
          'Branch A2b gpy': {
            'Branch A2b-1 gpy': {
              'Leaf A2b-1a gpy': {},
              'Leaf A2b-1b gpy': {},
              'Branch A2b-1c gpy': { 'Leaf A2b-1c gpy': {} },
            },
          },
        },
        'Leaf A3 gpy': {},
        'Branch A4 gpy': { 'Leaf A4 gpy': {} },
      },
      'Leaf B gpy': {},
      'Leaf C gpy': {},
    }
    const byLabel = {}
    const grow = (parentId, children) => {
      for (const [label, sub] of Object.entries(children)) {
        const [id] = mm.createNodes(parentId, [label])
        byLabel[label] = id
        grow(id, sub)
      }
    }
    grow(rootId, tree)
    applyLayout(mapId)
    const fills = {
      'Leaf A2b-1a gpy': '#FFE9A8',
      'Branch A2b-1 gpy': '#FFE9A8',
      'Leaf A1b gpy': '#E8D9F1',
      'Leaf A2a gpy': '#E8D9F1',
    }
    for (const [label, fill] of Object.entries(fills)) {
      const s = window.__canvasStore().shapes[byLabel[label]]
      window.__canvasStore().updateShape(s.id, { props: { ...s.props, fill } })
    }
    const all = Object.values(window.__canvasStore().shapes).filter(s => s.type === 'mindnode').map(s => s.id)
    window.__canvasStore().setSelection(all)
    return { all, leaf: byLabel['Leaf A2b-1b gpy'] }
  })
  await page.waitForTimeout(400)
  return ids
}

/** Count edges whose curve midpoint is inked in the bitmap. */
async function inkedEdges(source) {
  return page.evaluate(async ({ source }) => {
    const { collectMindEdges } = await import('/src/canvas-engine/rendering/mindEdgeGeometry.js')
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const png = await import('/src/canvas-engine/export/pngExporter.js')
    const ids = [...window.__canvasStore().selectedIds]
    const { shapes, bounds } = resolveExportSet(ids)
    const edges = collectMindEdges(shapes, ids.map(id => shapes[id]), { parentIds: new Set(ids) })

    let blob
    let origin
    let scale
    if (source === 'png') {
      blob = await png.captureSelectionAsPng(ids, { scale: 1 })
      origin = 32 + 24
      scale = 1
    } else {
      const cap = await png.captureShapesAsPngDataUrl(ids, { scale: 1, maxChars: 50_000_000 })
      blob = await (await fetch(cap.dataUrl)).blob()
      origin = 0
      scale = cap.scale
    }
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const { data, width } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const darkAt = (px, py, r = 3) => {
      for (let y = Math.round(py) - r; y <= Math.round(py) + r; y++) {
        for (let x = Math.round(px) - r; x <= Math.round(px) + r; x++) {
          const i = (y * width + x) * 4
          if (data[i] < 215 && data[i + 1] < 215 && data[i + 2] < 215) return true
        }
      }
      return false
    }
    let inked = 0
    const missing = []
    for (const e of edges) {
      const n = e.d.match(/-?\d+(\.\d+)?/g).map(Number)
      const [x0, y0, x1, y1, x2, y2, x3, y3] = n
      const mx = (x0 + 3 * x1 + 3 * x2 + x3) / 8
      const my = (y0 + 3 * y1 + 3 * y2 + y3) / 8
      if (darkAt((mx - bounds.x + origin) * scale, (my - bounds.y + origin) * scale)) inked += 1
      else missing.push(e.id)
    }
    let dataUrl = null
    if (source === 'png') {
      dataUrl = await new Promise(resolve => {
        const r = new FileReader()
        r.onload = () => resolve(r.result)
        r.readAsDataURL(blob)
      })
    }
    return { total: edges.length, inked, missing, dataUrl, bounds }
  }, { source })
}

test('PNG export keeps every flow-diagram connector on its canvas curve', async () => {
  await buildFlowDiagram()
  const result = await inkedEdges('png')
  expect(result.total).toBeGreaterThanOrEqual(20)
  expect(result.missing).toEqual([])
  expect(result.inked).toBe(result.total)

  fs.mkdirSync(PROOF_DIR, { recursive: true })
  fs.writeFileSync(
    path.join(PROOF_DIR, 'ux-flow-export-connectors.png'),
    Buffer.from(result.dataUrl.split(',')[1], 'base64'),
  )
})

test('screen capture keeps every flow-diagram connector', async () => {
  await buildFlowDiagram()
  const result = await inkedEdges('capture')
  expect(result.total).toBeGreaterThanOrEqual(20)
  expect(result.missing).toEqual([])
})

test('SVG export draws every connector with the canvas path', async () => {
  await buildFlowDiagram()
  const { livePaths, svg } = await page.evaluate(async () => {
    const { serializeSelectionAsSvg } = await import('/src/canvas-engine/export/svgSerializer.js')
    const livePaths = [...document.querySelectorAll('.nce-mindedge-layer path.nce-mindedge')].map(p => p.getAttribute('d'))
    return { livePaths, svg: serializeSelectionAsSvg([...window.__canvasStore().selectedIds]) }
  })
  expect(livePaths.length).toBeGreaterThanOrEqual(20)
  for (const d of livePaths) expect(svg).toContain(`d="${d}"`)
})

test('export leaves the + and collapse controls out', async () => {
  const { leaf } = await buildFlowDiagram()
  const blank = await page.evaluate(async ({ leaf }) => {
    const { resolveExportSet } = await import('/src/canvas-engine/export/exportUtils.js')
    const { captureSelectionAsPng } = await import('/src/canvas-engine/export/pngExporter.js')
    const ids = [...window.__canvasStore().selectedIds]
    const { shapes, bounds } = resolveExportSet(ids)
    const node = shapes[leaf]
    // Roots: the add button sits 32px above a node; a leaf has no edge there.
    const cx = node.x + node.w / 2 - bounds.x + 56
    const cy = node.y - 21 - bounds.y + 56
    const live = document.querySelector(`.nce-shape[data-id="${leaf}"] .nce-mindnode__add`)
    const blob = await captureSelectionAsPng(ids, { scale: 1 })
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bmp, 0, 0)
    const { data } = ctx.getImageData(Math.round(cx) - 4, Math.round(cy) - 4, 9, 9)
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] < 200) dark += 1
    return { dark, liveVisible: !!live && getComputedStyle(live).opacity === '1' }
  }, { leaf })
  expect(blank.liveVisible).toBe(true)
  expect(blank.dark).toBe(0)
})
