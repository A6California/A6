/**
 * Unified 2x craft-sheet specimen bar for `canvas-artifact-craft`.
 *
 * Seeds all eight core A6 canvas artifacts side-by-side at real size (zoom 1,
 * deviceScaleFactor 2) and asserts structural craft invariants: visibility,
 * non-overlapping bounds, zero text clipping/overflow, crisp Inter typography
 * (including typed `->` contextual alternate ligature without fallback fonts),
 * single-layer bottom drop shadows, hidden Mermaid source, and Em-built tables.
 *
 * Normal runs write the 2x proof image to gitignored `test-results/proof/`.
 * Set `A6_PROOF_DIR=docs/proof` to refresh the committed specimen sheet.
 */
import { test, expect } from '@playwright/test'
import { A6_MERMAID_THEME_ID } from '../../src/canvas-engine/computed/mermaidTheme.js'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'
import { compileChanges } from '../../server/agent-v2/tools/changeBoard.js'

test.use({
  deviceScaleFactor: 2,
  viewport: { width: 1520, height: 980 },
})

const DOC_HTML = [
  '<h2>Design Principles</h2>',
  '<p>Every board stays <mark data-color="#F6D45A">calm and legible</mark> at working zoom so ideas stay in focus.</p>',
  '<ul>',
  '<li><p>Restrained typography with clean margins</p></li>',
  '<li><p>Crisp elevation without muddy halos</p></li>',
  '</ul>',
  '<p>Plain vault files remain the single source of truth.</p>',
].join('')

const FREEFORM_HTML = [
  '<p>',
  '<strong>Typography</strong> is <em>design</em> — restrained scale, calm rhythm, and live links like the ',
  '<a href="https://a6.local/craft">A6 craft guide</a> keep every board readable.',
  '</p>',
].join('')

const MERMAID_SOURCE = [
  'flowchart TD',
  '  idea[Capture Idea] --> check{Craft Check}',
  '  check -->|ready| ship[Ship Artifact]',
  '  check -->|refine| note[Park in Note]',
  '  classDef accent fill:#F5CA49,stroke:#2A2928',
  '  class ship accent',
].join('\n')

const MATRIX_MARKDOWN = [
  '### Artifact Matrix',
  '',
  '| Surface | Role | Bar |',
  '| :--- | :--- | :---: |',
  '| Sticky | Quick spark | 2x |',
  '| Card | Structured note | 2x |',
  '| Document | Long-form brief | 2x |',
].join('\n')

const BASE_SHAPES = [
  {
    id: 'craft-sticky',
    type: 'note',
    x: 64,
    y: 64,
    w: 224,
    h: 224,
    props: {
      variant: 'sticky',
      color: 'yellow',
      fontFamily: 'sans',
      fontSize: 22,
      textAlign: 'center',
      verticalAlign: 'middle',
      content: 'Idea -> Sketch\n-> Ship',
    },
  },
  {
    id: 'craft-card',
    type: 'note',
    x: 324,
    y: 64,
    w: 320,
    h: 224,
    props: {
      variant: 'card',
      color: '#FFFFFF',
      fontFamily: 'sans',
      fontSize: 14,
      textAlign: 'left',
      verticalAlign: 'top',
      content: [
        '### Local-First Studio',
        '',
        'Vault files stay authoritative on disk with crisp, lag-free editing.',
        '',
        '- Atomic saves on every change',
        '- Instant single-step undo',
      ].join('\n'),
    },
  },
  {
    id: 'craft-text',
    type: 'text',
    x: 680,
    y: 64,
    w: 316,
    h: 108,
    props: {
      fontSize: 16,
      fontFamily: 'sans',
      color: '#1A1A1A',
      content: 'Typography is design — restrained scale, calm rhythm, and live links like the A6 craft guide keep every board readable.',
      htmlContent: FREEFORM_HTML,
    },
  },
  {
    id: 'craft-shape',
    type: 'primitive',
    x: 680,
    y: 192,
    w: 316,
    h: 96,
    props: {
      geo: 'rectangle',
      borderRadius: 14,
      fill: '#E7F5FF',
      stroke: 'rgba(25, 113, 194, 0.35)',
      strokeWidth: 1.5,
      label: 'Review & Refine',
      labelFontFamily: 'sans',
      labelFontSize: 16,
      labelFontWeight: 500,
      labelColor: '#1A1A1A',
    },
  },
  {
    id: 'craft-doc',
    type: 'document',
    x: 64,
    y: 368,
    w: 416,
    h: 356,
    props: {
      title: 'Studio Brief',
      content: DOC_HTML,
      htmlContent: DOC_HTML,
      tags: [],
      background: '#FFFFFF',
      fontSize: 15,
      fontFamily: 'sans',
      textAlign: 'left',
    },
  },
]

