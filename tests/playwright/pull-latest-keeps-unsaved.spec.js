/**
 * A6-629. "Pull latest" on the sync-conflict banner loads the folder's copy
 * of the board. Shapes this window added after saving stopped exist only
 * here; Pull latest must keep them, not replace them with the folder's copy.
 *
 * Route: /canvas-bench?cloud=1 (native canvas, vault save on).
 */
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'
const CANVAS = 'pull-keeps-unsaved'

const boardFile = () => readFile(`${VAULT}/canvases/projects/${CANVAS}.json`, 'utf8').catch(() => '')

const addNote = (page, id, text, x) => page.evaluate(({ id, text, x }) => {
  window.__canvasStore().addShape({ id, type: 'note', x, y: 80, w: 220, h: 180, props: { content: text, color: 'yellow' } })
}, { id, text, x })

const notesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'note').map((shape) => shape.props.content).sort())

test('Pull latest keeps the notes this window never saved', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&cloud=1&canvasId=${CANVAS}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })

  await addNote(page, 'saved', 'saved first', 80)
  await expect.poll(async () => (await boardFile()).includes('saved first'), { timeout: 12_000 }).toBe(true)

  // Another window saves the board: the folder moves on without this window.
  await page.evaluate(async (canvasId) => {
    const loaded = await (await fetch(`/api/canvas/load?canvasId=${canvasId}`)).json()
    const snapshot = { ...loaded.snapshot, shapes: { ...loaded.snapshot.shapes, other: { id: 'other', type: 'note', x: 80, y: 400, w: 220, h: 180, props: { content: 'from another window', color: 'yellow' } } } }
    delete snapshot.camera
    await fetch('/api/canvas/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvasId, snapshot, baseUpdatedAt: String(loaded.rev) }) })
  }, `project-${CANVAS}`)

  // This window's next note cannot save: the banner shows.
  await addNote(page, 'unsaved', 'never saved', 400)
  await expect(page.getByTestId('sync-conflict-banner')).toBeVisible({ timeout: 12_000 })

  await page.getByTestId('sync-conflict-pull').click()
  await expect(page.getByTestId('sync-conflict-banner')).toHaveCount(0)
  expect(await notesOn(page)).toEqual(['from another window', 'never saved', 'saved first'])
  await expect.poll(async () => (await boardFile()).includes('never saved'), { timeout: 12_000 }).toBe(true)
})
