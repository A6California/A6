/**
 * Regression spec for emboard-4 (A6-612, A6-647):
 *
 * 1. Neighbour text & item scale matching (A6-612): on a board whose nearby
 *    notes are scaled down (font size 14 and compact dimensions), new Em notes
 *    without explicit overrides arrive at font size 14 and within their
 *    neighbours' size range (not default 36px / 240×240). Empty boards still
 *    receive sensible defaults.
 * 2. Nearest clear space near viewport with zero overlap (A6-647): on a
 *    crowded board around the user's viewport, new Em work lands in the
 *    nearest open space near the viewport without overlapping or moving any
 *    existing shape.
 *
 * Em's change list runs through the real change_board tool
 * (server/agent-v2/tools/changeBoard.js) wired to window.__executeEmAction on
 * /canvas-bench. No live model key is used.
 */
import { expect, test } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { handler as changeBoardTool } from '../../server/agent-v2/tools/changeBoard.js'

const VIEW = { x: 0, y: 0, w: 1280, h: 800 }

const sticky = (id, text, x, y, { w = 200, h = 200, color = 'yellow', fontSize, ...props } = {}) => ({
  id,
  type: 'note',
  x,
  y,
  w,
  h,
  props: {
    content: text,
    variant: 'sticky',
    color,
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...props,
  },
})

const overlaps = (a, b, pad = 0) =>
  a.x < b.x + b.w + pad
  && b.x < a.x + a.w + pad
  && a.y < b.y + b.h + pad
  && b.y < a.y + a.h + pad

const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

async function openBoard(page, shapes = []) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    for (const shape of list) store.addShape(shape)
    store.setCamera({ x: 0, y: 0, z: 1 })
  }, shapes)
  const expectedIds = shapes.map((s) => s.id).sort()
  await expect.poll(() =>
    page.evaluate(() => Object.keys(window.__canvasStore().shapes).sort()),
  ).toEqual(expectedIds)
}

async function readShapes(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
}

async function runEmChangeBoard(page, changes, { goal = 'Em board change', viewport = VIEW } = {}) {
  const before = await readShapes(page)
  const run = (action, params) => page.evaluate(([type, args]) => window.__executeEmAction(type, args), [action, params])
  const result = await changeBoardTool({ goal, changes }, {
    getStoreState: () => ({ shapes: before }),
    viewport,
    clientBridge: {
      applyCanvasBatch: (batch) => run('batch', { batch }),
      selectShapes: (ids) => run('manipulate', { operation: 'select', targets: ids }),
      navigate: (operation, params) => run('navigate', { operation, ...params }),
    },
  })
  expect(result.error, `change_board error: ${result.error || ''}`).toBeUndefined()
  expect(result.errors || [], `change_board step errors: ${(result.errors || []).join('; ')}`).toEqual([])
  expect(result.confirmed).toBe(true)
  const createdIds = result.createdIds || []
  if (createdIds.length) {
    await expect.poll(async () => {
      const shapes = await readShapes(page)
      return createdIds.every((id) => Boolean(shapes[id]))
    }).toBe(true)
  }
  return { result, before, after: await readShapes(page) }
}

function expectExistingUnmoved(before, after) {
  for (const [id, was] of Object.entries(before)) {
    const now = after[id]
    expect(now, `existing shape ${id} should remain on board`).toBeTruthy()
    expect({ x: now.x, y: now.y, w: now.w, h: now.h }).toEqual({ x: was.x, y: was.y, w: was.w, h: was.h })
  }
}

/** Brute-force nearest collision-free top-left for `size` near `target` (same metric as A6-647). */
function nearestOpenSpot(occupied, size, view, gap = 40) {
  const target = centre(view)
  let best = null
  for (let x = view.x - 1600; x <= view.x + view.w + 1600; x += 20) {
    for (let y = view.y - 1600; y <= view.y + view.h + 1600; y += 20) {
      const rect = { x, y, w: size.w, h: size.h }
      if (occupied.some((other) => overlaps(rect, other, gap))) continue
      const d = dist(centre(rect), target)
      if (!best || d < best.d) best = { rect, d }
    }
  }
  return best
}

