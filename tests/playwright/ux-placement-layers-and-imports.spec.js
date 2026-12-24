/**
 * Wave 7 Cluster C23 — multi-page clear placement & ClusterHullLayer filtering,
 * focusOnShape zero-height safety, low-zoom PageSurfaceLayer, and .markdown import.
 */
import { test, expect } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } })
test.describe.configure({ mode: 'serial' })

let page
const panels = {}

async function openBench(canvasId) {
  await page.goto(`/canvas-bench?test=1&canvasId=${canvasId}-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore), { timeout: 10_000 })
}

async function waitFrames(count = 2) {
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }, count)
}

async function cycleGridToPages() {
  const root = page.locator('.nce-root')
  await root.focus()
  for (let i = 0; i < 6; i += 1) {
    const current = await root.getAttribute('data-a6-grid-mode')
    if (current === 'pages') return
    await page.keyboard.press('Shift+G')
    await expect(root).not.toHaveAttribute('data-a6-grid-mode', current, { timeout: 5_000 })
  }
  await expect(root).toHaveAttribute('data-a6-grid-mode', 'pages')
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({
    deviceScaleFactor: 2,
    viewport: { width: 1280, height: 800 },
  })
  page = await context.newPage()
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
})

test.afterAll(async () => {
  await page?.context()?.close()
})

test('UX-122 & UX-126: multi-page clear placement and ClusterHullLayer page filtering/clear', async () => {
  await openBench('c23-placement-hull')

  const result = await page.evaluate(async () => {
    const { clearSpotInView, visibleBoardArea } = await import('/src/canvas-engine/utils/clearPlacement.js')
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const center = store.getViewportCenter()

    store.addShape({
      id: 'p1-center',
      type: 'note',
      pageId: 'page-1',
      x: center.x - 110,
      y: center.y - 70,
      w: 220,
      h: 140,
      props: { content: 'Page 1 blocker', color: '#F5CA49', variant: 'card' },
    })
    store.addShape({
      id: 'hidden-journal',
      type: 'document',
      pageId: 'a6-hidden',
      x: center.x - 120,
      y: center.y - 80,
      w: 240,
      h: 160,
      props: { title: 'Board journal', content: '<p>Hidden</p>' },
      meta: { a6Kind: 'board-journal' },
    })

    const page2Id = store.addPage('Page 2')
    store.setCurrentPage(page2Id)

    store.addShape({
      id: 'mm-collapsed',
      type: 'mindnode',
      pageId: page2Id,
      x: center.x - 360,
      y: center.y - 20,
      w: 140,
      h: 40,
      props: { content: 'Collapsed' },
      meta: { mindmap: { mapId: 'm1', parentId: null, collapsed: true } },
    })
    store.addShape({
      id: 'mm-hidden-child',
      type: 'mindnode',
      pageId: page2Id,
      x: center.x - 110,
      y: center.y - 70,
      w: 220,
      h: 140,
      props: { content: 'Hidden child' },
      meta: { mindmap: { mapId: 'm1', parentId: 'mm-collapsed', collapsed: false } },
    })

    const liveStore = window.__canvasStore()
    const spot = clearSpotInView(liveStore, { w: 220, h: 140 })
    const zoomedArea = visibleBoardArea({
      camera: { z: 6 },
      getViewport: () => ({ x: 0, y: 0, w: 40, h: 30 }),
    })

    liveStore.addShape({
      id: 'p2-placed',
      type: 'note',
      pageId: page2Id,
      x: spot.x,
      y: spot.y,
      w: 220,
      h: 140,
      props: { content: 'Clear spot on page-2', color: '#E8F2FC', variant: 'card' },
    })

    return {
      page2Id,
      center,
      spot,
      zoomedArea,
    }
  })

  expect(result.spot.x).toBeCloseTo(result.center.x - 110, 1)
  expect(result.spot.y).toBeCloseTo(result.center.y - 70, 1)
  expect(result.zoomedArea.w).toBeGreaterThan(0)
  expect(result.zoomedArea.h).toBeGreaterThan(0)

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('a6:highlight-regions', {
      detail: {
        regions: [{
          id: 'cross-page',
          memberIds: ['p1-center', 'hidden-journal', 'p2-placed'],
          label: 'Page 2 only',
          tone: 'cool',
        }],
        ttlMs: 15_000,
      },
    }))
  })

  const hull = page.locator('.nce-cluster-hull')
  await expect(hull).toHaveCount(1)
  const hullBounds = await hull.evaluate((el) => ({
    left: parseFloat(el.style.left),
    top: parseFloat(el.style.top),
    width: parseFloat(el.style.width),
    height: parseFloat(el.style.height),
    label: el.querySelector('.nce-cluster-hull__label')?.textContent || '',
  }))
  expect(hullBounds.left).toBeCloseTo(result.spot.x - 16, 1)
  expect(hullBounds.top).toBeCloseTo(result.spot.y - 16, 1)
  expect(hullBounds.width).toBeCloseTo(252, 1)
  expect(hullBounds.height).toBeCloseTo(172, 1)
  expect(hullBounds.label).toBe('Page 2 only')

  await waitFrames(2)
  panels.panel1 = await page.locator('.nce-root').screenshot({
    clip: { x: 240, y: 140, width: 800, height: 520 },
  })

  // Switching pages clears active hulls and returning does not resurrect them.
  await page.evaluate(() => window.__canvasStore().setCurrentPage('page-1'))
  await expect(hull).toHaveCount(0)
  await page.evaluate((id) => window.__canvasStore().setCurrentPage(id), result.page2Id)
  await waitFrames(2)
  await expect(hull).toHaveCount(0)
})

test('UX-123: focusOnShape cleanly frames a 0-height horizontal line', async () => {
  await openBench('c23-focus-line')

  const info = await page.evaluate(async () => {
    const { createCanvasAdapter } = await import('/src/canvas-engine/adapters/canvasActionsAdapter.js')
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'zero-h-line',
      type: 'line',
      x: 320,
      y: 360,
      w: 360,
      h: 0,
      props: {
        points: [{ x: 0, y: 0 }, { x: 360, y: 0 }],
        spline: 'line',
        color: '#1971C2',
        strokeWidth: 4,
        dash: 'solid',
      },
    })
    store.addShape({
      id: 'line-caption',
      type: 'note',
      x: 370,
      y: 250,
      w: 260,
      h: 72,
      props: { content: '0-height line centered', color: '#FAF8F3', variant: 'card' },
    })
    const rootRect = document.querySelector('.nce-root').getBoundingClientRect()
    createCanvasAdapter(null).focusOnShape('zero-h-line', { duration: 0 })
    return { vw: rootRect.width, vh: rootRect.height }
  })

  await expect.poll(async () => {
    const cam = await page.evaluate(() => window.__canvasStore().camera)
    return Number.isFinite(cam.x) && Number.isFinite(cam.y) && Number.isFinite(cam.z) && cam.z >= 0.05 && cam.z <= 8
  }, { timeout: 5_000 }).toBe(true)

  const cam = await page.evaluate(() => window.__canvasStore().camera)
  expect(info.vw / 2 / cam.z - cam.x).toBeCloseTo(500, 1)
  expect(info.vh / 2 / cam.z - cam.y).toBeCloseTo(360, 1)

  await waitFrames(2)
  panels.panel2 = await page.locator('.nce-root').screenshot({
    clip: { x: 240, y: 140, width: 800, height: 520 },
  })
})

test('UX-125, UX-127, UX-128: low-zoom PageSurfaceLayer hides labels and .markdown drop keeps prose & fences', async () => {
  await openBench('c23-pages-import')
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await cycleGridToPages()

  const labelCountAt1 = await page.locator('.nce-page-surface__label').count()
  expect(labelCountAt1).toBeGreaterThan(0)

  await page.evaluate(() => {
    const rootRect = document.querySelector('.nce-root').getBoundingClientRect()
    const z = 0.2
    const cx = rootRect.width / 2 / z - 1360
    const cy = rootRect.height / 2 / z - 1240
    window.__canvasStore().setCamera({ x: cx, y: cy, z })
  })
  await waitFrames(2)

  const lowZoom = await page.evaluate(() => {
    const rects = Array.from(document.querySelectorAll('.nce-page-surface__rect')).map((el) => ({
      rx: Number(el.getAttribute('rx')),
      w: Number(el.getAttribute('width')),
      h: Number(el.getAttribute('height')),
    }))
    return {
      rectCount: rects.length,
      labelCount: document.querySelectorAll('.nce-page-surface__label').length,
      validRx: rects.every((r) => Number.isFinite(r.rx) && r.rx >= 0 && r.rx <= Math.min(r.w, r.h) / 2 + 1e-6),
    }
  })
  expect(lowZoom.rectCount).toBe(6)
  expect(lowZoom.labelCount).toBe(0)
  expect(lowZoom.validRx).toBe(true)

  panels.panel3 = await page.locator('.nce-root').screenshot({
    clip: { x: 240, y: 140, width: 800, height: 520 },
  })

  // Drop a .markdown file with empty MIME type, unclosed <!--, and fenced <!-- keep -->.
  const md = [
    '# Imported heading',
    '',
    'Prose before <!-- unclosed marker',
    '',
    '## Survived section',
    '',
    '```html',
    '<!-- keep -->',
    '```',
  ].join('\n')

  await page.evaluate((text) => {
    const target = document.querySelector('.nce-view')
    const data = new DataTransfer()
    data.items.add(new File([text], 'Spec notes.markdown', { type: '' }))
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: data,
      clientX: rect.left + 200,
      clientY: rect.top + 200,
    }))
  }, md)

  const docHandle = await page.waitForFunction(() => Object.values(window.__canvasStore().shapes)
    .find((s) => s.type === 'document') || null)
  const docProps = (await docHandle.jsonValue()).props
  expect(docProps.title).toBe('Spec notes')
  expect(docProps.content).toContain('<h2>Survived section</h2>')
  expect(docProps.content).toContain('&lt;!-- keep --&gt;')
})