async function openCleanBench(page) {
  await serveMermaidRuntimeLocally(page)
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(benchUrl(`test=1&canvasId=craft-sheet-${Date.now()}`))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore && window.__executeEmAction), { timeout: 20_000 })
  await page.addStyleTag({ content: '.nce-grid-layer { display: none !important; }' })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setSelection([])
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

async function seedTableViaEm(page) {
  const shapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
  const plan = compileChanges(
    {
      goal: 'Add structured artifact matrix card',
      changes: [
        {
          op: 'create',
          ref: 'matrix',
          type: 'note',
          text: MATRIX_MARKDOWN,
          color: '#FFFFFF',
          x: 1032,
          y: 64,
          w: 360,
          h: 224,
        },
      ],
    },
    { shapes, viewport: { x: 0, y: 0, w: 1520, h: 980 } },
  )
  expect(plan.error, 'matrix change plan compiled cleanly').toBeUndefined()
  const result = await page.evaluate(
    (batch) => window.__executeEmAction('batch', { batch }),
    { id: `craft-matrix-${Date.now()}`, goal: 'Add structured artifact matrix card', operations: plan.operations },
  )
  expect(result?.success, JSON.stringify(result)).toBe(true)
  const matrixId = plan.created.find((item) => item.ref === 'matrix')?.id
  expect(matrixId).toBeTruthy()
  return matrixId
}

async function seedMindMap(page) {
  const created = await page.evaluate(() => window.__executeEmAction('create_map', {
    label: 'Design System',
    labels: ['Typography', 'Spatial Rhythm', 'Calm Chrome'],
    x: 522,
    y: 446,
  }))
  expect(created?.error).toBeUndefined()
  expect(created.ids).toHaveLength(3)
  const moved = await page.evaluate((mapId) => window.__executeEmAction('move_map', {
    mapId,
    x: 522,
    y: 446,
  }), created.mapId)
  expect(moved?.error).toBeUndefined()
  return created.mapId
}

async function seedComputedMermaid(page) {
  const ok = await page.evaluate(async ({ id, x, y, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const store = window.__canvasStore()
    store.addShape(createComputedShapeData({ id, x, y, w: 420, h: 356, source }))
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[id])
    window.__canvasStore().updateShape(id, result.patch)
    return result.ok
  }, { id: 'craft-mermaid', x: 960, y: 368, source: MERMAID_SOURCE })
  expect(ok, 'Mermaid diagram rendered cleanly').toBe(true)
}

async function platformFontsFor(page, selector) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    })
    if (!nodeId) return []
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts.map((font) => font.familyName)
  } finally {
    await cdp.detach()
  }
}

function rectsOverlap(a, b) {
  const eps = 1
  return (
    a.left + eps < b.right
    && b.left + eps < a.right
    && a.top + eps < b.bottom
    && b.top + eps < a.bottom
  )
}

async function collectShapeBoxes(page) {
  return page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('.nce-shape[data-id]'))
    return els.map((el) => {
      const rect = el.getBoundingClientRect()
      return {
        id: el.getAttribute('data-id'),
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      }
    })
  })
}

async function measureOverflowIssues(page, selectors) {
  return page.evaluate((list) => {
    const issues = []
    for (const { label, selector } of list) {
      const el = document.querySelector(selector)
      if (!el) {
        issues.push(`${label}: missing element (${selector})`)
        continue
      }
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        issues.push(`${label}: zero bounding box`)
        continue
      }
      if (el.scrollHeight > el.clientHeight + 2) {
        issues.push(`${label}: vertical overflow (${el.scrollHeight} > ${el.clientHeight})`)
      }
      if (el.scrollWidth > el.clientWidth + 2) {
        issues.push(`${label}: horizontal overflow (${el.scrollWidth} > ${el.clientWidth})`)
      }
    }
    return issues
  }, selectors)
}

