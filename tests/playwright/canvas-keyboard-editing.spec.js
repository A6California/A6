/**
 * Typing on the canvas goes where the person means it to.
 *
 *  - A shape you have just drawn is open for its label, so "Start" labels it
 *    instead of switching tools.
 *  - In a mind map, the letters typed right after Enter or Tab land in the new
 *    idea, not in tool shortcuts.
 *  - Canvas shortcuts stay out of the Em box (Shift+1 does not zoom, and `?`
 *    does not open the shortcut list while you type).
 *  - The board's name in the top bar renames the board on double-click.
 *  - `?` lists the keyboard shortcuts, taken from the real keymap.
 */
import { test, expect } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { TOOL_KEYS } from '../../src/canvas-engine/shortcuts.js'

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function openBench(page) {
  await page.addInitScript(() => localStorage.setItem('a6:use-native-canvas', 'true'))
  await page.goto(`/canvas-bench?test=1&canvasId=keyboard-editing-${Date.now()}`)
  await ready(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
  })
}

/** A board of its own, so what one test types never reaches another. */
async function openOwnBoard(page, title) {
  const made = await (await page.request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(`/project/${made.id}`)
  await ready(page)
  return made.id
}

const state = (page) => page.evaluate(() => {
  const store = window.__canvasStore()
  return {
    tool: store.currentTool,
    editingId: store.editingId,
    zoom: store.camera.z,
    shapes: Object.values(store.shapes),
  }
})

test('A shape you have just drawn is open for its label, so typing labels it', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('primitive-rectangle'))
  await page.mouse.click(520, 360)

  // Open for typing right away, still the pointer tool, and the shape is selected.
  await expect.poll(async () => (await state(page)).editingId).not.toBeNull()
  expect((await state(page)).tool).toBe('select')

  // Typed straight away, with no pause: the letters are the label, not tool keys
  // (S is the sticky tool, T is text, A is the connector, R...).
  await page.keyboard.type('Start')
  await expect(page.getByTestId('primitive-label-input')).toHaveValue('Start')
  await page.screenshot({ path: proofPath('keyboard-editing-shape-label.png') })

  await page.mouse.click(900, 600)
  await expect.poll(async () => {
    const { shapes } = await state(page)
    return shapes.filter((shape) => shape.type === 'primitive').map((shape) => shape.props.label)
  }).toEqual(['Start'])
  expect((await state(page)).tool).toBe('select')
})

test('A shape that was drawn and left alone still opens its label on the first double-click', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('primitive-ellipse'))
  await page.mouse.click(520, 360)
  await expect.poll(async () => (await state(page)).editingId).not.toBeNull()
  await page.mouse.click(900, 600) // click away: done with this shape
  await expect.poll(async () => (await state(page)).editingId).toBeNull()

  await page.mouse.dblclick(520, 360)
  await expect.poll(async () => (await state(page)).editingId).not.toBeNull()
  await page.keyboard.type('Second')
  await page.mouse.click(900, 600)
  await expect.poll(async () => {
    const { shapes } = await state(page)
    return shapes.filter((shape) => shape.type === 'primitive').map((shape) => shape.props.label)
  }).toEqual(['Second'])
})

test('In a mind map, the letters typed right after Enter or Tab land in the new idea', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('mindmap'))
  await page.mouse.click(520, 320)

  // Typed with no pause between keys, as a quick typist or a script would.
  await page.keyboard.type('Food')
  await page.keyboard.press('Enter') // a first child of the central idea
  await page.keyboard.type('Drinks')
  await page.keyboard.press('Tab') // closes the editor on Drinks
  await page.keyboard.press('Tab') // Drinks is selected: Tab adds a child to edit
  await page.keyboard.type('Snacks')

  await expect.poll(async () => {
    const { shapes } = await state(page)
    return shapes.filter((shape) => shape.type === 'mindnode')
      .map((shape) => `${shape.props.content}<${shape.meta.mindmap.parentId ? 'child' : 'root'}`)
  }).toEqual(['Food<root', 'Drinks<child', 'Snacks<child'])
  const { shapes, tool } = await state(page)
  expect(tool).toBe('select') // no letter switched the tool
  const byLabel = Object.fromEntries(shapes.filter((s) => s.type === 'mindnode').map((s) => [s.props.content, s]))
  expect(byLabel.Snacks.meta.mindmap.parentId).toBe(byLabel.Drinks.id)
  await page.screenshot({ path: proofPath('keyboard-editing-mindmap-tab.png') })
})

