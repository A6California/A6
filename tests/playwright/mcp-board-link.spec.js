import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { proofPath } from './helpers/proof.js'

/**
 * An outside agent drives a real board over MCP (`POST /mcp`): the open window
 * reports itself, the runtime routes Em's canvas tools to it, and the shapes
 * land in the live canvas. No model is involved; the test is the agent.
 */

let nextId = 1
async function mcp(request, method, params) {
  const res = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) },
  })
  expect(res.status()).toBe(200)
  return (await res.json()).result
}
const callTool = (request, name, args = {}) => mcp(request, 'tools/call', { name, arguments: args })
const liveShapes = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes))

test('an outside agent builds on an open board over MCP', async ({ page, context, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const created = await request.post('/api/canvas/create', { data: { title: 'MCP trip' } })
  expect(created.ok()).toBe(true)
  const board = await created.json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })

  const init = await mcp(request, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'playwright', version: '0' } })
  expect(init.serverInfo.name).toBe('a6')

  // The window has said it is here.
  await expect.poll(async () => {
    const listed = await callTool(request, 'list_boards')
    return listed.content[0].text
  }).toContain(board.canvasId)

  const before = (await liveShapes(page)).length
  const notes = [
    { text: 'Flights', x: 0, color: 'yellow' },
    { text: 'Hotel', x: 400, color: 'blue' },
    { text: 'Budget', x: 800, color: 'green' },
  ]
  const ids = []
  for (const n of notes) {
    const result = await callTool(request, 'change_board', { board: board.canvasId, changes: [{ op: 'create', type: 'note', text: n.text, color: n.color, x: n.x, y: 0 }] })
    expect(result.isError, result.content[0].text).toBe(false)
    ids.push(JSON.parse(result.content[0].text).createdIds[0])
  }
  await expect.poll(async () => (await liveShapes(page)).length).toBe(before + 3)
  const linked = await callTool(request, 'change_board', { board: board.canvasId, changes: [{ op: 'connect', from: ids[0], to: ids[1], label: 'then' }] })
  expect(linked.isError, linked.content[0].text).toBe(false)
  await expect.poll(async () => (await liveShapes(page)).filter((s) => s.type === 'arrow').length).toBe(1)

  const texts = (await liveShapes(page)).map((s) => JSON.stringify(s.props || {}))
  for (const n of notes) expect(texts.some((t) => t.includes(n.text))).toBe(true)

  // A second window on another board, focused later, as in a parallel run.
  const other = await context.newPage()
  await other.goto('/home')
  await other.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await expect.poll(async () => (await callTool(request, 'list_boards')).content[0].text).toContain('"home"')

  // Reading back goes through the same window. Name the board: other specs run
  // in parallel against this server and their windows can be focused more recently.
  const observed = JSON.parse((await callTool(request, 'observe_canvas', { board: board.canvasId, reason: 'check' })).content[0].text)
  expect(observed.board).toBe(board.canvasId)
  expect(observed.shapeCount).toBe(before + 4)

  // And the agent can see what it made.
  const seen = await callTool(request, 'see_board', { board: board.canvasId, target: 'board' })
  expect(seen.isError, JSON.stringify(seen.content.at(-1))).toBe(false)
  expect(seen.content[0].type).toBe('image')
  expect(seen.content[0].data.length).toBeGreaterThan(1000)
  await writeFile(proofPath('mcp-see-board.png'), Buffer.from(seen.content[0].data, 'base64'))
  await page.screenshot({ path: proofPath('mcp-board-link.png') })
})

// A6-586: an edit's receipt is the board after the change, once the window's
// layout has re-solved, so the agent needs no second look to find it.
test("an edit's receipt shows where the layout put it", async ({ page, request }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const created = await request.post('/api/canvas/create', { data: { title: 'MCP receipts' } })
  const board = await created.json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await expect.poll(async () => (await callTool(request, 'list_boards')).content[0].text).toContain(board.canvasId)

  // One change each, so the last receipt is the receipt of one edit. `id` is the item that edit made.
  const make = async (change) => {
    const receipt = JSON.parse((await callTool(request, 'change_board', { board: board.canvasId, changes: [{ op: 'create', ...change }] })).content[0].text)
    return { ...receipt, id: receipt.createdIds?.[0] }
  }
  const frame = await make({ type: 'frame', name: 'Day 1', x: 0, y: 0, w: 300, h: 200, autoLayout: { mode: 'stack', gap: 12, padding: 16 } })
  const first = await make({ type: 'note', text: 'Fly in', into: frame.id })
  const second = await make({ type: 'note', text: 'Museum', into: frame.id })
  expect(second.confirmed, JSON.stringify(second)).toBe(true)
  // A window on screen lets its layout run before it answers (boardLink.js).
  expect(second.result.layout).toBe('settled')

  const item = second.result.items.find((i) => i.id === second.id)
  const box = second.result.boxes.find((b) => b.id === frame.id)
  expect(item.parent.id).toBe(frame.id)
  expect(box.children.map((c) => c.id)).toContain(first.id)
  expect(box.children[item.index].id).toBe(second.id)
  // The receipt's place is the live board's place once the layout has run.
  await expect.poll(async () => {
    const s = (await liveShapes(page)).find((shape) => shape.id === second.id)
    return [Math.round(s.x), Math.round(s.y), Math.round(s.w), Math.round(s.h)]
  }).toEqual([item.x, item.y, item.w, item.h])
})
