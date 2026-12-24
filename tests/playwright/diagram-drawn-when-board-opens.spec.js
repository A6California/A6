import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { createProjectBoard, loadCanvas } from '../../src/storage/store.js'
import { saveBoardAsk } from '../../src/runtime/board-ask-setting.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'
import { proofPath } from './helpers/proof.js'

/**
 * A graphic made on a board that is not open is drawn when that board opens.
 *
 * Nothing can draw on a board that no window shows, so its file gets the
 * graphic's code and a mark. The person opens the board: the window draws the
 * graphic, takes the mark off and saves the picture with the board.
 *
 * What is real: the window, the runtime, Em's turn and the board's file. What
 * stands in: the model, scripted to make one graphic on the other board. No
 * live spend.
 *
 * Two tests: an SVG graphic, which needs nothing from the network, and a
 * Mermaid diagram, which loads Mermaid as the app does.
 */

const OPEN = 'Trip plan'
const OTHER = 'Route map'
const LAUNCH = 'Launch steps'
const FLOWCHART = 'flowchart LR\n  Plan[Plan] --> Build[Build] --> Ship[Ship]'
const GRAPHIC = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><rect x="10" y="10" width="220" height="100" rx="12" fill="#f6c453"/><text x="120" y="68" text-anchor="middle" font-size="20">Oslo to Bergen</text></svg>'

let t = null
let started = null
const made = new Set()

const slug = (title) => title.toLowerCase().replace(/\s+/g, '-')

test.beforeAll(async () => {
  t = await tempCtx()
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  for (const title of [OPEN, OTHER, LAUNCH]) await createProjectBoard(t.vault, { title }, t.ctx)
  // The person trusts Em on those boards, so no card stands between the ask and the file.
  for (const title of [OTHER, LAUNCH]) await saveBoardAsk(t.vault, `project-${slug(title)}`, 'never', t.ctx)
  started = await startServer(t.vault, {
    ...t.ctx,
    port: 0,
    env: { ...t.env, A6_PORT: '' },
    emActionTimeoutMs: 20_000,
    jevFetch: async () => { throw new Error('offline') },
    llm: async ({ messages }) => {
      // The word "flowchart" loads a skill first, which is a tool message too: go by what was asked, once each.
      const ask = JSON.stringify(messages.filter((m) => m.role === 'user').at(-1)?.content || '')
      const flowchart = ask.includes('flowchart')
      if (made.has(ask)) return { content: flowchart ? 'Added the flowchart.' : 'Added the route map.', toolCalls: [] }
      made.add(ask)
      const args = flowchart
        ? { goal: 'Add the launch steps', board: `project-${slug(LAUNCH)}`, changes: [{ op: 'create', type: 'mermaid', source: FLOWCHART }] }
        : { goal: 'Add a route map', board: `project-${slug(OTHER)}`, changes: [{ op: 'create', type: 'svg', source: GRAPHIC }] }
      return { content: '', toolCalls: [{ id: 'add', name: 'change_board', arguments: args }] }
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

const graphicInFile = async (title) => Object.values((await loadCanvas(t.vault, 'project', slug(title), t.ctx)).document.shapes || {})
  .find((shape) => shape.type === 'computed')

/** Ask Em on the open board, then check the other board's file: the code and the mark, no picture yet. */
async function askEmThenReadFile(page, { ask, reply, title }) {
  await openBoard(page, OPEN)
  await page.getByTestId('em-toggle').click()
  await page.getByTestId('em-input').fill(ask)
  await page.getByTestId('em-input').press('Enter')
  await expect(page.getByTestId('em-message-assistant').last()).toContainText(reply, { timeout: 30_000 })
  const saved = await graphicInFile(title)
  expect(saved.props.lastGoodOutput || '').toBe('')
  expect(saved.meta.computed.drawWhenShown).toBeTruthy()
  return saved
}

/** The person opens the board: the graphic is there, drawn, and then saved with the board, mark off. */
async function openAndSeeItDrawn(page, title, proof) {
  await openBoard(page, title)
  const graphic = page.locator('.nce-computed')
  await expect(graphic).toHaveCount(1)
  await expect(graphic.locator('img.nce-computed__img')).toBeVisible({ timeout: 30_000 })
  await expect(graphic).toHaveAttribute('data-status', 'ready')
  await expect(graphic).not.toContainText('not rendered yet')
  await page.screenshot({ path: proofPath(proof) })
  await expect.poll(async () => {
    const now = await graphicInFile(title)
    return { drawn: Boolean(now.props.lastGoodOutput), marked: Boolean(now.meta?.computed?.drawWhenShown) }
  }, { timeout: 30_000 }).toEqual({ drawn: true, marked: false })
}

test('a graphic Em made on a board that is not open is drawn when the person opens that board', async ({ page }) => {
  const saved = await askEmThenReadFile(page, { ask: 'Put a route map on the Route map board', reply: 'Added the route map.', title: OTHER })
  expect(saved.props.source).toContain('Oslo to Bergen')
  await openAndSeeItDrawn(page, OTHER, 'diagram-drawn-when-board-opens.png')
})

test('a Mermaid diagram Em made on a board that is not open is drawn when the person opens that board', async ({ page }) => {
  const saved = await askEmThenReadFile(page, { ask: 'Add a flowchart of the launch steps to the Launch steps board', reply: 'Added the flowchart.', title: LAUNCH })
  expect(saved.props.source).toBe(FLOWCHART)
  await openAndSeeItDrawn(page, LAUNCH, 'mermaid-drawn-when-board-opens.png')
  expect((await graphicInFile(LAUNCH)).props.lastGoodOutput).toContain('Ship')
})
