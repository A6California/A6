import { expect, test } from '@playwright/test'
import { A6_MERMAID_THEME_ID } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { proofPath } from './helpers/proof.js'

/**
 * Computed Mermaid shapes draw via `<img src="data:image/svg+xml;...">` whose
 * root `<svg>` uses `width="100%"` and a `viewBox` (no fixed pixel height).
 * html2canvas draws those blank unless SVG data URLs are rasterized to a PNG
 * bitmap before capture. Verify that `renderGlance` captures the diagram
 * pixels faithfully instead of a blank box.
 */
const MERMAID_LIKE_SVG = [
  '<svg aria-roledescription="flowchart-v2" role="graphics-document document" viewBox="0 0 360 480" style="max-width: 360px;" class="flowchart" xmlns="http://www.w3.org/2000/svg" width="100%" id="a6mmd">',
  '<rect x="60" y="20" width="240" height="64" rx="4" fill="#FFFFFF" stroke="#4A4038" stroke-width="2"/>',
  '<text x="180" y="57" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="#1A1A1A">Notice opportunity</text>',
  '<line x1="180" y1="84" x2="180" y2="170" stroke="#4A4038" stroke-width="2"/>',
  '<rect x="60" y="170" width="240" height="64" rx="4" fill="#FFFFFF" stroke="#4A4038" stroke-width="2"/>',
  '<text x="180" y="207" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="#1A1A1A">Test with evidence</text>',
  '<line x1="180" y1="234" x2="180" y2="330" stroke="#4A4038" stroke-width="2"/>',
  '<polygon points="180,330 270,395 180,460 90,395" fill="#FFFFFF" stroke="#4A4038" stroke-width="2"/>',
  '<text x="180" y="400" text-anchor="middle" font-family="Inter, sans-serif" font-size="15" font-weight="600" fill="#1A1A1A">Does it hold?</text>',
  '</svg>',
].join('')

test('glance captures a computed Mermaid SVG diagram instead of a blank box', async ({ page, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title: 'Glance mermaid' } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await page.evaluate(({ svg, themeId }) => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'mmd-1',
      type: 'computed',
      x: 40,
      y: 40,
      w: 360,
      h: 480,
      props: {
        renderer: 'mermaid',
        source: 'flowchart TD\nA[Notice opportunity] --> B[Test with evidence] --> C{Does it hold?}',
        lastGoodOutput: svg,
        sourceRevision: 1,
        renderedRevision: 1,
        rendererTheme: themeId,
      },
    })
    store.setSelection([])
    store.setCamera?.({ x: 40, y: 40, z: 1 })
  }, { svg: MERMAID_LIKE_SVG, themeId: A6_MERMAID_THEME_ID })

  await expect(page.locator('[data-testid="computed-output"]')).toBeVisible()

  const result = await page.evaluate(async () => {
    const { renderGlance } = await import('/src/canvas-engine/export/glanceRenderer.js')
    const shapes = window.__canvasStore().shapes
    const crop = { x: 40, y: 40, w: 360, h: 480 }
    const plan = { crop, width: 360, height: 480, scale: 1, shapeIds: ['mmd-1'], tags: [], outlined: [] }
    const live = await renderGlance(plan, { shapes })
    const img = new Image()
    img.src = live.dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = 360
    c.height = 480
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0, 360, 480)
    const data = ctx.getImageData(0, 0, 360, 480).data
    let darkPixels = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) darkPixels += 1
    }
    return { source: live.source, darkPixels, pngUrl: c.toDataURL('image/png') }
  })

  const fs = await import('node:fs/promises')
  await fs.writeFile(proofPath('glance-mermaid-after.png'), Buffer.from(result.pngUrl.split(',')[1], 'base64'))

  expect(result.source).toBe('board')
  // A blank capture produces 0 dark pixels; the rendered diagram boxes, lines, and labels produce thousands.
  expect(result.darkPixels).toBeGreaterThan(2000)
})
