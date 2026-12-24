/**
 * Native Canvas — a flowchart as a Flow map: decisions and spacing.
 *
 * Em builds a flowchart as a Flow mind map. A step whose label asks a
 * question is a decision, drawn as a diamond with its words inside, in the
 * same font as every other step. Asking for more room re-tidies the map in
 * place: the same nodes and the same arrows, bound the same way round, just
 * further apart. Runs the same actions Em's mind_map tool sends.
 * Target: /canvas-bench. Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PROOF_DIR = path.join('test-results', 'flow-decisions')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 820 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(async () => {
    window.__emMap = await import('/src/canvas-engine/mindmap/museActions.js')
  })
})

test.afterAll(async () => { await page?.close() })

/** Open app → Enter email → Valid input? → Yes: create account → Account active; No: show error loops back. */
async function buildSignup() {
  return page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const run = window.__emMap.executeEmMindmapAction
    const made = run('create_map', { label: 'Open app', labels: ['Enter email'], x: 40, y: 260, direction: 'flow' })
    const [enter] = made.ids
    const [valid] = run('create_nodes', { parentId: enter, labels: ['Valid email and password?'] }).ids
    const [yes, no] = run('create_nodes', { parentId: valid, labels: ['Yes: create account', 'No: show error'] }).ids
    const [done] = run('create_nodes', { parentId: yes, labels: ['Account active'] }).ids
    run('link', { links: [{ fromId: no, toId: enter, label: 'retry' }] })
    store.setSelection([])
    return { mapId: made.mapId, root: made.rootId, enter, valid, yes, no, done }
  })
}

/** Every node and arrow, with what the arrow is bound to. */
const snapshot = () => page.evaluate(() => {
  const shapes = window.__canvasStore().shapes
  const nodes = Object.values(shapes).filter(s => s.type === 'mindnode').map(s => ({ id: s.id, x: s.x, y: s.y, w: s.w }))
  const arrows = Object.values(shapes).filter(s => s.type === 'arrow').map(a => ({
    id: a.id,
    from: a.props.startBinding?.shapeId,
    to: a.props.endBinding?.shapeId,
    label: a.props.label || '',
    heads: `${a.props.arrowheadStart || 'none'}/${a.props.arrowheadEnd || 'none'}`,
  }))
  const byId = (a, b) => a.id.localeCompare(b.id)
  return { nodes: nodes.sort(byId), arrows: arrows.sort(byId) }
})

async function shot(name) {
  fs.mkdirSync(PROOF_DIR, { recursive: true })
  await page.mouse.move(5, 5)
  await page.screenshot({ path: path.join(PROOF_DIR, name) })
}

test('a question in a Flow map is a diamond with its words inside, in the same font as every step', async () => {
  const ids = await buildSignup()
  const diamond = page.locator(`[data-id="${ids.valid}"] .nce-mindnode--decision`)
  await expect(diamond).toHaveCount(1)
  await expect(diamond.locator('.nce-mindnode__diamond polygon')).toHaveCount(1)
  await expect(page.locator('.nce-mindnode--decision')).toHaveCount(1)

  // Each line of the words sits inside the diamond: |dx|/(w/2) + |dy|/(h/2) ≤ 1 at every corner.
  const fit = await page.evaluate((id) => {
    const box = document.querySelector(`[data-id="${id}"] .nce-mindnode`).getBoundingClientRect()
    const text = document.querySelector(`[data-id="${id}"] .nce-mindnode__text`)
    const range = document.createRange()
    range.selectNodeContents(text)
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    let worst = 0
    for (const r of range.getClientRects()) {
      for (const [x, y] of [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]]) {
        worst = Math.max(worst, Math.abs(x - cx) / (box.width / 2) + Math.abs(y - cy) / (box.height / 2))
      }
    }
    return { worst, lines: range.getClientRects().length }
  }, ids.valid)
  expect(fit.lines).toBeGreaterThanOrEqual(1)
  expect(fit.worst).toBeLessThanOrEqual(1)

  const sizes = await page.locator('.nce-mindnode').evaluateAll(els => [...new Set(els.map(el => getComputedStyle(el).fontSize))])
  expect(sizes).toEqual(['14px'])
  await shot('01-decision-diamond.png')
})

test('more room between steps moves every node in place and keeps every arrow as it was', async () => {
  const ids = await buildSignup()
  const before = await snapshot()
  const out = await page.evaluate(mapId => window.__emMap.executeEmMindmapAction('set_spacing', { mapId, gap: 200 }), ids.mapId)
  expect(out.error).toBeUndefined()
  expect(out).toMatchObject({ gapBefore: 96, gap: 200 })

  await expect.poll(async () => {
    const { nodes } = await snapshot()
    const enter = nodes.find(n => n.id === ids.enter)
    const valid = nodes.find(n => n.id === ids.valid)
    return valid.x - (enter.x + enter.w)
  }).toBe(200)
  const after = await snapshot()
  expect(after.nodes.map(n => n.id)).toEqual(before.nodes.map(n => n.id))
  // Same arrows, same ends, same direction, same heads and labels.
  expect(after.arrows).toEqual(before.arrows)
  expect(after.arrows.find(a => a.label === 'retry')).toMatchObject({ from: ids.no, to: ids.enter, heads: 'none/arrow' })
  await shot('02-spaced-in-place.png')
})
