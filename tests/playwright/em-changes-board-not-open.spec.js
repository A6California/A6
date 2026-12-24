import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard, loadCanvas } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * Em, asked on one board, adds a note to another board that is not open.
 *
 * The person is on "Trip plan" and asks Em to put a note on another board.
 * Nothing can undo a change to a board that is not open, so the Apply card
 * shows first and names that board. The other board's own "When Em asks"
 * choice decides: on a board set to "Never on this board" there is no card.
 *
 * What is real: the window, Settings, the runtime, Em's turn, the card and
 * the board's file. What stands in: the model, scripted to add one note to
 * the board the person names. No live spend.
 */

const OPEN = 'Trip plan'
const OTHER = { asks: 'Packing list', cancelled: 'Gift ideas', never: 'Reading list' }

let t = null
let started = null

const slug = (title) => title.toLowerCase().replace(/\s+/g, '-')
const boardId = (title) => `project-${slug(title)}`

test.beforeAll(async () => {
  t = await tempCtx()
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  for (const title of [OPEN, ...Object.values(OTHER)]) await createProjectBoard(t.vault, { title }, t.ctx)
  started = await startServer(t.vault, {
    ...t.ctx,
    port: 0,
    env: { ...t.env, A6_PORT: '' },
    emActionTimeoutMs: 20_000,
    jevFetch: async () => { throw new Error('offline') },
    // Em adds one note to the board the person named; once she hears back, she says what happened.
    llm: async ({ messages }) => {
      const answer = messages.filter((m) => m.role === 'tool').at(-1)
      if (answer) return { content: JSON.stringify(answer.content).includes('not to apply') ? 'Left it alone.' : 'Added.', toolCalls: [] }
      const asked = JSON.stringify(messages.filter((m) => m.role === 'user').at(-1)?.content || '')
      const board = asked.match(/project-[a-z-]+/)?.[0]
      return { content: '', toolCalls: [{ id: 'add', name: 'change_board', arguments: { goal: 'Add a note', board, changes: [{ op: 'create', type: 'note', text: 'Passport' }] } }] }
    },
  })
})

test.afterAll(async () => {
  await Promise.race([started?.close?.() ?? Promise.resolve(), new Promise((done) => setTimeout(done, 5_000))])
  if (t) await rmTempRoot(t.root)
})

async function openBoard(page, title) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(`http://127.0.0.1:${started.port}/project/${slug(title)}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
}

async function askEmToAddTo(page, title) {
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill(`Add Passport to ${boardId(title)}`)
  await input.press('Enter')
}

/** Settings → Em → Asking first, for the board that is open. */
async function pickInSettings(page, label) {
  await page.getByTestId('settings-toggle').click()
  await page.getByTestId('settings-modal').getByRole('button', { name: 'Em', exact: true }).click()
  await expect(page.getByTestId('em-board-ask')).toBeEnabled()
  await page.getByTestId('em-board-ask').selectOption({ label })
  await page.getByRole('button', { name: 'Close Settings' }).click()
}

const card = (page) => page.getByTestId('em-approval')
const emSays = (page) => page.getByTestId('em-message-assistant').last()
const notesOnOpenBoard = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).map((s) => s.props?.content || ''))
const notesInFile = async (title) => Object.values((await loadCanvas(t.vault, 'project', slug(title), t.ctx)).document.shapes || {})
  .map((shape) => shape.props?.content || '')

test('Em asks on a card that names the other board, and Apply puts the note there', async ({ page }) => {
  await openBoard(page, OPEN)
  await askEmToAddTo(page, OTHER.asks)

  await expect(card(page)).toBeVisible({ timeout: 30_000 })
  await expect(card(page)).toContainText(`On “${OTHER.asks}”, a board that is not open.`)
  await expect(card(page)).toContainText('adds 1 new one')
  expect(await notesInFile(OTHER.asks)).toEqual([])
  await page.screenshot({ path: proofPath('em-changes-board-not-open-card.png') })

  await card(page).getByTestId('em-approval-apply').click()
  await expect(emSays(page)).toContainText('Added.', { timeout: 30_000 })
  expect((await notesInFile(OTHER.asks)).join()).toContain('Passport')
  // The board the person is on is as it was.
  expect((await notesOnOpenBoard(page)).join()).not.toContain('Passport')

  // The person opens the other board: the note is there.
  await openBoard(page, OTHER.asks)
  await expect(page.locator('.nce-shape').filter({ hasText: 'Passport' })).toHaveCount(1)
  await page.screenshot({ path: proofPath('em-changes-board-not-open-after.png') })
})

test('Cancel leaves the other board as it was', async ({ page }) => {
  await openBoard(page, OPEN)
  await askEmToAddTo(page, OTHER.cancelled)

  await expect(card(page)).toBeVisible({ timeout: 30_000 })
  await card(page).getByTestId('em-approval-cancel').click()
  await expect(emSays(page)).toContainText('Left it alone.', { timeout: 30_000 })
  expect(await notesInFile(OTHER.cancelled)).toEqual([])
})

test('a board set to "Never on this board" gets the note with no card', async ({ page }) => {
  // The person sets it on that board, the way they would, then goes back to the trip plan.
  await openBoard(page, OTHER.never)
  await pickInSettings(page, 'Never on this board')
  await openBoard(page, OPEN)

  await askEmToAddTo(page, OTHER.never)

  await expect(emSays(page)).toContainText('Added.', { timeout: 30_000 })
  await expect(card(page)).toHaveCount(0)
  expect((await notesInFile(OTHER.never)).join()).toContain('Passport')
})
