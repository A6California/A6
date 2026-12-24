/**
 * A6 Mermaid editorial theme (a6-2): borderless warm-stone flowcharts &
 * sequence diagrams, crisp orthogonal joints, single-accent tonal pies (no
 * outer ring, no muted rainbow), and easy author override via %%{init}%%.
 */
import { test, expect } from '@playwright/test'
import { A6_MERMAID_THEME_ID, A6_MERMAID_TOKENS } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { EDITORIAL_ACCENTS, EDITORIAL_TONAL_RAMP } from '../../src/canvas-engine/layout/boardTokens.js'
import { proofPath } from './helpers/proof.js'
import { BENCH_PATH } from './helpers/bench.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'

const FLOWCHART_SOURCE = `flowchart TD
  subgraph Editorial["Editorial Pipeline"]
    draft[Draft notes] --> review{Clear thesis?}
    review -->|yes| layout[Structure]:::focus
    review -->|tighten| draft
    layout --> ship[Publish]
  end
  classDef focus fill:#B4361C,stroke:#B4361C,color:#FDFCFB`

const PIE_SOURCE = `pie title Signal Mix
  "Primary thesis" : 48
  "Evidence" : 28
  "Counterpoint" : 16
  "Notes" : 8`

const SEQUENCE_SOURCE = `sequenceDiagram
  Writer->>Em: rough notes
  Em->>Canvas: compose spread
  Canvas-->>Writer: visual receipt`

const OVERRIDE_SOURCE = `%%{init: {"flowchart": {"curve": "basis"}}}%%
flowchart LR
  pref[User preference] --> a[Curved branch]
  pref --> b[Custom override]`

async function openBench(page) {
  await serveMermaidRuntimeLocally(page)
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

async function addRenderedDiagram(page, { id, x, y, w = 440, h = 420, source }) {
  return page.evaluate(async ({ id, x, y, w, h, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const store = window.__canvasStore()
    store.addShape(createComputedShapeData({ id, x, y, w, h, source }))
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[id])
    window.__canvasStore().updateShape(id, result.patch)
    return {
      ok: result.ok,
      svg: window.__canvasStore().shapes[id]?.props?.lastGoodOutput || '',
      theme: window.__canvasStore().shapes[id]?.props?.rendererTheme,
    }
  }, { id, x, y, w, h, source })
}

test('renders borderless orthogonal flowchart, tonal borderless pie, sequence diagram, and author init override', async ({ page }) => {
  await openBench(page)

  const flow = await addRenderedDiagram(page, { id: 'mmd-flow', x: 36, y: 28, source: FLOWCHART_SOURCE })
  expect(flow.ok).toBe(true)
  expect(flow.theme).toBe(A6_MERMAID_THEME_ID)
  expect(flow.svg).toContain(A6_MERMAID_TOKENS.surface)
  expect(flow.svg).toMatch(/fill:#B4361C/i)
  expect(flow.svg).not.toMatch(/fill:#ECECFF/i)

  const pie = await addRenderedDiagram(page, { id: 'mmd-pie', x: 310, y: 28, source: PIE_SOURCE })
  expect(pie.ok).toBe(true)
  expect(pie.theme).toBe(A6_MERMAID_THEME_ID)
  expect(pie.svg.toUpperCase()).toContain(EDITORIAL_ACCENTS.brick)
  expect(pie.svg.toUpperCase()).toContain(EDITORIAL_TONAL_RAMP[1])
  expect(pie.svg.toUpperCase()).not.toContain(EDITORIAL_ACCENTS.petrol)

  const seq = await addRenderedDiagram(page, { id: 'mmd-seq', x: 830, y: 56, source: SEQUENCE_SOURCE })
  expect(seq.ok).toBe(true)
  expect(seq.theme).toBe(A6_MERMAID_THEME_ID)
  expect(seq.svg).toContain(A6_MERMAID_TOKENS.surface)

  const custom = await addRenderedDiagram(page, { id: 'mmd-override', x: 340, y: 470, source: OVERRIDE_SOURCE })
  expect(custom.ok).toBe(true)
  expect(custom.theme).toBe(A6_MERMAID_THEME_ID)

  await expect(page.getByTestId('computed-output')).toHaveCount(4)
  await page.evaluate(() => window.__canvasStore().setCamera({ x: 0, y: 0, z: 0.92 }))
  await page.screenshot({ path: proofPath('mermaid-editorial-a6-2.png') })
})