test('Canvas shortcuts stay out of the Em box, and `?` types a question mark there', async ({ page }) => {
  // Em is ready without a model key, so its box takes typing.
  await page.addInitScript(() => localStorage.setItem('a6:muse-greeted', '1'))
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await openOwnBoard(page, `Keys in Em ${Date.now().toString(36)}`)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'k1', type: 'note', x: 3000, y: 2000, w: 200, h: 200, props: { content: 'Far away', variant: 'sticky', color: 'yellow' } })
    store.setSelection(['k1'])
  })
  const before = await state(page)

  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.focus()
  // Shift+1 would zoom to fit, "n" would pick the note tool, "?" would open the list.
  await page.keyboard.type('!n?v')
  await expect(input).toHaveValue('!n?v')
  await expect(page.getByTestId('shortcut-help')).toHaveCount(0)
  const after = await state(page)
  expect(after.zoom).toBe(before.zoom)
  expect(after.tool).toBe(before.tool)

  // And back on the canvas, the same keys are shortcuts again.
  await page.mouse.click(700, 500)
  await page.keyboard.press('Shift+1')
  await expect.poll(async () => (await state(page)).zoom).not.toBe(before.zoom)
})

test('Double-clicking the board name in the top bar renames the board', async ({ page }) => {
  const stamp = Date.now().toString(36)
  const slug = await openOwnBoard(page, `Header name ${stamp}`)
  const title = page.getByTestId('canvas-place')
  await expect(title).toHaveText(`Header name ${stamp}`)

  await title.dblclick()
  const input = page.getByTestId('canvas-place-input')
  await expect(input).toBeFocused()
  await page.screenshot({ path: proofPath('keyboard-editing-header-rename.png'), clip: { x: 0, y: 0, width: 640, height: 48 } })

  // Escape keeps the old name.
  await input.fill('Not this one')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('canvas-place')).toHaveText(`Header name ${stamp}`)

  await title.dblclick()
  await page.getByTestId('canvas-place-input').fill(`Renamed ${stamp}`)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('canvas-place')).toHaveText(`Renamed ${stamp}`)
  await expect.poll(async () => {
    const list = await (await page.request.get('/api/canvas/list')).json()
    return list.boards.find((board) => board.id === slug)?.title
  }).toBe(`Renamed ${stamp}`)

  // Fresh load: the name is the board's, not the window's.
  await page.reload()
  await ready(page)
  await expect(page.getByTestId('canvas-place')).toHaveText(`Renamed ${stamp}`)
})

test('`?` lists the keyboard shortcuts from the real keymap, and Esc closes it', async ({ page }) => {
  await openOwnBoard(page, `Shortcut list ${Date.now().toString(36)}`)
  await page.mouse.click(700, 500)
  await page.keyboard.press('?')

  const help = page.getByTestId('shortcut-help')
  await expect(help).toBeVisible()
  await expect(help).toContainText('Keyboard shortcuts')
  // Every tool letter the canvas really answers to is in the list.
  for (const key of Object.keys(TOOL_KEYS)) {
    await expect(help.locator('kbd', { hasText: new RegExp(`^${key.toUpperCase()}$`) }).first()).toBeVisible()
  }
  await expect(help).toContainText('Add a child and edit it')
  await page.screenshot({ path: proofPath('keyboard-editing-shortcut-help.png') })

  // The canvas keeps quiet while the list is open.
  await page.keyboard.press('n')
  expect((await state(page)).tool).toBe('select')

  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  // Typing a question mark into a note being written does not open the list.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'q1', type: 'note', x: 300, y: 200, w: 200, h: 200, props: { content: '', variant: 'sticky', color: 'yellow' } })
    store.setSelection(['q1'])
    store.setEditingId('q1')
  })
  await expect(page.locator('.ProseMirror').first()).toBeFocused()
  await page.keyboard.type('Why?')
  await expect(page.getByTestId('shortcut-help')).toHaveCount(0)
})
