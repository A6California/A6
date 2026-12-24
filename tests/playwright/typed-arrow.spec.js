import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'

/**
 * A typed "->" stays the two characters "->" and Inter draws it as its own
 * arrow (contextual alternates), on every surface, while editing and after.
 * The stored text never holds "→". Mind-map ideas use the text box's editor.
 * Set A6_PROOF_DIR for one picture per surface.
 */

const OUT = process.env.A6_PROOF_DIR
if (OUT) mkdirSync(OUT, { recursive: true })
const TYPED = 'Pro -> next step'

test.use({ deviceScaleFactor: 2 })
test.describe.configure({ mode: 'serial' })

const shot = async (locator, name) => {
  if (OUT) await locator.screenshot({ path: `${OUT}/typed-arrow-${name}.png`, animations: 'disabled' })
}

async function openBoard(page, testInfo) {
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.goto(`/canvas/${freshDailyDate(testInfo)}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]')
}

async function editShape(page, shape) {
  const id = await page.evaluate((s) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    const created = store.addShape(s)
    store.setSelection([created])
    store.setEditingId(created)
    return created
  }, shape)
  return { id, box: page.locator(`.nce-shape[data-id="${id}"]`) }
}

const storedText = (page, id) => page.evaluate((i) => {
  const s = window.__canvasStore().shapes
  const shape = Array.isArray(s) ? s.find((x) => x.id === i) : s[i]
  return JSON.stringify(shape.props)
}, id)

const proseSurfaces = [
  ['text', { type: 'text', x: 120, y: 160, w: 420, h: 40, props: { content: '', fontSize: 24 } }],
  ['sticky', { type: 'note', x: 120, y: 160, w: 260, h: 200, props: { variant: 'sticky', color: 'yellow', content: '', fontSize: 20 } }],
  ['document', { type: 'document', x: 120, y: 160, w: 420, h: 160, props: { title: 'Plan', content: '<p></p>', tags: [], background: '#FFFFFF', fontSize: 18, fontFamily: 'sans', textAlign: 'left' } }],
]

for (const [name, shape] of proseSurfaces) {
  test(`${name}: typed -> stays text and draws as Inter's arrow`, async ({ page }, testInfo) => {
    await openBoard(page, testInfo)
    const { id, box } = await editShape(page, shape)
    const prose = box.locator('.ProseMirror')
    await expect(prose).toBeFocused()
    await page.keyboard.type(TYPED)
    await expect(prose).toContainText(TYPED)
    expect(await prose.evaluate((el) => getComputedStyle(el).fontFeatureSettings)).toContain('calt')
    await shot(box, `${name}-editing`)
    await expect.poll(() => storedText(page, id)).toMatch(/->|-&gt;/)
    expect(await storedText(page, id)).not.toContain('→')
    await page.mouse.click(900, 600)
    await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeFalsy()
    await shot(box, `${name}-display`)
  })
}

test('board journal: typed -> stays text and draws as Inter\'s arrow', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await page.getByTestId('notes-toggle').click()
  const editor = page.getByTestId('notes-editor')
  await editor.click()
  await page.keyboard.type(TYPED)
  await expect(editor).toContainText(TYPED)
  await shot(editor, 'journal')
})

test('shape label: typed -> stays text', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  const { box } = await editShape(page, { type: 'primitive', x: 160, y: 160, w: 300, h: 140, props: { geo: 'rectangle', label: '' } })
  const input = box.getByTestId('primitive-label-input')
  await input.focus()
  await page.keyboard.type('Pro -> next')
  await expect(input).toHaveValue('Pro -> next')
  await shot(box, 'shape-label-editing')
  await page.keyboard.press('Escape')
  await shot(box, 'shape-label-display')
})

test('Em composer: typed -> stays text', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await page.getByTestId('em-toggle').click()
  const input = page.locator('[data-testid="em-input"]:visible')
  await input.click()
  await page.keyboard.type(TYPED)
  await expect(input).toHaveValue(TYPED)
  await shot(input, 'em-composer')
})
