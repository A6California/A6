/**
 * Native Canvas — mind map as a flow diagram.
 *
 * A systems-thinking flow has paths that merge and loop back, which a tree
 * cannot hold. Drag a node's + onto another node to link them; pick Flow in
 * the context menu to lay the map out left to right around those links.
 * Target: /canvas-bench. Shared page, reset between tests.
 */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const PROOF_DIR = path.join('test-results', 'mindmap-flow')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1400, height: 820 } })
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(async () => {
    window.__mindmap = await import('/src/canvas-engine/mindmap/index.js')
  })
  await page.waitForTimeout(800)
})

test.afterAll(async () => { await page?.close() })

/** Notice → Map/Talk/Data, Map → Loop → Lever → Test → Share. Tree only. */
async function buildMap() {
  return page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'Notice a recurring problem', x: 60, y: 300 })
    const [map, talk, data] = mm.createNodes(rootId, ['Map the system', 'Talk to the people in it', 'Look at the data'])
    const [loop] = mm.createNodes(map, ['Find the feedback loop'])
    const [lever] = mm.createNodes(loop, ['Pick a leverage point'])
    const [testStep] = mm.createNodes(lever, ['Run a small test'])
    const [share] = mm.createNodes(testStep, ['Share what changed'])
    mm.applyLayout(mapId)
    store.setSelection([])
    return { mapId, root: rootId, map, talk, data, loop, lever, test: testStep, share }
  })
}

const nodeBox = id => page.locator(`[data-id="${id}"] .nce-mindnode`).boundingBox()

async function dragPlusOnto(fromId, toId) {
  const node = page.locator(`[data-id="${fromId}"] .nce-mindnode`)
  await node.hover()
  const plus = node.locator('.nce-mindnode__add')
  const p = await plus.boundingBox()
  const t = await nodeBox(toId)
  await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2)
  await page.mouse.down()
  await page.mouse.move(p.x + 40, p.y + 30, { steps: 4 })
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 10 })
  await expect(page.locator(`[data-id="${toId}"] .nce-mindnode--link-target`)).toHaveCount(1)
  await page.mouse.up()
}

const links = (mapId) => page.evaluate(id =>
  window.__mindmap.getMapLinks(window.__canvasStore().shapes, id), mapId)

async function shot(name) {
  fs.mkdirSync(PROOF_DIR, { recursive: true })
  await page.mouse.move(5, 5)
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(PROOF_DIR, name) })
}

test('dragging + onto another idea draws a link arrow', async () => {
  const ids = await buildMap()
  await page.waitForTimeout(300)
  await dragPlusOnto(ids.talk, ids.loop)
  const out = await links(ids.mapId)
  expect(out).toEqual([expect.objectContaining({ from: ids.talk, to: ids.loop })])
  // The drag did not also add a child.
  const childCount = await page.evaluate(id =>
    window.__mindmap.getChildren(window.__canvasStore().shapes, id).length, ids.talk)
  expect(childCount).toBe(0)
  // One undo removes the link.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  expect(await links(ids.mapId)).toEqual([])
})

test('clicking + still adds a child', async () => {
  const ids = await buildMap()
  await page.waitForTimeout(300)
  const node = page.locator(`[data-id="${ids.talk}"] .nce-mindnode`)
  await node.hover()
  await node.locator('.nce-mindnode__add').click()
  const childCount = await page.evaluate(id =>
    window.__mindmap.getChildren(window.__canvasStore().shapes, id).length, ids.talk)
  expect(childCount).toBe(1)
})

