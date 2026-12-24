/**
 * Diagrams Em draws, from a test run on 2026-11-22:
 *
 * - arrange with a gap keeps that gap (it came out 40px, not 200px);
 * - an elbow arrow goes around the boxes between its ends, and off the lines
 *   of the other arrows (a loop-back ran through box 2 and over the forward
 *   arrows, which then read as double-headed);
 * - a long Flow map goes on in rows (16 steps made a map 4521px wide, 82px tall).
 *
 * The change list is the one Em sent, compiled by changeBoard.js and applied
 * through the real executor (helpers/emBoard.js). No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, proofShot } from './helpers/emBoard.js'

const STEPS = [
  ['plan', '1 · Define the goal\nand research plan'],
  ['recruit', '2 · Select users\nand sample size'],
  ['methods', '3 · Choose methods\nand study format'],
  ['conduct', '4 · Observe and ask\nneutral questions'],
  ['analyze', '5 · Collate, analyze\nand prioritize issues'],
  ['act', '6 · Present evidence\nand recommendations'],
]

const box = (id, text, x, y) => ({ id, type: 'primitive', x, y, w: 260, h: 105, props: { geo: 'rectangle', label: text, color: '#dcefe4' } })
const elbow = (id, from, to, label = '') => ({
  id, type: 'arrow', x: 0, y: 0, w: 1, h: 1,
  props: { startX: 0, startY: 0, endX: 1, endY: 1, startBinding: { shapeId: from }, endBinding: { shapeId: to }, routing: 'elbow', strokeWidth: 2, color: '#2A2928', arrowheadEnd: 'arrow', ...(label ? { label } : {}) },
})

async function boardReady(page) {
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
}

/** The corners of an arrow as drawn: every point in its path, in order. */
async function drawnCorners(page, arrowId) {
  await expect.poll(() => page.locator(`g.nce-arrow[data-id="${arrowId}"]:not(.nce-arrow--hit) path`).count()).toBeGreaterThan(0)
  const d = await page.locator(`g.nce-arrow[data-id="${arrowId}"]:not(.nce-arrow--hit) g path`).first().getAttribute('d')
  const nums = (d.match(/-?\d+(\.\d+)?/g) || []).map(Number)
  const points = []
  for (let i = 0; i + 1 < nums.length; i += 2) points.push({ x: nums[i], y: nums[i + 1] })
  return points
}

/** Does the drawn line pass through the inside of a box? */
function runsThrough(points, r, inset = 2) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (Math.max(a.x, b.x) > r.x + inset && Math.min(a.x, b.x) < r.x + r.w - inset
      && Math.max(a.y, b.y) > r.y + inset && Math.min(a.y, b.y) < r.y + r.h - inset) return true
  }
  return false
}

