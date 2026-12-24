import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

/**
 * A6-631: an outside agent over MCP asks before deleting three or more of
 * your items, under the same rule Em follows (src/runtime/bulk-approval.js).
 * No model is involved: the test is the agent, and it drives `POST /mcp`
 * directly, as mcp-board-link.spec.js does.
 *
 * First the cases that must not ask, then the cases that ask: three deletes
 * show the card, Cancel keeps the notes, Apply lands them as one undo.
 */

const AGENT = 'Trip planner agent'
let nextId = 1

async function mcp(request, method, params) {
  const res = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) },
    timeout: 60_000,
  })
  expect(res.status()).toBe(200)
  return (await res.json()).result
}
const agentSays = (request, name, args = {}) => mcp(request, 'tools/call', { name, arguments: args })
const answerText = (result) => result.content.map((part) => part.text || '').join('\n')

/** Open a new board in the window with these notes of yours on it, and connect the agent. */
async function openBoardWithYourNotes(page, request, notes) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const created = await request.post('/api/canvas/create', { data: { title: 'Agent asks first' } })
  expect(created.ok()).toBe(true)
  const board = await created.json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    list.forEach((text, i) => store.addShape({
      id: `yours-${i + 1}`, type: 'note', x: i * 260, y: 0, w: 200, h: 200, pageId: store.currentPageId,
      props: { content: text, variant: 'sticky', color: 'yellow' },
    }))
  }, notes)
  await mcp(request, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: AGENT, version: '1' } })
  await expect.poll(async () => answerText(await agentSays(request, 'list_boards'))).toContain(board.canvasId)
  return board
}

/** The notes of yours still on the board, by their words. */
const yourNotes = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((s) => String(s.id).startsWith('yours-'))
  .map((s) => s.props?.content)
  .sort())

const card = (page) => page.getByTestId('em-approval')

test('an outside agent deletes two of your notes without asking', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights', 'Hotel', 'Budget'])

  const result = await agentSays(request, 'change_board', { board: board.canvasId, changes: [{ op: 'delete', ids: ['yours-1', 'yours-2'] }] })

  expect(result.isError, answerText(result)).toBe(false)
  await expect.poll(() => yourNotes(page)).toEqual(['Budget'])
  await expect(card(page)).toHaveCount(0)
})

test('an outside agent adds three notes without asking', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights'])

  for (const [i, text] of ['Museum', 'Dinner', 'Train'].entries()) {
    const result = await agentSays(request, 'change_board', { board: board.canvasId, changes: [{ op: 'create', type: 'note', text, x: i * 260, y: 400 }] })
    expect(result.isError, answerText(result)).toBe(false)
  }

  await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'note').length)).toBe(4)
  await expect(card(page)).toHaveCount(0)
  expect(await yourNotes(page)).toEqual(['Flights'])
})

test('an outside agent asks before deleting three of your notes, and Cancel keeps them', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights', 'Hotel', 'Budget', 'Packing'])

  const asking = agentSays(request, 'change_board', { board: board.canvasId, changes: [{ op: 'delete', ids: ['yours-1', 'yours-2', 'yours-3'] }] })

  await expect(card(page)).toBeVisible()
  await expect(page.getByTestId('mcp-approval')).toContainText(`${AGENT} asks first`)
  await expect(card(page)).toContainText('deletes 3 items')
  expect(await yourNotes(page)).toEqual(['Budget', 'Flights', 'Hotel', 'Packing'])
  await page.screenshot({ path: proofPath('mcp-bulk-approval-card.png') })

  await page.getByTestId('em-approval-cancel').click()
  const result = await asking

  expect(result.isError).toBe(true)
  expect(answerText(result)).toContain('The user chose not to apply these changes.')
  await expect(card(page)).toHaveCount(0)
  expect(await yourNotes(page)).toEqual(['Budget', 'Flights', 'Hotel', 'Packing'])
})

test('Apply deletes the three notes, and one undo brings them back', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights', 'Hotel', 'Budget', 'Packing'])

  const asking = agentSays(request, 'change_board', { board: board.canvasId, changes: [{ op: 'delete', ids: ['yours-1', 'yours-2', 'yours-3'] }] })
  await expect(card(page)).toBeVisible()
  await page.getByTestId('em-approval-apply').click()
  const result = await asking

  expect(result.isError, answerText(result)).toBe(false)
  await expect.poll(() => yourNotes(page)).toEqual(['Packing'])
  await expect(card(page)).toHaveCount(0)

  await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Z')
  await expect.poll(() => yourNotes(page)).toEqual(['Budget', 'Flights', 'Hotel', 'Packing'])
})

// Em trim proposal, step 1: change_board over MCP asks under the same rule, and its step is one undo.
test('change_board from an outside agent asks before deleting three of your notes, and one undo brings them back', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights', 'Hotel', 'Budget', 'Packing'])

  const asking = agentSays(request, 'change_board', { board: board.canvasId, goal: 'Clear the trip notes', changes: [
    { op: 'delete', ids: ['Flights', 'Hotel', 'Budget'] },
  ] })
  await expect(card(page)).toBeVisible()
  await expect(page.getByTestId('mcp-approval')).toContainText(`${AGENT} asks first`)
  expect(await yourNotes(page)).toEqual(['Budget', 'Flights', 'Hotel', 'Packing'])
  await page.getByTestId('em-approval-apply').click()
  const result = await asking

  expect(result.isError, answerText(result)).toBe(false)
  await expect.poll(() => yourNotes(page)).toEqual(['Packing'])

  await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Z')
  await expect.poll(() => yourNotes(page)).toEqual(['Budget', 'Flights', 'Hotel', 'Packing'])
})

test('change_board from an outside agent lands a whole step by name without asking', async ({ page, request }) => {
  const board = await openBoardWithYourNotes(page, request, ['Flights', 'Hotel'])

  const result = await agentSays(request, 'change_board', { board: board.canvasId, goal: 'Plan the trip', changes: [
    { op: 'update', id: 'Hotel', text: 'Hotel in Bergen' },
    { op: 'create', type: 'note', text: 'Train', beside: 'Flights' },
    { op: 'delete', ids: ['Flights'] },
  ] })

  expect(result.isError, answerText(result)).toBe(false)
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => yourNotes(page)).toEqual(['Hotel in Bergen'])
  await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes).some((s) => s.props?.content === 'Train'))).toBe(true)

  await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Z')
  await expect.poll(() => yourNotes(page)).toEqual(['Flights', 'Hotel'])
})