test('Flow lays a merging, looping map out left to right', async () => {
  const ids = await buildMap()
  await page.waitForTimeout(300)
  await dragPlusOnto(ids.talk, ids.loop)
  await page.evaluate(({ data, loop, lever, test: t, root }) => {
    const mm = window.__mindmap
    mm.createLink(data, loop)
    mm.createLink(data, lever)
    mm.createLink(t, root)
  }, ids)
  await shot('before-mind-map.png')

  // Right-click the start node's left edge (links attach on its right side).
  const rootNode = page.locator(`[data-id="${ids.root}"] .nce-mindnode`)
  await rootNode.click({ button: 'right', position: { x: 12, y: 12 } })
  await page.getByTestId('nce-ctx-grow-flow').click()
  await page.waitForTimeout(300)

  const state = await page.evaluate(({ mapId, talk, data, map, loop, lever, test: t, root }) => {
    const shapes = window.__canvasStore().shapes
    const x = id => shapes[id].x
    return {
      mode: window.__mindmap.getLayoutMode(shapes, mapId),
      loopAfterInputs: [map, talk, data].every(id => x(loop) > x(id)),
      chain: x(root) < x(map) && x(loop) < x(lever) && x(lever) < x(t),
    }
  }, ids)
  expect(state).toEqual({ mode: 'flow', loopAfterInputs: true, chain: true })
  await shot('after-flow.png')

  // Flow stays active in the picker.
  await rootNode.click({ button: 'right', position: { x: 12, y: 12 } })
  await expect(page.getByTestId('nce-ctx-grow-flow')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('nce-ctx-grow-right')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Escape')
})

test('a main-path line in a Flow can be clicked, labelled and deleted like a link', async () => {
  await page.mouse.click(700, 120)
  const ids = await buildMap()
  await page.evaluate(({ mapId }) => window.__mindmap.applyFlow(mapId), ids)
  await page.waitForTimeout(300)
  await shot('flow-lines-before.png')
  const lineId = await page.evaluate(id => {
    const s = Object.values(window.__canvasStore().shapes)
    return s.find(a => a.type === 'arrow' && a.meta?.mindEdge?.childId === id)?.id
  }, ids.loop)
  expect(lineId).toBeTruthy()

  // Click the middle of the Map → Loop line.
  const a = await nodeBox(ids.map)
  const b = await nodeBox(ids.loop)
  const mid = { x: (a.x + a.width + b.x) / 2, y: (a.y + a.height / 2 + b.y + b.height / 2) / 2 }
  await page.mouse.click(mid.x, mid.y)
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([lineId])
  await shot('flow-lines-selected.png')

  // Double-click to label it, like any link.
  await page.mouse.dblclick(mid.x, mid.y)
  await page.keyboard.type('reveals')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(id => window.__canvasStore().shapes[id]?.props?.label, lineId)).toBe('reveals')
  await page.mouse.click(700, 120)
  await shot('flow-lines-labelled.png')

  // Delete unhooks Loop from Map; it becomes a new start of the same map.
  await page.evaluate(id => window.__canvasStore().setSelection([id]), lineId)
  await page.keyboard.press('Delete')
  const after = await page.evaluate(({ loop, mapId }) => {
    const shapes = window.__canvasStore().shapes
    return {
      parent: shapes[loop].meta.mindmap.parentId,
      sameMap: shapes[loop].meta.mindmap.mapId === mapId,
      mode: window.__mindmap.getLayoutMode(shapes, mapId),
    }
  }, ids)
  expect(after).toEqual({ parent: null, sameMap: true, mode: 'flow' })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  expect(await page.evaluate(id => window.__canvasStore().shapes[id].meta.mindmap.parentId, ids.loop)).toBe(ids.map)
})

test('a node under a loop-back link still takes the click', async () => {
  const ids = await buildMap()
  await page.evaluate(({ data, loop, lever, test: t, root, talk, mapId }) => {
    const mm = window.__mindmap
    mm.applyFlow(mapId)
    mm.createLink(talk, loop)
    mm.createLink(data, loop)
    mm.createLink(data, lever)
    mm.createLink(t, root)
    mm.applyLayout(mapId)
  }, ids)
  await page.waitForTimeout(300)
  for (const id of [ids.data, ids.talk, ids.root, ids.loop]) {
    const b = await nodeBox(id)
    for (const [fx, fy] of [[0.1, 0.5], [0.5, 0.5], [0.9, 0.5], [0.5, 0.85]]) {
      await page.evaluate(() => window.__canvasStore().setSelection([]))
      await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy)
      const sel = await page.evaluate(() => [...window.__canvasStore().selectedIds])
      expect(sel, `click at ${fx},${fy}`).toEqual([id])
      // Wait out the double-click window so the next press is a fresh click.
      await page.keyboard.press('Escape')
      await page.waitForTimeout(550)
    }
  }
})

