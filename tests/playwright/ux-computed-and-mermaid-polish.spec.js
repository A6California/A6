/**
 * UX polish for computed shapes and Mermaid diagrams:
 *   - UX-77: revision guard on async render + safe handling of oversized source
 *   - UX-80: WCAG AA contrast on pie slice labels and gitGraph branch 3
 *   - UX-82: preferSvgTextLabels scoped to safe flowchart labels only
 *   - UX-84: hide mutating chrome and close source panel when readonly
 */
import { test, expect } from '@playwright/test'
import { contrastRatio, parseColor } from '../../shared/designLint.js'
import { extractSvgText } from '../../src/canvas-engine/computed/computedObject.js'
import { A6_MERMAID_THEME_ID } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { BENCH_PATH } from './helpers/bench.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'
import { proofPath } from './helpers/proof.js'

test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } })

const PIE_SOURCE = `pie title Tonal Contrast (8 slices)
  "S1" : 22
  "S2" : 18
  "S3" : 14
  "S4" : 12
  "S5" : 10
  "S6" : 9
  "S7" : 8
  "S8" : 7`

const GIT_SOURCE = `gitGraph
  commit id: "init"
  branch feat
  checkout feat
  commit id: "f1"
  checkout main
  branch rel
  checkout rel
  commit id: "r1"
  checkout main
  branch fix
  checkout fix
  commit id: "x1"`

const XY_SOURCE = `xychart-beta
  title "Monthly Signal"
  x-axis ["Jan", "Feb", "Mar"]
  y-axis "Score" 0 --> 100
  bar [42, 68, 84]`

const FLOW_HAZARD_SOURCE = `flowchart LR
  A["end"] --> B["a; b"]
  B --> C["50% %% ok"]
  C --> D["#1"]
  D --> E["a --> b"]`

