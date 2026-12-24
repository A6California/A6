import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard, loadCanvas } from '../../src/storage/store.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * Em writes to the board journal on a board whose Notes pane was never opened.
 *
 * What is real: the window, the runtime, Em's turn, her tool, the pane and the
 * board's file. What stands in: the model, scripted to add the words to the
 * id her prompt gives for a journal that is not started. No live spend.
 */

let t = null
let started = null
let told = ''

test.beforeAll(async () => {
  t = await tempCtx()
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  await createProjectBoard(t.vault, { title: 'Trip plan' }, t.ctx)
  started = await startServer(t.vault, {
    ...t.ctx,
    port: 0,
    env: { ...t.env, A6_PORT: '' },
    emActionTimeoutMs: 20_000,
    jevFetch: async () => { throw new Error('offline') },
    llm: async ({ messages }) => {
      told = messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('\n')
      const answer = messages.filter((m) => m.role === 'tool').at(-1)
      if (answer) return { content: JSON.stringify(answer.content).includes('Started this board') ? 'I started this board\'s journal and added it there.' : 'That did not work.', toolCalls: [] }
      return { content: '', toolCalls: [{ id: 'write', name: 'change_board', arguments: { goal: 'Add to the journal', changes: [{ op: 'update', id: 'journal', append: 'Ferry at nine' }] } }] }
    },
  })
})

test.afterAll(async () => {
  await Promise.race([started?.close?.() ?? Promise.resolve(), new Promise((done) => setTimeout(done, 5_000))])
  if (t) await rmTempRoot(t.root)
})

const journalsOnBoard = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((s) => s.meta?.a6Kind === 'board-journal').map((s) => `${s.pageId} ${s.props.content}`))
const journalsInFile = async () => Object.values((await loadCanvas(t.vault, 'project', 'trip-plan', t.ctx)).document.shapes || {})
  .filter((s) => s.meta?.a6Kind === 'board-journal').map((s) => s.props.content)

test('the words are in the Board journal when the person opens the pane for the first time', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(`http://127.0.0.1:${started.port}/project/trip-plan`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  // Opening a board starts no journal.
  expect(await journalsOnBoard(page)).toEqual([])

  await page.getByTestId('em-toggle').click()
  await page.getByTestId('em-input').fill('add this to the board journal: Ferry at nine')
  await page.getByTestId('em-input').press('Enter')
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('I started this board\'s journal', { timeout: 30_000 })
  expect(told).toContain('this board has no journal yet')

  // Kept off the canvas, no card asked, and saved with the board.
  await expect(page.getByTestId('em-approval')).toHaveCount(0)
  await expect(page.locator('.nce-shape').filter({ hasText: 'Ferry at nine' })).toHaveCount(0)
  expect(await journalsOnBoard(page)).toEqual(['a6-hidden <p>Ferry at nine</p>'])
  await expect.poll(journalsInFile, { timeout: 15_000 }).toEqual(['<p>Ferry at nine</p>'])

  await page.getByTestId('notes-toggle').click()
  await expect(page.getByTestId('notes-title')).toHaveText('Board journal')
  await expect(page.getByTestId('notes-editor')).toContainText('Ferry at nine')
  expect(await journalsOnBoard(page)).toHaveLength(1)
  await page.screenshot({ path: proofPath('em-starts-journal.png') })
})