test('write combined 2x proof screenshot', async () => {
  const b64 = {
    p1: panels.panel1.toString('base64'),
    p2: panels.panel2.toString('base64'),
    p3: panels.panel3.toString('base64'),
  }
  await page.setViewportSize({ width: 1320, height: 340 })
  await page.setContent(`
    <!doctype html>
    <html>
      <head>
        <style>
          * { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 20px;
            background: #f3f2ee;
            font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
            color: #1f1e1b;
          }
          .grid {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 16px;
          }
          .card {
            background: #ffffff;
            border: 1px solid rgba(0, 0, 0, 0.12);
            border-radius: 10px;
            overflow: hidden;
          }
          .card img {
            display: block;
            width: 100%;
            height: auto;
            border-bottom: 1px solid rgba(0, 0, 0, 0.08);
          }
          .caption {
            padding: 10px 12px;
            font-size: 12px;
            line-height: 1.4;
          }
          .caption strong { display: block; font-size: 12px; margin-bottom: 2px; }
          .caption span { color: #5c5952; }
        </style>
      </head>
      <body>
        <div class="grid">
          <div class="card">
            <img id="img1" src="data:image/png;base64,${b64.p1}" />
            <div class="caption">
              <strong>UX-122 &amp; UX-126: Multi-page placement + hull</strong>
              <span>Centered on page-2 (ignores page-1, hidden journal, collapsed child); hull encloses only page-2.</span>
            </div>
          </div>
          <div class="card">
            <img id="img2" src="data:image/png;base64,${b64.p2}" />
            <div class="caption">
              <strong>UX-123: focusOnShape on 0-height line</strong>
              <span>Finite clamped zoom centers horizontal line (h: 0) without NaN camera drift.</span>
            </div>
          </div>
          <div class="card">
            <img id="img3" src="data:image/png;base64,${b64.p3}" />
            <div class="caption">
              <strong>UX-125: PageSurfaceLayer at z = 0.2</strong>
              <span>All 6 page silhouettes render with clamped rx and labels hidden below 0.25.</span>
            </div>
          </div>
        </div>
      </body>
    </html>
  `)
  await page.waitForFunction(() => ['img1', 'img2', 'img3'].every((id) => {
    const img = document.getElementById(id)
    return img && img.complete && img.naturalWidth > 0
  }))
  await page.screenshot({ path: proofPath('ux-placement-layers-and-imports-after.png'), fullPage: true })
})
