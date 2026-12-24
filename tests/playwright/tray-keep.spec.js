import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * Tray finishes on a real board. An agent drops a provisional tray over MCP;
 * the person right-clicks an item in it and picks Keep this layout; the same
 * groups come back as the committed finish, in place, one undo away. A
 * committed tray can also be asked for directly.
 */

const GROUPS = {
  'Trust in sync': ['Phone and laptop never agree.', 'Lost a page after a sync conflict.', 'I email myself notes.', 'Offline on the train, then everything duplicated when I got signal.'],
  'Finding things again': ['Search only finds exact words.', 'I remember when, not what.', 'Search inside whiteboard photos.', 'Stopped using tags after a week.'],
  'Capture is too slow': ['The thought is gone before the app opens.', 'One button on the lock screen.', 'Voice notes while driving.', 'Typing on the watch is useless.'],
}
const COLORS = ['#A8DAFF', '#D3BDFF', '#B3EFBD']
const items = Object.entries(GROUPS).flatMap(([section, notes], i) => notes.map((text) => ({ kind: 'note', text, section, color: COLORS[i] })))

let nextId = 1
async function callTool(request, name, args) {
  const res = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } },
  })
  expect(res.status()).toBe(200)
  const result = (await res.json()).result
  expect(result.isError, result.content[0].text.slice(0, 400)).toBe(false)
  return JSON.parse(result.content[0].text)
}

async function openBoard(page, request, title) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await expect.poll(async () => JSON.stringify(await callTool(request, 'list_boards', {}))).toContain(board.canvasId)
  return board
}

const trayState = (page, frameId) => page.evaluate((id) => {
  const shapes = Object.values(window.__canvasStore().shapes)
  const children = shapes.filter((s) => s.parentId === id)
  const frame = window.__canvasStore().shapes[id]
  return {
    finish: frame?.meta?.tray?.finish,
    itemIds: children.filter((s) => s.meta?.role === 'tray-item').map((s) => s.id).sort(),
    roles: children.map((s) => s.meta?.role),
    headings: children.filter((s) => s.meta?.role === 'tray-section-label').map((s) => s.props?.content),
  }
}, frameId)

async function fitAndShoot(page, name) {
  await page.evaluate(() => window.__canvasStore().zoomToFit?.(window.innerWidth, window.innerHeight, 80))
  await page.waitForTimeout(400)
  await page.screenshot({ path: proofPath(name) })
}

test('Keep this layout turns a provisional tray into the committed finish in place', async ({ page, request }) => {
  const board = await openBoard(page, request, 'Tray keep')
  const result = await callTool(request, 'execute_canvas_program', {
    board: board.canvasId,
    goal: 'Interview notes to sort',
    program: { version: 1, steps: [{ op: 'stageArtifacts', title: 'Interview notes', items }] },
  })
  const frameId = result.plannedAnchors[0].tray.frameId
  await expect.poll(async () => (await trayState(page, frameId)).itemIds.length).toBe(12)
  const before = await trayState(page, frameId)
  expect(before.finish).toBe('provisional')
  expect(before.roles).toContain('tray-kicker')
  expect(before.headings).toEqual(Object.keys(GROUPS).map((g) => `${g} · 4`))
  await fitAndShoot(page, 'tray-keep-before.png')

  // Right-click an item inside the tray, not the frame.
  await page.locator(`[data-id="${before.itemIds[0]}"]`).click({ button: 'right', position: { x: 20, y: 20 } })
  await page.getByTestId('nce-ctx-keep-tray').click()

  await expect.poll(async () => (await trayState(page, frameId)).finish).toBe('committed')
  const after = await trayState(page, frameId)
  expect(after.itemIds).toEqual(before.itemIds)
  expect(after.roles).not.toContain('tray-kicker')
  expect(after.roles).not.toContain('tray-hint')
  expect(after.roles.filter((r) => r === 'tray-panel')).toHaveLength(3)
  expect(after.headings).toEqual(Object.keys(GROUPS))
  await fitAndShoot(page, 'tray-keep-after.png')

  // A kept tray no longer offers Keep this. (Keep leaves the frame selected; clear it first.)
  await page.evaluate(() => window.__canvasStore().setSelection([]))
  await page.locator(`[data-id="${before.itemIds[0]}"]`).click({ button: 'right', position: { x: 20, y: 20 } })
  await expect(page.getByTestId('nce-ctx-keep-tray')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // One undo brings the staging tray back.
  await page.locator('.nce-root').click({ position: { x: 5, y: 400 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await trayState(page, frameId)).finish).toBe('provisional')
  expect((await trayState(page, frameId)).roles).toContain('tray-kicker')
})

test('an agent can ask for the committed finish directly', async ({ page, request }) => {
  const board = await openBoard(page, request, 'Tray committed')
  const result = await callTool(request, 'execute_canvas_program', {
    board: board.canvasId,
    goal: 'Affinity map for the team',
    program: { version: 1, steps: [{ op: 'stageArtifacts', title: 'Note-taking interviews', finish: 'committed', items }] },
  })
  expect(result.trayReview?.ok).toBe(true)
  const frameId = result.plannedAnchors[0].tray.frameId
  await expect.poll(async () => (await trayState(page, frameId)).finish).toBe('committed')
  const state = await trayState(page, frameId)
  expect(state.itemIds).toHaveLength(12)
  expect(state.headings).toEqual(Object.keys(GROUPS))
  // Full text, not clamped.
  const longText = await page.evaluate(() => Object.values(window.__canvasStore().shapes).some((s) => (s.props?.content || '').includes('when I got signal.')))
  expect(longText).toBe(true)
  await fitAndShoot(page, 'tray-committed.png')
})
