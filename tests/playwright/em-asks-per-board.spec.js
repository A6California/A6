import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * A6-611: you set, per board, when Em asks before changing it.
 *
 * Settings → Em → Asking first has three choices for the open board. New
 * boards start at the first:
 *   - Before deleting several (of your things)
 *   - Only what undo can't fix
 *   - Never on this board
 *
 * Each test picks a choice in Settings the way a person does, then asks Em to
 * clear three of their notes. The Apply card shows, or it does not.
 *
 * What is real: the window, Settings, the runtime, Em's turn and the rule
 * that decides when to ask. What stands in: the model, which is scripted to
 * delete the three notes. No live spend.
 */

const YOUR_NOTES = ['Flights', 'Hotel', 'Budget']
const BOARDS = { several: 'Trip several', undo: 'Trip undo', never: 'Trip never', fresh: 'Trip fresh' }

let t = null
let started = null

test.beforeAll(async () => {
  t = await tempCtx()
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  for (const title of Object.values(BOARDS)) await createProjectBoard(t.vault, { title }, t.ctx)
  started = await startServer(t.vault, {
    ...t.ctx,
    port: 0,
    env: { ...t.env, A6_PORT: '' },
    emActionTimeoutMs: 20_000,
    jevFetch: async () => { throw new Error('offline') },
    // Em clears the three notes in one change; once she hears back, she says so.
    llm: async ({ messages }) => (messages.some((m) => m.role === 'tool')
      ? { content: 'Cleared.', toolCalls: [] }
      : { content: '', toolCalls: [{ id: 'clear', name: 'change_board', arguments: { goal: 'Clear the notes', changes: [{ op: 'delete', ids: ['yours-1', 'yours-2', 'yours-3'] }] } }] }),
  })
})

test.afterAll(async () => {
  await Promise.race([started?.close?.() ?? Promise.resolve(), new Promise((done) => setTimeout(done, 5_000))])
  if (t) await rmTempRoot(t.root)
})

const slug = (title) => title.toLowerCase().replace(/\s+/g, '-')

/** Open the board with your three notes on it. */
async function openBoardWithYourNotes(page, title) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(`http://127.0.0.1:${started.port}/project/${slug(title)}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    list.forEach((text, i) => store.addShape({
      id: `yours-${i + 1}`, type: 'note', x: 120 + i * 260, y: 160, w: 200, h: 200, pageId: store.currentPageId,
      props: { content: text, variant: 'sticky', color: 'yellow' },
    }))
  }, YOUR_NOTES)
}

const askSetting = (page) => page.getByTestId('em-board-ask')

/** Settings → Em, the "Asking first" row for this board. */
async function openAskingFirst(page) {
  await page.getByTestId('settings-toggle').click()
  await page.getByTestId('settings-modal').getByRole('button', { name: 'Em', exact: true }).click()
  await expect(askSetting(page)).toBeEnabled()
}

async function pickInSettings(page, label) {
  await openAskingFirst(page)
  await askSetting(page).selectOption({ label })
  await page.getByRole('button', { name: 'Close Settings' }).click()
}

async function askEmToClearTheNotes(page) {
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill('Clear these three notes')
  await input.press('Enter')
}

const notesLeft = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((s) => String(s.id).startsWith('yours-')).map((s) => s.props?.content).sort())
const card = (page) => page.getByTestId('em-approval')
const emSays = (page) => page.getByTestId('em-message-assistant').last()

test('a new board starts at "Before deleting several"', async ({ page }) => {
  await openBoardWithYourNotes(page, BOARDS.fresh)
  await openAskingFirst(page)
  await expect(askSetting(page)).toHaveValue('several')
  await expect(askSetting(page).locator('option:checked')).toHaveText('Before deleting several')
  await page.getByTestId('settings-modal').locator('[data-setting-id="em.boardAsk"]').screenshot({ path: proofPath('em-asks-per-board-setting.png') })
})

test('"Ask before deleting several": Em shows the Apply card, and nothing is deleted while it waits', async ({ page }) => {
  await openBoardWithYourNotes(page, BOARDS.several)
  await pickInSettings(page, 'Before deleting several')

  await askEmToClearTheNotes(page)

  await expect(card(page)).toBeVisible({ timeout: 30_000 })
  expect(await notesLeft(page)).toEqual(['Budget', 'Flights', 'Hotel'])
  await page.screenshot({ path: proofPath('em-asks-per-board-several.png') })
  await card(page).getByTestId('em-approval-cancel').click()
  await expect(card(page)).toHaveCount(0)
  await expect(emSays(page)).toContainText('Cleared.', { timeout: 30_000 })
  expect(await notesLeft(page)).toEqual(['Budget', 'Flights', 'Hotel'])
})

test('"Only ask before what undo can\'t fix": Em clears the three notes with no card', async ({ page }) => {
  await openBoardWithYourNotes(page, BOARDS.undo)
  await pickInSettings(page, 'Only what undo can’t fix')

  await askEmToClearTheNotes(page)

  await expect(emSays(page)).toContainText('Cleared.', { timeout: 30_000 })
  await expect.poll(() => notesLeft(page)).toEqual([])
  await expect(card(page)).toHaveCount(0)
})

test('"Never ask on this board": Em clears the three notes with no card, and other boards still ask', async ({ page }) => {
  await openBoardWithYourNotes(page, BOARDS.never)
  await pickInSettings(page, 'Never on this board')

  await askEmToClearTheNotes(page)

  await expect(emSays(page)).toContainText('Cleared.', { timeout: 30_000 })
  await expect.poll(() => notesLeft(page)).toEqual([])
  await expect(card(page)).toHaveCount(0)
  await page.screenshot({ path: proofPath('em-asks-per-board-never.png') })

  // The choice stays with this board: the fresh board still starts at asking.
  const fresh = await page.request.get(`http://127.0.0.1:${started.port}/api/muse/board-ask?canvasId=project-${slug(BOARDS.fresh)}`)
  expect((await fresh.json()).choice).toBe('several')
})