test.describe('A6-612: new work matches nearby neighbours', () => {
  test('new note matches scaled-down nearby notes (fontSize 14 and compact dimensions) over distant defaults', async ({ page }) => {
    const nearby = [
      sticky('near-1', 'Sketch flow', 80, 80, { w: 160, h: 150, color: 'yellow', fontSize: 14 }),
      sticky('near-2', 'Check copy', 280, 80, { w: 170, h: 160, color: 'blue', fontSize: 14 }),
      sticky('near-3', 'Cut scope', 490, 80, { w: 160, h: 170, color: 'green', fontSize: 14 }),
    ]
    // Distant default-size notes far outside the viewport should not override nearby neighbours.
    const distant = [
      sticky('far-1', 'Archive 1', 4200, 3200, { w: 240, h: 240, fontSize: 36 }),
      sticky('far-2', 'Archive 2', 4500, 3200, { w: 240, h: 240, fontSize: 36 }),
      sticky('far-3', 'Archive 3', 4800, 3200, { w: 240, h: 240, fontSize: 36 }),
      sticky('far-4', 'Archive 4', 5100, 3200, { w: 240, h: 240, fontSize: 36 }),
    ]
    await openBoard(page, [...nearby, ...distant])

    const { result, before, after } = await runEmChangeBoard(page, [
      { op: 'create', type: 'note', text: 'Verify print' },
    ], { goal: 'Add a matching note' })

    const made = after[result.createdIds[0]]
    expect(made.props.fontSize).toBe(14)
    expect(made.w).toBeGreaterThanOrEqual(160)
    expect(made.w).toBeLessThanOrEqual(170)
    expect(made.h).toBeGreaterThanOrEqual(150)
    expect(made.h).toBeLessThanOrEqual(170)

    // Verify rendered typography in the browser matches 14px, not default 36px.
    const bodyEl = page.locator(`.nce-shape[data-id="${made.id}"] .nce-note__body`)
    await expect(bodyEl).toBeVisible()
    const renderedFontPx = await bodyEl.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    expect(renderedFontPx).toBe(14)

    expectExistingUnmoved(before, after)
    for (const shape of [...nearby, ...distant]) {
      expect(overlaps(made, shape)).toBe(false)
    }
  })

  test('majority scale wins when neighbours disagree, while explicit overrides stay respected', async ({ page }) => {
    await openBoard(page, [
      sticky('small-1', 'Draft copy', 80, 80, { w: 160, h: 160, fontSize: 14 }),
      sticky('small-2', 'Review type', 280, 80, { w: 170, h: 160, fontSize: 14 }),
      sticky('outlier', 'Hero callout', 500, 80, { w: 240, h: 240, fontSize: 36 }),
    ])

    const { result, before, after } = await runEmChangeBoard(page, [
      { op: 'create', type: 'note', text: 'Polish grid', ref: 'matched' },
      { op: 'create', type: 'note', text: 'Big banner', ref: 'explicit', fontSize: 28, w: 220, h: 200 },
    ], { goal: 'Add matched and explicit notes' })

    const matched = after[result.created.find((c) => c.ref === 'matched').id]
    const explicit = after[result.created.find((c) => c.ref === 'explicit').id]

    expect(matched.props.fontSize).toBe(14)
    expect(matched.w).toBeGreaterThanOrEqual(160)
    expect(matched.w).toBeLessThanOrEqual(170)
    expect(matched.h).toBe(160)

    expect(explicit.props.fontSize).toBe(28)
    expect(explicit.w).toBe(220)
    expect(explicit.h).toBe(200)
    expectExistingUnmoved(before, after)
  })

  test('empty board still gets sensible sticky defaults (36px, 240×240)', async ({ page }) => {
    await openBoard(page, [])

    const { result, after } = await runEmChangeBoard(page, [
      { op: 'create', type: 'note', text: 'First thought' },
    ], { goal: 'Add first note' })

    const made = after[result.createdIds[0]]
    expect(made.props.fontSize).toBe(36)
    expect(made.w).toBe(240)
    expect(made.h).toBe(240)
  })
})

test.describe('A6-647: nearest clear space near viewport with zero overlap', () => {
  test('crowded viewport with an open pocket inside view lands in that pocket without overlapping or moving anything', async ({ page }) => {
    // 5×3 grid covering the 1280×800 viewport, with one open pocket at (820, 280).
    const coords = [
      [40, 40], [300, 40], [560, 40], [820, 40], [1080, 40],
      [40, 280], [300, 280], [560, 280], /* open pocket at (820, 280) */ [1080, 280],
      [40, 520], [300, 520], [560, 520], [820, 520], [1080, 520],
    ]
    const existing = coords.map(([x, y], i) => sticky(`grid-${i}`, `Note ${i}`, x, y, { w: 200, h: 200 }))
    await openBoard(page, existing)

    const { result, before, after } = await runEmChangeBoard(page, [
      { op: 'create', type: 'note', text: 'Fits right here' },
    ], { goal: 'Place note in open pocket' })

    const made = after[result.createdIds[0]]
    expectExistingUnmoved(before, after)
    for (const shape of existing) {
      expect(overlaps(made, shape)).toBe(false)
    }

    // Must land inside the viewport's open pocket instead of jumping outside the view.
    const c = centre(made)
    expect(c.x).toBeGreaterThan(VIEW.x)
    expect(c.x).toBeLessThan(VIEW.x + VIEW.w)
    expect(c.y).toBeGreaterThan(VIEW.y)
    expect(c.y).toBeLessThan(VIEW.y + VIEW.h)
    expect(dist(c, { x: 820 + 100, y: 280 + 100 })).toBeLessThan(100)
  })

  test('fully packed viewport with left/top overflow lands in the nearest open space beside or below the view with zero overlap', async ({ page }) => {
    // Pack the entire viewport and spill past its left and top edges so open space
    // only exists immediately to the right (x >= 1240) and below (y >= 760).
    const existing = []
    let idx = 0
    for (let row = -1; row < 3; row += 1) {
      for (let col = -1; col < 5; col += 1) {
        existing.push(sticky(`packed-${idx}`, `Item ${idx}`, 40 + col * 240, 40 + row * 240, { w: 200, h: 200 }))
        idx += 1
      }
    }
    await openBoard(page, existing)

    const { result, before, after } = await runEmChangeBoard(page, [
      { op: 'create', type: 'document', title: 'Summary', text: '## Findings\n\nClear placement near the viewport.' },
    ], { goal: 'Add summary document near crowded view' })

    const made = after[result.createdIds[0]]
    expectExistingUnmoved(before, after)
    for (const shape of existing) {
      expect(overlaps(made, shape)).toBe(false)
    }

    const best = nearestOpenSpot(existing, { w: made.w, h: made.h }, VIEW, 40)
    expect(dist(centre(made), centre(VIEW))).toBeLessThanOrEqual(best.d + 200)
  })
})
