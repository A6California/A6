/**
 * Computed Mermaid sits on the canvas like a native A6 element: transparent,
 * no card, source hidden until asked for, A6 theme with author classDef winning.
 */
import { test, expect } from '@playwright/test'
import { A6_MERMAID_THEME_ID } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { proofPath } from './helpers/proof.js'
import { BENCH_PATH } from './helpers/bench.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'

const SOURCE = `flowchart TD
  idea[Idea on the board] --> sketch[Sketch with Em]
  sketch --> review{Worth building?}
  review -->|yes| ship[Ship it]
  review -->|not yet| park[Park in a note]
  classDef done fill:#F5CA49,stroke:#2A2928
  class ship done`

async function openBench(page) {
  await serveMermaidRuntimeLocally(page)
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root')
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

/** Add a computed shape and render it the way the Render button does. */
async function addRenderedDiagram(page, { id, x, y, w = 460, h = 520, source = SOURCE, parentId } = {}) {
  return page.evaluate(async ({ id, x, y, w, h, source, parentId }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const store = window.__canvasStore()
    store.addShape({ ...createComputedShapeData({ id, x, y, w, h, source }), ...(parentId ? { parentId } : {}) })
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[id])
    window.__canvasStore().updateShape(id, result.patch)
    return result.ok
  }, { id, x, y, w, h, source, parentId })
}

async function boardWithNoteAndDiagram(page) {
  await openBench(page)
  const ok = await page.evaluate(async (source) => {
    const store = window.__canvasStore()
    store.addShape({ id: 'launch-note', type: 'note', x: 80, y: 120, w: 240, h: 200,
      props: { content: 'Launch flow — what happens after an idea lands on the board', variant: 'card' } })
    return source
  }, SOURCE)
  expect(ok).toBe(SOURCE)
  expect(await addRenderedDiagram(page, { id: 'launch-flow', x: 400, y: 60 })).toBe(true)
  await expect(page.getByTestId('computed-output')).toBeVisible()
}

test('diagram sits on the canvas with source hidden until asked for', async ({ page }) => {
  await boardWithNoteAndDiagram(page)
  const shape = page.getByTestId('computed-shape')

  // Default: only the diagram. No card, no border, no source, no footer.
  const look = await shape.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, border: cs.borderTopWidth }
  })
  expect(look.bg).toBe('rgba(0, 0, 0, 0)')
  expect(look.border).toBe('0px')
  await expect(page.getByTestId('computed-source')).toHaveCount(0)
  await expect(page.getByTestId('computed-chrome')).toHaveCount(0)
  await expect(page.getByTestId('computed-provenance')).toHaveCount(0)
  await page.screenshot({ path: proofPath('computed-mermaid-after.png') })

  // A6 theme, author classDef still wins.
  const svg = await page.evaluate(() => window.__canvasStore().shapes['launch-flow'].props.lastGoodOutput)
  expect(svg).toContain('#F2EFE9') // A6 borderless warm-stone node fill
  expect(svg).toMatch(/fill:#F5CA49\s*!important/i) // classDef done
  expect(svg).not.toMatch(/fill:#ECECFF/i) // Mermaid default purple

  // Fixed text size: the shape fits the render and the image is drawn 1:1,
  // so 14px diagram labels match 14px note text at the same zoom.
  const sizes = await page.evaluate(async () => {
    const { getSvgNaturalSize } = await import('/src/canvas-engine/computed/computedObject.js')
    const shape = window.__canvasStore().shapes['launch-flow']
    const img = document.querySelector('[data-testid="computed-output"]').getBoundingClientRect()
    return { natural: getSvgNaturalSize(shape.props.lastGoodOutput), w: shape.w, h: shape.h,
      img: { w: img.width, h: img.height }, theme: shape.props.rendererTheme }
  })
  expect(sizes.theme).toBe(A6_MERMAID_THEME_ID)
  expect(sizes.w).toBe(Math.ceil(sizes.natural.w))
  expect(sizes.h).toBe(Math.ceil(sizes.natural.h))
  expect(Math.abs(sizes.img.w - sizes.natural.w)).toBeLessThan(1.5)
  expect(svg).toMatch(/font-size:\s*14px/)

  // Selected: quiet Source + Re-render chip, still no source.
  await page.evaluate(() => window.__canvasStore().setSelection(['launch-flow']))
  await expect(page.getByTestId('computed-chrome')).toBeVisible()
  await expect(page.getByTestId('computed-source')).toHaveCount(0)
  await page.screenshot({ path: proofPath('computed-mermaid-after-selected.png') })

  // On demand: Source opens a side panel with the text; Escape closes it.
  await page.getByTestId('computed-edit-source').click()
  const textarea = page.getByTestId('computed-source')
  await expect(textarea).toBeVisible()
  await expect(textarea).toHaveValue(SOURCE)
  await expect(textarea).toBeFocused()
  await page.screenshot({ path: proofPath('computed-mermaid-after-source.png') })
  await textarea.press('Escape')
  await expect(page.getByTestId('computed-source')).toHaveCount(0)

  // Enter on the selected diagram opens source, like a note enters edit.
  await page.evaluate(() => window.__canvasStore().setSelection(['launch-flow']))
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('computed-source')).toBeVisible()
  await expect(page.getByTestId('computed-source')).toHaveValue(SOURCE)
  await page.getByTestId('computed-source').press('Escape')
  await expect(page.getByTestId('computed-source')).toHaveCount(0)

  // Double-click the diagram also opens source; clicking the canvas closes it.
  const box = await page.getByTestId('computed-output').boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('computed-source')).toBeVisible()
  await page.mouse.click(1180, 700)
  await expect(page.getByTestId('computed-source')).toHaveCount(0)
})