async function labelBox(page, arrowId) {
  const rect = page.locator(`g.nce-arrow[data-id="${arrowId}"]:not(.nce-arrow--hit) rect`).first()
  return rect.evaluate((el) => ({ x: Number(el.getAttribute('x')), y: Number(el.getAttribute('y')), w: Number(el.getAttribute('width')), h: Number(el.getAttribute('height')) }))
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

test('Em\'s six-step loop: arrange keeps the 200px gap, and the loop-back goes around the boxes', async ({ page }) => {
  await openBoard(page, [])
  await boardReady(page)
  const refs = STEPS.map(([ref]) => ref)
  // The call Em sent (trace 2026-11-22T15-17-05).
  const change = await emChanges(page, [
    ...STEPS.map(([ref, text]) => ({ op: 'create', type: 'rectangle', ref, text, w: 260, h: 105, fontSize: 20, color: ref === 'act' ? '#fff0c2' : '#dcefe4' })),
    { op: 'arrange', ids: ['plan', 'recruit', 'methods', 'act', 'analyze', 'conduct'], layout: 'grid', columns: 3, gap: 200 },
    ...refs.slice(1).map((to, i) => ({ op: 'connect', from: refs[i], to, routing: 'elbow' })),
    { op: 'connect', from: 'act', to: 'plan', label: 'Refine and repeat', routing: 'elbow' },
  ], { goal: 'Diagram the UX research eBook' })
  const id = Object.fromEntries(refs.map((ref) => [ref, change.createdAs(ref).id]))
  await proofShot(page, 'em-diagram-loop-after.png')

  const board = await readBoard(page)
  const at = (ref) => board.shape(id[ref])
  // 200px between columns and between rows, from the real sizes.
  expect(at('recruit').x - (at('plan').x + at('plan').w)).toBe(200)
  expect(at('methods').x - (at('recruit').x + at('recruit').w)).toBe(200)
  expect(at('act').y - (at('plan').y + at('plan').h)).toBe(200)

  const loop = board.arrows().find((a) => a.props.label === 'Refine and repeat')
  const corners = await drawnCorners(page, loop.id)
  for (const ref of ['recruit', 'methods', 'conduct', 'analyze']) expect(runsThrough(corners, at(ref)), ref).toBe(false)
  const label = await labelBox(page, loop.id)
  for (const ref of refs) expect(overlaps(label, at(ref)), `label on ${ref}`).toBe(false)
})

test('An elbow loop-back on a tight grid goes round the outside, not through a box or along another arrow', async ({ page }) => {
  // The board as that run left it: the six boxes 40px apart in reading order.
  const boxes = STEPS.map(([ref, text], i) => box(ref, text, 120 + (i % 3) * 300, 160 + Math.floor(i / 3) * 145))
  const ids = STEPS.map(([ref]) => ref)
  const arrows = [...ids.slice(1).map((to, i) => elbow(`a-${ids[i]}`, ids[i], to)), elbow('a-loop', 'act', 'plan', 'Refine and repeat')]
  await openBoard(page, [...boxes, ...arrows])
  await boardReady(page)
  await page.evaluate(() => window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 }))
  const board = await readBoard(page)
  const corners = await drawnCorners(page, 'a-loop')
  await proofShot(page, 'em-diagram-tight-grid-after.png')

  for (const ref of ['recruit', 'methods', 'conduct', 'analyze']) expect(runsThrough(corners, board.shape(ref)), ref).toBe(false)
  // Not on the forward arrows' line: the loop shares no stretch with 1→2 or 4→5.
  const forward = await drawnCorners(page, 'a-plan')
  const sameRow = (p) => forward.some((q) => Math.abs(q.y - p.y) < 3)
  const between = (p) => p.x > board.shape('plan').x + board.shape('plan').w && p.x < board.shape('recruit').x
  expect(corners.filter((p) => sameRow(p) && between(p))).toHaveLength(0)
  const label = await labelBox(page, 'a-loop')
  for (const ref of ids) expect(overlaps(label, board.shape(ref)), `label on ${ref}`).toBe(false)
})

test('A 16-step Flow map goes on in rows of at most six, and stays readable', async ({ page }) => {
  await openBoard(page, [])
  await boardReady(page)
  // The map Em built (trace 2026-11-22T15-06-21): a main path, two decisions, a link and a loop-back.
  const map = await page.evaluate(async () => {
    const mm = await import('/src/canvas-engine/mindmap/index.js')
    const { mapId, rootId } = mm.createMap({ label: 'Identify learning questions', x: 80, y: 80 })
    let last = rootId
    const step = (label) => { [last] = mm.createNodes(last, [label]); return last }
    const themes = step('Prioritize 5–6 themes')
    for (const label of ['Plan research sessions', 'Prepare questions and script', 'Assign and brief observers', 'Conduct consented sessions', 'Clean and combine notes', 'Analyze patterns and pain points', 'Recommend design iterations']) step(label)
    const early = step('Early project stage?')
    const [typologies, share] = mm.createNodes(early, ['Yes: create user typologies', 'No: share research findings'])
    const [iterate] = mm.createNodes(share, ['Iterate the service design'])
    const [more] = mm.createNodes(iterate, ['More research needed?'])
    const [repeat] = mm.createNodes(more, ['Yes: plan another round', 'No: conclude research'])
    mm.createLink(typologies, share)
    const loop = mm.createLink(repeat, themes)
    const store = window.__canvasStore()
    store.updateShapes([{ id: loop, props: { ...store.shapes[loop].props, label: 'revisit and test' } }])
    mm.applyFlow(mapId)
    return { mapId }
  })
  await expect.poll(() => page.evaluate((mapId) => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.mapId === mapId).length, map.mapId)).toBe(16)
  await proofShot(page, 'em-flow-rows-after.png')

  const nodes = (await readBoard(page)).all.filter((s) => s.type === 'mindnode' && s.meta?.mindmap?.mapId === map.mapId)
  const left = Math.min(...nodes.map((n) => n.x))
  const right = Math.max(...nodes.map((n) => n.x + n.w))
  const top = Math.min(...nodes.map((n) => n.y))
  const bottom = Math.max(...nodes.map((n) => n.y + n.h))
  // Was 4521 × 82.
  expect(right - left).toBeLessThan(2200)
  expect((right - left) / (bottom - top)).toBeLessThan(4)
  // No two steps on top of each other.
  for (const a of nodes) for (const b of nodes) if (a.id < b.id) expect(overlaps(a, b), `${a.props?.content} / ${b.props?.content}`).toBe(false)
})