test('a selected idea in a new Flow says how to link, until the first link', async () => {
  await page.mouse.click(700, 120)
  await page.evaluate(() => localStorage.removeItem('a6.mindmap.linkHintDone'))
  const ids = await buildMap()
  const hint = page.locator('.nce-mindnode__link-hint')
  const select = async id => {
    await page.evaluate(id => window.__canvasStore().setSelection([id]), id)
    await page.waitForTimeout(150)
  }

  // A tree map has no hint.
  await select(ids.data)
  await expect(hint).toHaveCount(0)

  await page.evaluate(({ mapId }) => window.__mindmap.applyFlow(mapId), ids)
  await select(ids.data)
  await expect(page.locator(`[data-id="${ids.data}"] .nce-mindnode__link-hint`)).toHaveText('Drag + onto an idea to link')
  await shot('flow-link-hint.png')

  // Two ideas selected: no hint on either.
  await page.evaluate(({ data, talk }) => window.__canvasStore().setSelection([data, talk]), ids)
  await page.waitForTimeout(150)
  await expect(hint).toHaveCount(0)

  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await dragPlusOnto(ids.data, ids.loop)
  await select(ids.talk)
  await expect(hint).toHaveCount(0)

  // Retired on this device: a fresh Flow map stays quiet too.
  const again = await buildMap()
  await page.evaluate(({ mapId }) => window.__mindmap.applyFlow(mapId), again)
  await select(again.data)
  await expect(hint).toHaveCount(0)
  await page.evaluate(() => window.__canvasStore().setSelection([]))
})

test('a link end dragged to another side stays there when the map re-tidies', async () => {
  // Close any context menu an earlier test left open over the canvas.
  await page.mouse.click(700, 120)
  await expect(page.locator('.nce-context-menu__item')).toHaveCount(0)
  const ids = await buildMap()
  const linkId = await page.evaluate(({ test: t, root, mapId }) => {
    const mm = window.__mindmap
    mm.applyFlow(mapId)
    const id = mm.createLink(t, root)
    mm.applyLayout(mapId)
    window.__canvasStore().setSelection([id])
    return id
  }, ids)
  await page.waitForTimeout(300)
  const r = await nodeBox(ids.root)
  // The loop-back enters Notice from below; grab the handle there.
  const handles = page.locator('.nce-connector-handles-layer circle')
  const boxes = []
  for (let i = 0; i < await handles.count(); i++) boxes.push(await handles.nth(i).boundingBox())
  const below = { x: r.x + r.width / 2, y: r.y + r.height }
  const dist = b => Math.hypot(b.x + b.width / 2 - below.x, b.y + b.height / 2 - below.y)
  const h = boxes.filter(Boolean).sort((a, b) => dist(a) - dist(b))[0]
  expect(dist(h)).toBeLessThan(30)
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 6 })
  await page.mouse.move(r.x + r.width / 2, r.y + 4, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const side = () => page.evaluate(id => window.__canvasStore().shapes[id].props.endBinding?.anchor?.side, linkId)
  expect(await side()).toBe('n')

  // A new step re-tidies the map; the chosen side stays.
  await page.evaluate(({ share, mapId }) => {
    const mm = window.__mindmap
    mm.createNodes(share, ['Tell the team'])
    mm.applyLayout(mapId, { force: true })
  }, ids)
  await page.waitForTimeout(300)
  expect(await side()).toBe('n')
  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await shot('flow-chosen-side.png')
})