async function openBench(page) {
  await serveMermaidRuntimeLocally(page)
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(async () => {
    const { useCanvasStore } = await import('/src/canvas-engine/core/store.js')
    useCanvasStore.setState({ readonly: false })
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

async function addRenderedDiagram(page, { id, x, y, w = 440, h = 360, source }) {
  return page.evaluate(async ({ id, x, y, w, h, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const store = window.__canvasStore()
    store.addShape(createComputedShapeData({ id, x, y, w, h, source }))
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[id], { actor: 'user' })
    window.__canvasStore().updateShape(id, result.patch)
    const shape = window.__canvasStore().shapes[id]
    return {
      ok: result.ok,
      error: result.error || null,
      svg: shape?.props?.lastGoodOutput || '',
      theme: shape?.props?.rendererTheme,
    }
  }, { id, x, y, w, h, source })
}

test('enforces AA contrast (UX-80), safe label scoping (UX-82), readonly chrome (UX-84), and captures 2x proof', async ({ page }) => {
  await openBench(page)

  const pie = await addRenderedDiagram(page, { id: 'ux-pie', x: 24, y: 24, w: 500, h: 360, source: PIE_SOURCE })
  expect(pie.ok, pie.error).toBe(true)
  expect(pie.theme).toBe(A6_MERMAID_THEME_ID)

  const piePairs = await page.evaluate((svg) => {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const paths = Array.from(doc.querySelectorAll('path.pieCircle'))
    const texts = Array.from(doc.querySelectorAll('text.slice'))
    return paths.map((p, idx) => {
      const t = texts[idx]
      const style = t?.getAttribute('style') || ''
      const styleFill = /(?:^|;)\s*fill\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim() || ''
      return {
        slice: idx + 1,
        bg: p.getAttribute('fill') || '',
        fg: styleFill || t?.getAttribute('fill') || '',
        label: t?.textContent || '',
      }
    })
  }, pie.svg)
  expect(piePairs).toHaveLength(8)
  for (const pair of piePairs) {
    const ratio = contrastRatio(parseColor(pair.fg), parseColor(pair.bg))
    expect(ratio, `pie slice ${pair.slice} (${pair.fg} on ${pair.bg})`).toBeGreaterThanOrEqual(4.5)
  }
  expect(piePairs.slice(0, 3).map((p) => p.fg.toUpperCase())).toEqual(['#FDFCFB', '#FDFCFB', '#FDFCFB'])
  expect(piePairs.slice(3, 8).map((p) => p.fg.toUpperCase())).toEqual(['#1A1917', '#1A1917', '#1A1917', '#1A1917', '#1A1917'])

  const git = await addRenderedDiagram(page, { id: 'ux-git', x: 560, y: 24, w: 560, h: 360, source: GIT_SOURCE })
  expect(git.ok, git.error).toBe(true)
  expect(git.svg.toUpperCase()).toContain('.BRANCH-LABEL3{FILL:#1A1917;')

  const xy = await addRenderedDiagram(page, { id: 'ux-xy', x: 24, y: 455, w: 500, h: 320, source: XY_SOURCE })
  expect(xy.ok, xy.error).toBe(true)
  expect(xy.svg).toContain('Jan')

  const flow = await addRenderedDiagram(page, { id: 'ux-flow', x: 560, y: 455, w: 560, h: 160, source: FLOW_HAZARD_SOURCE })
  expect(flow.ok, flow.error).toBe(true)
  const flowText = extractSvgText(flow.svg)
  expect(flowText).toContain('end')
  expect(flowText).toContain('a; b')
  expect(flowText).toContain('50% %% ok')
  expect(flowText).toContain('#1')
  expect(flowText).toContain('a --> b')

  await expect(page.getByTestId('computed-output')).toHaveCount(4)

  // UX-84: chrome & source panel show when editable, hide and close when readonly.
  const target = page.locator('.nce-shape[data-id="ux-flow"]')
  await page.evaluate(() => window.__canvasStore().setSelection(['ux-flow']))
  await expect(target.getByTestId('computed-chrome')).toBeVisible()
  await target.getByTestId('computed-edit-source').click()
  await expect(target.getByTestId('computed-source-panel')).toBeVisible()

  await page.evaluate(async () => {
    const { useCanvasStore } = await import('/src/canvas-engine/core/store.js')
    useCanvasStore.setState({ readonly: true })
  })
  await expect(target.getByTestId('computed-chrome')).toHaveCount(0)
  await expect(target.getByTestId('computed-source-panel')).toHaveCount(0)

  await page.evaluate(() => window.__canvasStore().setCamera({ x: 80, y: 16, z: 0.72 }))
  await page.screenshot({ path: proofPath('ux-computed-and-mermaid-after.png') })
})

test('handles oversized source without throwing page errors (UX-77)', async ({ page }) => {
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await openBench(page)

  const initialSource = 'flowchart LR\n  A[Start] --> B[End]'
  await addRenderedDiagram(page, { id: 'ux-big', x: 100, y: 100, w: 360, h: 200, source: initialSource })
  await page.evaluate(() => window.__canvasStore().setSelection(['ux-big']))
  const target = page.locator('.nce-shape[data-id="ux-big"]')
  await target.getByTestId('computed-edit-source').click()
  await expect(target.getByTestId('computed-source-panel')).toBeVisible()

  const textarea = target.getByTestId('computed-source')
  await textarea.fill('a'.repeat(100_005))
  await textarea.blur()

  await expect(target.getByTestId('computed-source-error')).toContainText('100,000')
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux-big'].props.source)).toBe(initialSource)

  await target.getByTestId('computed-source-render').click()
  await expect(target.getByTestId('computed-source-error')).toContainText('100,000')
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux-big'].props.source)).toBe(initialSource)

  await target.getByTestId('computed-source-close').click()
  await expect(target.getByTestId('computed-source-panel')).toHaveCount(0)
  expect(await page.evaluate(() => window.__canvasStore().shapes['ux-big'].props.source)).toBe(initialSource)
  expect(pageErrors).toEqual([])
})

test('drops stale async render when sourceRevision advances mid-render (UX-77)', async ({ page }) => {
  await openBench(page)

  await addRenderedDiagram(page, {
    id: 'ux-race',
    x: 100,
    y: 100,
    w: 360,
    h: 200,
    source: 'flowchart LR\n  A[Initial] --> B[Diagram]',
  })
  await page.evaluate(() => {
    window.__canvasStore().setSelection(['ux-race'])
    window.__mermaidResultSeen = false
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'a6-computed-mermaid') window.__mermaidResultSeen = true
    })
  })

  const target = page.locator('.nce-shape[data-id="ux-race"]')
  await target.getByTestId('computed-edit-source').click()
  await target.getByTestId('computed-source').fill('flowchart LR\n  O[Old] --> P[Stale]')

  await page.evaluate(async () => {
    const { applyComputedSourceEdit } = await import('/src/canvas-engine/computed/computedObject.js')
    const renderBtn = document.querySelector('[data-id="ux-race"] [data-testid="computed-source-render"]')
    renderBtn.click()
    const store = window.__canvasStore()
    const live = store.shapes['ux-race']
    store.updateShape('ux-race', {
      props: applyComputedSourceEdit(live.props, { source: 'flowchart LR\n  N[Newer] --> M[Winner]' }),
    })
  })

  await expect.poll(() => page.evaluate(() => window.__mermaidResultSeen), { timeout: 20_000 }).toBe(true)
  await expect(target.getByTestId('computed-shape')).toHaveAttribute('data-status', 'dirty')

  const after = await page.evaluate(() => window.__canvasStore().shapes['ux-race'].props)
  expect(after.source).toContain('Newer')
  expect(after.lastGoodOutput).not.toContain('Stale')
})