test('edits persist on close and render errors stay quiet', async ({ page }) => {
  await boardWithNoteAndDiagram(page)
  await page.evaluate(() => window.__canvasStore().setSelection(['launch-flow']))
  await page.getByTestId('computed-edit-source').click()
  const textarea = page.getByTestId('computed-source')
  await textarea.fill('flowchart LR\n  broken ((((')
  await expect(page.getByTestId('computed-provenance')).toHaveText('Edited')
  await textarea.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['launch-flow'].props.source))
    .toBe('flowchart LR\n  broken ((((')

  await page.evaluate(() => window.__canvasStore().setSelection(['launch-flow']))
  await page.getByTestId('computed-rerender').click()
  // Last good diagram stays; one small chip says what happened.
  await expect(page.getByTestId('computed-error')).toBeVisible()
  await expect(page.getByTestId('computed-output')).toBeVisible()
  await page.getByTestId('computed-edit-source').click()
  await expect(page.getByTestId('computed-source-error')).toBeVisible()
})

test('source panel flips left near the right edge and inside a frame', async ({ page }) => {
  await openBench(page)
  // Near the viewport's right edge.
  expect(await addRenderedDiagram(page, { id: 'edge-flow', x: 900, y: 80, source: 'flowchart TD\n  A[One] --> B[Two]' })).toBe(true)
  await page.evaluate(() => window.__canvasStore().setSelection(['edge-flow']))
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('computed-source-panel')
  await expect(panel).toHaveAttribute('data-side', 'left')
  const edge = await page.evaluate(() => ({
    panel: document.querySelector('[data-testid="computed-source-panel"]').getBoundingClientRect().toJSON(),
    shape: document.querySelector('[data-id="edge-flow"]').getBoundingClientRect().toJSON(),
  }))
  expect(edge.panel.right).toBeLessThanOrEqual(edge.shape.left)
  await page.getByTestId('computed-source').press('Escape')

  // Room on the right of the screen, but the containing frame would clip it.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.deleteShapes?.(['edge-flow'])
    store.addShape({ id: 'plan-frame', type: 'frame', x: 60, y: 60, w: 760, h: 520, zIndex: 1,
      props: { label: 'Plan', background: '#ffffff' } })
  })
  expect(await addRenderedDiagram(page, { id: 'framed-flow', x: 560, y: 120, parentId: 'plan-frame',
    source: 'flowchart TD\n  A[One] --> B[Two]' })).toBe(true)
  await page.evaluate(() => window.__canvasStore().setSelection(['framed-flow']))
  await page.getByTestId('computed-edit-source').click()
  await expect(panel).toHaveAttribute('data-side', 'left')
  await page.screenshot({ path: proofPath('computed-mermaid-after-source-flipped.png') })

  // Plenty of room: default right.
  await page.getByTestId('computed-source').press('Escape')
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.updateShape('framed-flow', { x: 100 })
    store.setSelection(['framed-flow'])
  })
  await page.keyboard.press('Enter')
  await expect(panel).toHaveAttribute('data-side', 'right')
})

test('old diagrams re-render once with the A6 theme, and keep their render if that fails', async ({ page }) => {
  await openBench(page)
  const OLD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ECECFF"/><text x="10" y="50">Old look</text></svg>'
  await page.evaluate((oldSvg) => {
    const store = window.__canvasStore()
    // Shaped like a board saved before this change: rendered, clean, no rendererTheme.
    const base = { type: 'computed', w: 480, h: 320, meta: {} }
    store.addShape({ ...base, id: 'old-ok', x: 80, y: 80, props: { renderer: 'mermaid', rendererVersion: '11.6.0',
      source: 'flowchart LR\n  A[Old] --> B[New]', lastGoodOutput: oldSvg } })
    store.addShape({ ...base, id: 'old-broken', x: 640, y: 80, props: { renderer: 'mermaid', rendererVersion: '11.6.0',
      source: 'flowchart LR\n  broken ((((', lastGoodOutput: oldSvg } })
  }, OLD_SVG)

  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['old-ok'].props.rendererTheme),
    { timeout: 20_000 }).toBe(A6_MERMAID_THEME_ID)
  const upgraded = await page.evaluate(() => window.__canvasStore().shapes['old-ok'])
  expect(upgraded.props.lastGoodOutput).toContain('#F2EFE9')
  expect(upgraded.props.lastGoodOutput).not.toContain('#ECECFF')
  expect(upgraded.w).toBeLessThan(480) // fitted to the render

  // The broken one tried once, failed quietly, and kept its last good render.
  await page.waitForTimeout(1500)
  const broken = await page.evaluate(() => window.__canvasStore().shapes['old-broken'].props)
  expect(broken.lastGoodOutput).toBe(OLD_SVG)
  expect(broken.renderError ?? null).toBeNull()
  expect(broken.rendererTheme ?? null).toBeNull()
  await expect(page.locator('[data-id="old-broken"] [data-testid="computed-error"]')).toHaveCount(0)

  // No loop: the upgraded diagram is not rendered again.
  const runId = upgraded.props.lastRunId
  await page.waitForTimeout(1500)
  expect(await page.evaluate(() => window.__canvasStore().shapes['old-ok'].props.lastRunId)).toBe(runId)
})
