import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * The glance is the board as a person sees it (A6-572). A note in a large
 * serif font and a filled shape are drawn on a real board; the glance of that
 * area is compared pixel by pixel with a screenshot of the same area. The old
 * schematic (Helvetica cards sized by box, no real fonts) is drawn too, as
 * the yardstick: the live glance must sit much closer to the screen than it.
 */

let nextId = 1
async function callTool(request, name, args) {
  const res = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } },
  })
  expect(res.status()).toBe(200)
  return (await res.json()).result
}

test('the glance matches a screenshot of the board, and see_board says so', async ({ page, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title: 'Glance truth' } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'g-note', type: 'note', x: 0, y: 0, w: 320, h: 260, props: { content: 'Calm mornings, warm wood, one green plant', color: 'yellow', fontSize: 36, fontFamily: 'serif' } })
    store.addShape({ id: 'g-box', type: 'primitive', x: 380, y: 40, w: 200, h: 180, props: { geo: 'rectangle', fill: '#E0533A', color: '#E0533A' } })
    store.setSelection([])
    store.setCamera?.({ x: 80, y: 80, z: 1 })
  })
  await page.waitForTimeout(600)

  const crop = { x: 0, y: 0, w: 580, h: 260 }
  const root = await page.locator('.nce-root').boundingBox()
  const cam = await page.evaluate(() => window.__canvasStore().camera)
  expect(cam.z).toBe(1)
  const shot = await page.screenshot({ clip: { x: root.x + (crop.x + cam.x), y: root.y + (crop.y + cam.y), width: crop.w, height: crop.h } })

  const result = await page.evaluate(async ({ crop, screen }) => {
    const { renderGlance } = await import('/src/canvas-engine/export/glanceRenderer.js')
    const shapes = window.__canvasStore().shapes
    const plan = { crop, width: crop.w, height: crop.h, scale: 1, shapeIds: ['g-note', 'g-box'], tags: [], outlined: [] }
    const live = await renderGlance(plan, { shapes })
    const schematic = await renderGlance(plan, { shapes, live: false })
    const pixels = async (url) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      c.width = crop.w
      c.height = crop.h
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0, crop.w, crop.h)
      return ctx.getImageData(0, 0, crop.w, crop.h).data
    }
    const ref = await pixels(screen)
    // Inside the two shapes only: the board around them has a grid the glance leaves out.
    const inside = (x, y) => (x >= 6 && x < 314 && y >= 6 && y < 254) || (x >= 386 && x < 574 && y >= 46 && y < 214)
    const diff = (data) => {
      let sum = 0
      let n = 0
      for (let y = 0; y < crop.h; y += 1) {
        for (let x = 0; x < crop.w; x += 1) {
          if (!inside(x, y)) continue
          const i = (y * crop.w + x) * 4
          sum += Math.abs(data[i] - ref[i]) + Math.abs(data[i + 1] - ref[i + 1]) + Math.abs(data[i + 2] - ref[i + 2])
          n += 3
        }
      }
      return sum / n
    }
    return {
      liveSource: live.source,
      schematicSource: schematic.source,
      liveDiff: diff(await pixels(live.dataUrl)),
      schematicDiff: diff(await pixels(schematic.dataUrl)),
      liveUrl: live.dataUrl,
      schematicUrl: schematic.dataUrl,
    }
  }, { crop, screen: `data:image/png;base64,${shot.toString('base64')}` })

  const fs = await import('node:fs/promises')
  const save = (name, url) => fs.writeFile(proofPath(name), Buffer.from(url.split(',')[1], 'base64'))
  await fs.writeFile(proofPath('glance-truth-screen.png'), shot)
  await save(`glance-truth-live.${result.liveUrl.startsWith('data:image/webp') ? 'webp' : 'png'}`, result.liveUrl)
  await save(`glance-truth-schematic.${result.schematicUrl.startsWith('data:image/webp') ? 'webp' : 'png'}`, result.schematicUrl)
  console.log(`glance diff vs screen: live ${result.liveDiff.toFixed(1)}, schematic ${result.schematicDiff.toFixed(1)}`)

  expect(result.liveSource).toBe('board')
  expect(result.schematicSource).toBe('schematic')
  expect(result.liveDiff).toBeLessThan(12)
  expect(result.liveDiff * 2).toBeLessThan(result.schematicDiff)

  // Over MCP, the picture is the live board: no schematic warning.
  await expect.poll(async () => JSON.stringify((await callTool(request, 'list_boards', {})).content)).toContain(board.canvasId)
  const seen = await callTool(request, 'see_board', { board: board.canvasId, target: 'board' })
  expect(seen.isError).toBe(false)
  expect(seen.content[0].type).toBe('image')
  expect(seen.content[1].text).not.toMatch(/schematic/)
})

test('the glance captures shapes outside the view, which the canvas does not render', async ({ page, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title: 'Glance far' } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'g-near', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'Near', color: 'yellow' } })
    store.addShape({ id: 'g-far', type: 'note', x: 6000, y: 4000, w: 200, h: 200, props: { content: 'Far away', color: 'blue' } })
    store.setSelection([])
    store.setCamera({ x: 80, y: 80, z: 1 })
  })
  await page.waitForTimeout(400)
  expect(await page.locator('.nce-shape[data-id="g-far"]').count()).toBe(0)

  const result = await page.evaluate(async () => {
    const { renderGlance } = await import('/src/canvas-engine/export/glanceRenderer.js')
    const shapes = window.__canvasStore().shapes
    const plan = { crop: { x: 5900, y: 3900, w: 400, h: 400 }, width: 400, height: 400, scale: 1, shapeIds: ['g-far'], tags: [], outlined: [] }
    // Two overlapping glances (a pre-rendered one and a requested one). The
    // second starts once the first has put the shape on the page, so it finds
    // it already there; the first finishing must not take it away from the second.
    const first = renderGlance(plan, { shapes })
    const until = Date.now() + 2000
    while (!document.querySelector('.nce-shape[data-id="g-far"]') && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
    const mountedBeforeSecond = Boolean(document.querySelector('.nce-shape[data-id="g-far"]'))
    const [a, b] = await Promise.all([first, renderGlance(plan, { shapes })])
    return { mountedBeforeSecond, sources: [a.source, b.source], keep: window.__canvasStore().captureKeepIds }
  })
  expect(result.mountedBeforeSecond).toBe(true)
  expect(result.sources).toEqual(['board', 'board'])
  // Rendered only for the capture, then dropped again.
  expect(result.keep).toEqual([])
  await expect(page.locator('.nce-shape[data-id="g-far"]')).toHaveCount(0)
})
