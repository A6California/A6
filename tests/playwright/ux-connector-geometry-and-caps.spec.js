/**
 * UX regression spec — direct start arrowheads (UX-69), smooth curveHandle +
 * rotated shape ports (UX-74), and CapPicker / preview cap fidelity (UX-10).
 *
 * Run isolated:
 *   A6_PORT=7430 A6_TEST_VAULT=/tmp/a6-ux-vault-c14 A6_TEST_APPDATA=/tmp/a6-ux-appdata-c14 \
 *   A6_NO_BROWSER=1 A6_PROOF_DIR=docs/proof npx playwright test tests/playwright/ux-connector-geometry-and-caps.spec.js
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
})

async function openReadyBench(page) {
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore?.()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore?.().shapes || {}).length)).toBe(0)
}

function parseNums(d) {
  return (String(d || '').match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) || []).map(Number)
}

async function readArrowOpenCaps(page, arrowId) {
  return page.evaluate((id) => {
    const group = document.querySelector(`.nce-arrow-layer [data-id="${id}"]`)
    if (!group) return []
    return [...group.querySelectorAll('path')]
      .map((p) => p.getAttribute('d') || '')
      .filter((d) => /^M\s+[-\d.eE+]+\s+[-\d.eE+]+\s+L\s+[-\d.eE+]+\s+[-\d.eE+]+\s+L\s+[-\d.eE+]+\s+[-\d.eE+]+$/.test(d))
  }, arrowId)
}

test('UX-69: direct, curved, and elbow double-headed arrows point outward at both ends', async ({ page }) => {
  await openReadyBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    for (const [id, y, routing] of [
      ['arr-direct', 120, 'direct'],
      ['arr-curved', 220, 'curved'],
      ['arr-elbow', 320, 'elbow'],
    ]) {
      store.addShape({
        id,
        type: 'arrow',
        x: 120,
        y,
        w: 260,
        h: 1,
        props: {
          startX: 0,
          startY: 0,
          endX: 260,
          endY: 0,
          routing,
          bend: 0,
          color: '#2A2928',
          strokeWidth: 4,
          arrowheadStart: 'arrow',
          arrowheadEnd: 'arrow',
        },
      })
    }
    store.addShape({
      id: 'arr-direct-caps',
      type: 'arrow',
      x: 120,
      y: 420,
      w: 260,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 260,
        endY: 0,
        routing: 'direct',
        bend: 0,
        color: '#2A2928',
        strokeWidth: 4,
        arrowheadStart: 'triangle',
        arrowheadEnd: 'diamond',
      },
    })
  })

  for (const [id, y] of [
    ['arr-direct', 120],
    ['arr-curved', 220],
    ['arr-elbow', 320],
  ]) {
    await expect.poll(async () => (await readArrowOpenCaps(page, id)).length).toBe(2)
    const caps = await readArrowOpenCaps(page, id)
    const parsed = caps.map(parseNums)
    const startCap = parsed.find((n) => Math.abs(n[2] - 120) < 1 && Math.abs(n[3] - y) < 1)
    const endCap = parsed.find((n) => Math.abs(n[2] - 380) < 1 && Math.abs(n[3] - y) < 1)
    expect(startCap, `${id} start cap`).toBeTruthy()
    expect(endCap, `${id} end cap`).toBeTruthy()
    // Start arrowhead points left (<---): both wings lie to the right of tip
    expect(startCap[0], `${id} start wing A`).toBeGreaterThan(startCap[2])
    expect(startCap[4], `${id} start wing B`).toBeGreaterThan(startCap[2])
    // End arrowhead points right (--->): both wings lie to the left of tip
    expect(endCap[0], `${id} end wing A`).toBeLessThan(endCap[2])
    expect(endCap[4], `${id} end wing B`).toBeLessThan(endCap[2])
  }

  const closedCaps = await page.evaluate(() => {
    const group = document.querySelector('.nce-arrow-layer [data-id="arr-direct-caps"]')
    return [...(group?.querySelectorAll('path') || [])]
      .map((p) => p.getAttribute('d') || '')
      .filter((d) => d.endsWith('Z'))
  })
  expect(closedCaps).toHaveLength(2)
})

test('UX-74: bound arrows attach to rotated shape edges and curved handles move smoothly across along = 0', async ({ page }) => {
  await openReadyBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'rot-box',
      type: 'primitive',
      x: 200,
      y: 200,
      w: 200,
      h: 100,
      rotation: 35,
      props: { geo: 'rectangle', fill: '#F5F1E8', stroke: '#2A2928', strokeWidth: 2, label: '35°' },
    })
    store.addShape({
      id: 'target-box',
      type: 'primitive',
      x: 560,
      y: 200,
      w: 160,
      h: 100,
      props: { geo: 'rectangle', fill: '#E7F0F7', stroke: '#2A2928', strokeWidth: 2, label: 'Target' },
    })
    store.addShape({
      id: 'rot-arrow',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 0,
        startBinding: { shapeId: 'rot-box', anchor: { side: 'e', t: 0.5 } },
        endBinding: { shapeId: 'target-box', anchor: { side: 'w', t: 0.5 } },
        routing: 'direct',
        color: '#2A2928',
        strokeWidth: 3,
        arrowheadStart: 'none',
        arrowheadEnd: 'arrow',
      },
    })
  })

  const rad = (35 * Math.PI) / 180
  const expectedX = 300 + 100 * Math.cos(rad)
  const expectedY = 250 + 100 * Math.sin(rad)

  await expect.poll(async () => {
    const d = await page.evaluate(() => {
      const p = document.querySelector('.nce-arrow-layer [data-id="rot-arrow"] path[stroke="#2A2928"]')
      return p?.getAttribute('d') || ''
    })
    return d.startsWith('M ')
  }).toBe(true)

  const shaftNums = await page.evaluate(() => {
    const p = document.querySelector('.nce-arrow-layer [data-id="rot-arrow"] path[stroke="#2A2928"]')
    return (p?.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) || []
  })
  expect(Math.hypot(shaftNums[0] - expectedX, shaftNums[1] - expectedY)).toBeLessThan(2)

  // Verify smooth curved handle across along = 0 by stepping target box across x = 200
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'sweep-a',
      type: 'primitive',
      x: 100,
      y: 100,
      w: 100,
      h: 60,
      props: { geo: 'rectangle', fill: '#FFFFFF', stroke: '#2A2928', strokeWidth: 1.5 },
    })
    store.addShape({
      id: 'sweep-b',
      type: 'primitive',
      x: 206,
      y: 420,
      w: 100,
      h: 60,
      props: { geo: 'rectangle', fill: '#FFFFFF', stroke: '#2A2928', strokeWidth: 1.5 },
    })
    store.addShape({
      id: 'sweep-arrow',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      props: {
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 0,
        startBinding: { shapeId: 'sweep-a', anchor: { side: 'e', t: 0.5 } },
        endBinding: { shapeId: 'sweep-b', anchor: { side: 'w', t: 0.5 } },
        routing: 'curved',
        color: '#1971C2',
        strokeWidth: 3,
        arrowheadStart: 'none',
        arrowheadEnd: 'arrow',
      },
    })
  })

  const c1xs = []
  for (const x of [206, 204, 202, 200, 198, 196, 194]) {
    await page.evaluate((nx) => window.__canvasStore().updateShape('sweep-b', { x: nx }), x)
    await page.waitForFunction((targetX) => {
      const s = window.__canvasStore().shapes['sweep-b']
      return s && s.x === targetX
    }, x)
    const c1x = await page.evaluate(() => {
      const p = document.querySelector('.nce-arrow-layer [data-id="sweep-arrow"] path[stroke="#1971C2"]')
      const d = p?.getAttribute('d') || ''
      const m = d.match(/C\s+([-\d.eE+]+)\s+/)
      return m ? Number(m[1]) : NaN
    })
    expect(Number.isFinite(c1x)).toBe(true)
    c1xs.push(c1x)
  }
  for (let i = 1; i < c1xs.length; i += 1) {
    expect(Math.abs(c1xs[i] - c1xs[i - 1]), `step ${i} c1x delta`).toBeLessThan(25)
  }
})

test('UX-10: preview layer renders start/end caps live and CapPicker renders all 6 non-blank glyphs', async ({ page }) => {
  await openReadyBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setToolStyle('arrow', { arrowheadStart: 'diamond', arrowheadEnd: 'triangle', routing: 'direct' })
    store.setCurrentTool('arrow')
  })

  const rootBox = await page.locator('.nce-root').boundingBox()
  expect(rootBox).toBeTruthy()
  const sx = rootBox.x + 260
  const sy = rootBox.y + 300
  const ex = rootBox.x + 560
  const ey = rootBox.y + 300

  await page.mouse.move(sx, sy)
  await page.mouse.down()
  await page.mouse.move(ex, ey, { steps: 6 })

  await expect(page.locator('.nce-connector-preview-layer path[fill="none"][d$="Z"]')).toBeVisible()
  await expect(page.locator('.nce-connector-preview-layer path[stroke="none"][d$="Z"]')).toBeVisible()
  await page.mouse.up()

  const arrowId = await page.evaluate(() => Object.values(window.__canvasStore().shapes).find((s) => s.type === 'arrow')?.id)
  expect(arrowId).toBeTruthy()
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), arrowId)

  const startPickerBtn = page.locator('button[aria-label^="Start cap"]')
  await expect(startPickerBtn).toBeVisible()
  await startPickerBtn.click()

  const items = page.locator('.nce-rtb__dropdown[role="menu"] .nce-rtb__dropdown-item--row')
  await expect(items).toHaveCount(6)

  const glyphChecks = await page.evaluate(() => {
    return [...document.querySelectorAll('.nce-rtb__dropdown[role="menu"] .nce-rtb__dropdown-item--row')].map((btn) => {
      const label = btn.textContent?.trim() || ''
      const svg = btn.querySelector('svg.nce-rtb__glyph')
      const primitives = svg ? svg.querySelectorAll('path, line, circle') : []
      const bbox = svg?.getBoundingClientRect()
      return {
        label,
        count: primitives.length,
        w: bbox?.width ?? 0,
        h: bbox?.height ?? 0,
      }
    })
  })
  expect(glyphChecks.map((g) => g.label)).toEqual(['None', 'Arrow', 'Circle', 'Bar', 'Triangle', 'Diamond'])
  for (const g of glyphChecks) {
    expect(g.count, `${g.label} SVG primitives`).toBeGreaterThan(0)
    expect(g.w, `${g.label} SVG width`).toBeGreaterThan(4)
    expect(g.h, `${g.label} SVG height`).toBeGreaterThan(2)
  }
})

test('proof: capture 2x screenshot showing direct/curved/elbow arrows, rotated port, and open CapPicker', async ({ page }) => {
  await openReadyBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const addLabel = (id, x, y, text) => store.addShape({
      id,
      type: 'text',
      x,
      y,
      w: 220,
      h: 28,
      props: { content: text, fontSize: 13, fontWeight: 600, color: '#5A5855' },
    })

    // Left column — UX-69: Direct, Curved, and Elbow double-headed arrows
    addLabel('lbl-direct', 110, 72, 'Direct (<---> start aligned)')
    store.addShape({
      id: 'proof-direct',
      type: 'arrow',
      x: 110,
      y: 122,
      w: 300,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 300, endY: 0,
        routing: 'direct', bend: 0, color: '#2A2928', strokeWidth: 3.5,
        arrowheadStart: 'arrow', arrowheadEnd: 'arrow',
      },
    })

    addLabel('lbl-curved', 110, 174, 'Curved (<--->)')
    store.addShape({
      id: 'proof-curved',
      type: 'arrow',
      x: 110,
      y: 224,
      w: 300,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 300, endY: 0,
        routing: 'curved', bend: 0, color: '#2A2928', strokeWidth: 3.5,
        arrowheadStart: 'arrow', arrowheadEnd: 'arrow',
      },
    })

    addLabel('lbl-elbow', 110, 276, 'Elbow (<--->)')
    store.addShape({
      id: 'proof-elbow',
      type: 'arrow',
      x: 110,
      y: 326,
      w: 300,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 300, endY: 0,
        routing: 'elbow', bend: 0, color: '#2A2928', strokeWidth: 3.5,
        arrowheadStart: 'arrow', arrowheadEnd: 'arrow',
      },
    })

    // Right column — UX-74: Rotated shape connection
    addLabel('lbl-rot', 560, 72, 'Rotated 35° port & normal')
    store.addShape({
      id: 'proof-rot-a',
      type: 'primitive',
      x: 560,
      y: 175,
      w: 200,
      h: 100,
      rotation: 35,
      props: { geo: 'rectangle', fill: '#F5EFE2', stroke: '#2A2928', strokeWidth: 2, label: '35° Rotated' },
    })
    store.addShape({
      id: 'proof-rot-b',
      type: 'primitive',
      x: 920,
      y: 200,
      w: 170,
      h: 96,
      props: { geo: 'rectangle', fill: '#E8F0F6', stroke: '#2A2928', strokeWidth: 2, label: 'Target' },
    })
    store.addShape({
      id: 'proof-rot-arrow',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 1, endY: 0,
        startBinding: { shapeId: 'proof-rot-a', anchor: { side: 'e', t: 0.5 } },
        endBinding: { shapeId: 'proof-rot-b', anchor: { side: 'w', t: 0.5 } },
        routing: 'curved', color: '#1971C2', strokeWidth: 3,
        arrowheadStart: 'dot', arrowheadEnd: 'arrow',
      },
    })

    // Bottom — UX-10: Selected arrow with CapPicker open showing all 6 cap icons
    addLabel('lbl-cap', 560, 468, 'CapPicker — all 6 cap glyphs rendered')
    store.addShape({
      id: 'proof-cap-arrow',
      type: 'arrow',
      x: 110,
      y: 492,
      w: 360,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 360, endY: 0,
        routing: 'direct', bend: 0, color: '#2A2928', strokeWidth: 3.5,
        arrowheadStart: 'diamond', arrowheadEnd: 'triangle',
      },
    })
    store.setSelection(['proof-cap-arrow'])
  })

  const startPickerBtn = page.locator('button[aria-label^="Start cap"]')
  await expect(startPickerBtn).toBeVisible()
  await startPickerBtn.click()
  await expect(page.locator('.nce-rtb__dropdown[role="menu"] .nce-rtb__dropdown-item--row')).toHaveCount(6)

  await page.screenshot({ path: proofPath('ux-connector-geometry-and-caps-after.png') })
})