async function clipForSpecimenBoard(page) {
  const bounds = await page.evaluate(() => {
    const shapes = Array.from(document.querySelectorAll('.nce-shape[data-id], .nce-document__title-row'))
    const rects = shapes.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    return {
      left: Math.min(...rects.map((r) => r.left)),
      top: Math.min(...rects.map((r) => r.top)),
      right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    }
  })
  const pad = 36
  return {
    x: Math.max(0, Math.floor(bounds.left - pad)),
    y: Math.max(0, Math.floor(bounds.top - pad)),
    width: Math.ceil(bounds.right - bounds.left + pad * 2),
    height: Math.ceil(bounds.bottom - bounds.top + pad * 2),
  }
}

test('2x craft sheet renders all 8 canvas artifacts cleanly without overlap, clipping, or fallback fonts', async ({ page }) => {
  await openCleanBench(page)

  await page.evaluate((shapes) => {
    const store = window.__canvasStore()
    for (const shape of shapes) store.addShape(shape)
    store.setSelection([])
  }, BASE_SHAPES)

  const matrixId = await seedTableViaEm(page)
  const mapId = await seedMindMap(page)
  await seedComputedMermaid(page)

  // Clear selection and wait for fonts, Mermaid image decode, and all 8 specimens.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.setEditingId(null)
  })
  await page.evaluate(() => document.fonts.ready)

  await expect(page.locator('.nce-shape[data-id="craft-sticky"] .nce-note__body')).toBeVisible()
  await expect(page.locator('.nce-shape[data-id="craft-card"] .nce-note__body h3')).toBeVisible()
  await expect(page.locator('.nce-shape[data-id="craft-text"] .nce-text__content a')).toBeVisible()
  await expect(page.locator('.nce-shape[data-id="craft-shape"] .nce-primitive')).toBeVisible()
  await expect(page.locator('.nce-shape[data-id="craft-doc"] .nce-document mark')).toBeVisible()
  await expect(page.locator(`.nce-shape[data-id="${matrixId}"] table`)).toBeVisible()
  await expect(page.locator('[data-testid="computed-output"]')).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const img = document.querySelector('[data-testid="computed-output"]')
    return Boolean(img && img.complete && img.naturalWidth > 0)
  }), { timeout: 15_000 }).toBe(true)

  // 1. Every specimen renders visibly with non-zero bounds and zero overlaps.
  const boxes = await collectShapeBoxes(page)
  const expectedMinShapes = 11 // 5 base + 1 matrix + 4 mindmap nodes + 1 mermaid
  expect(boxes.length).toBeGreaterThanOrEqual(expectedMinShapes)
  for (const box of boxes) {
    expect(box.width, `${box.id} width`).toBeGreaterThan(0)
    expect(box.height, `${box.id} height`).toBeGreaterThan(0)
  }

  const overlaps = []
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (rectsOverlap(boxes[i], boxes[j])) {
        overlaps.push(`${boxes[i].id} overlaps ${boxes[j].id}`)
      }
    }
  }
  expect(overlaps, 'zero overlapping specimen bounding boxes').toEqual([])

  // 2. Zero text clipping or scroll overflow across every text-bearing artifact.
  const overflowIssues = await measureOverflowIssues(page, [
    { label: 'sticky', selector: '.nce-shape[data-id="craft-sticky"] .nce-note__body' },
    { label: 'card', selector: '.nce-shape[data-id="craft-card"] .nce-note__body' },
    { label: 'text', selector: '.nce-shape[data-id="craft-text"] .nce-text__content' },
    { label: 'document-scroll', selector: '.nce-shape[data-id="craft-doc"] .nce-document__scroll' },
    { label: 'document-content', selector: '.nce-shape[data-id="craft-doc"] .nce-document__content' },
    { label: 'matrix', selector: `.nce-shape[data-id="${matrixId}"] .nce-note__body` },
  ])
  expect(overflowIssues, 'zero text clipping or overflow').toEqual([])

  // 3. Sticky note: centered Inter typography with literal `->` (no fallback font, no `→`).
  const stickyMeta = await page.evaluate(() => {
    const shape = window.__canvasStore().shapes['craft-sticky']
    const noteEl = document.querySelector('.nce-shape[data-id="craft-sticky"] .nce-note')
    const cs = getComputedStyle(noteEl)
    return {
      content: shape.props.content,
      fontFamily: cs.fontFamily,
      textAlign: cs.textAlign,
    }
  })
  expect(stickyMeta.content).toContain('->')
  expect(stickyMeta.content).not.toContain('→')
  expect(stickyMeta.textAlign).toBe('center')
  expect(stickyMeta.fontFamily.toLowerCase()).toContain('inter')

  const stickyFonts = await platformFontsFor(page, '.nce-shape[data-id="craft-sticky"] .nce-note__body')
  expect(stickyFonts.length, 'sticky platform fonts reported').toBeGreaterThan(0)
  expect(stickyFonts.every((name) => /inter/i.test(name)), `expected Inter only, got ${stickyFonts.join(', ')}`).toBe(true)

  const textFonts = await platformFontsFor(page, '.nce-shape[data-id="craft-text"] .nce-text__content')
  expect(textFonts.length, 'freeform text platform fonts reported').toBeGreaterThan(0)
  expect(textFonts.every((name) => /inter/i.test(name)), `expected Inter only, got ${textFonts.join(', ')}`).toBe(true)

  // 4. Rich card: crisp single-layer bottom shadow and rendered Markdown.
  const cardShadow = await page.locator('.nce-shape[data-id="craft-card"] .nce-note--card').evaluate(
    (el) => getComputedStyle(el).boxShadow,
  )
  const shadowLayers = cardShadow.split(/,(?![^(]*\))/).map((layer) => layer.trim())
  expect(shadowLayers, `card shadow: ${cardShadow}`).toHaveLength(1)
  await expect(page.locator('.nce-shape[data-id="craft-card"]')).not.toContainText('###')

  // 5. Freeform text: bold, italic, and link all render cleanly.
  await expect(page.locator('.nce-shape[data-id="craft-text"] strong')).toHaveText('Typography')
  await expect(page.locator('.nce-shape[data-id="craft-text"] em')).toHaveText('design')
  await expect(page.locator('.nce-shape[data-id="craft-text"] a')).toHaveText('A6 craft guide')

  // 6. Shape with label: rounded rect and balanced centered label.
  const shapeInfo = await page.locator('.nce-shape[data-id="craft-shape"]').evaluate((el) => {
    const rect = el.querySelector('svg rect')
    return {
      rx: Number(rect?.getAttribute('rx') || 0),
      text: el.textContent?.trim() || '',
    }
  })
  expect(shapeInfo.rx).toBeGreaterThan(0)
  expect(shapeInfo.text).toBe('Review & Refine')

  // 7. Document: heading, bullet list, highlight, and prose.
  await expect(page.locator('.nce-shape[data-id="craft-doc"] h2')).toHaveText('Design Principles')
  await expect(page.locator('.nce-shape[data-id="craft-doc"] li')).toHaveCount(2)
  await expect(page.locator('.nce-shape[data-id="craft-doc"] mark')).toHaveText('calm and legible')

  // 8. Mind map: root + 3 branches cleanly positioned.
  const mindNodes = await page.evaluate((id) => Object.values(window.__canvasStore().shapes)
    .filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.mapId === id).length, mapId)
  expect(mindNodes).toBe(4)

  // 9. Computed Mermaid: A6 theme, transparent surface, source hidden.
  await expect(page.getByTestId('computed-source')).toHaveCount(0)
  await expect(page.getByTestId('computed-chrome')).toHaveCount(0)
  const mermaidTheme = await page.evaluate(() => window.__canvasStore().shapes['craft-mermaid']?.props?.rendererTheme)
  expect(mermaidTheme).toBe(A6_MERMAID_THEME_ID)

  // 10. Structured table / matrix: real table with headers & rows, no raw pipe markdown.
  const matrixTable = page.locator(`.nce-shape[data-id="${matrixId}"] table`)
  await expect(matrixTable.locator('th')).toHaveCount(3)
  await expect(matrixTable.locator('tbody tr')).toHaveCount(3)
  await expect(page.locator(`.nce-shape[data-id="${matrixId}"]`)).not.toContainText('| Surface')

  // Move pointer out of frame and capture the 2x proof specimen board.
  await page.mouse.move(4, 4)
  const clip = await clipForSpecimenBoard(page)
  await page.screenshot({ path: proofPath('craft-sheet-2x.png'), clip, animations: 'disabled' })
})
