/**
 * A kit-drawn SVG graphic's named values, changed by a person.
 *
 * Em draws a graphic as a program on the construction kit and names the sizes
 * and colours that matter. The Source panel shows those names as fields. A
 * change sends the program, with that one value replaced, to the runtime's
 * sandbox (/api/kit/run); the redrawn graphic lands like a render, with every
 * shared point recomputed, and one undo takes it back.
 *
 * Route: a fresh board from /api/canvas/create (native canvas).
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const SHAPE_ID = 'kit-mark'

/** The A with a crossbar from the svg-graphics skill: the crossbar's ends are computed onto the A's inner edges. */
const PROGRAM = `import { drawing, polygon, line, stage, INK } from '/canvases/_lib/svgkit.mjs'
const barTop = 215, barBottom = 235, accent = '#C85A32'
const inL = line([150, 260], [200, 150]), inR = line([250, 260], [200, 150])
const d = drawing({ width: 400, height: 300 })
d.part('A', polygon([[100, 260], [200, 40], [300, 260], inR.a, inR.b, inL.a]), { fill: INK })
d.part('crossbar', polygon([inL.pointAtY(barTop), inR.pointAtY(barTop), inR.pointAtY(barBottom), inL.pointAtY(barBottom)]), { fill: accent, intent: 'ends exactly on the inner edges of the A' })
stage(d, { goal: 'A mark' })
`

async function openBoard(page, request, title) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.setCurrentTool?.('select')
    store.setCamera?.({ x: 0, y: 0, z: 1 })
  })
}

async function addGraphic(page, source) {
  await page.evaluate(async ({ id, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const { history, updateShapesCommand } = await import('/src/canvas-engine/core/history.js')
    const store = window.__canvasStore()
    const assigned = store.addShape(createComputedShapeData({ id, x: 120, y: 140, w: 400, h: 300, source, props: { renderer: 'svg' } }))
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[assigned], { actor: 'user' })
    history.execute(updateShapesCommand(window.__canvasStore(), [{ id: assigned, ...result.patch }]))
  }, { id: SHAPE_ID, source })
}

const sourceOf = page => page.evaluate(id => window.__canvasStore().shapes[id].props.source, SHAPE_ID)
const crossbarOf = svg => /<path id="crossbar" d="([^"]+)" fill="([^"]+)"/.exec(svg)
const shownSvg = page => page.locator(`.nce-shape[data-id="${SHAPE_ID}"] [data-testid="computed-output"]`).evaluate((img) => {
  const src = img.getAttribute('src') || ''
  return decodeURIComponent(src.slice(src.indexOf(',') + 1))
})

async function openSource(page) {
  await page.evaluate(id => window.__canvasStore().setSelection([id]), SHAPE_ID)
  await page.getByTestId('computed-edit-source').click()
  await expect(page.getByTestId('computed-source-panel')).toBeVisible()
}

test.describe('kit-drawn graphic: named values', () => {
  test('the sandbox draws a program and saves it inside the graphic', async ({ request }) => {
    const answer = await (await request.post('/api/kit/run', { data: { program: PROGRAM } })).json()
    expect(answer.error).toBeUndefined()
    expect(crossbarOf(answer.svg).slice(1)).toEqual(['M170.455 215 L229.545 215 L238.636 235 L161.364 235 Z', '#C85A32'])
    expect(answer.svg).toContain('<metadata id="a6-kit"')
    const broken = await (await request.post('/api/kit/run', { data: { program: 'this is not a program' } })).json()
    expect(broken.svg).toBeUndefined()
    expect(broken.error).toBeTruthy()
  })

  test('changing a value redraws the graphic exactly, and undo takes it back', async ({ page, request }) => {
    await openBoard(page, request, 'Kit values')
    const { svg } = await (await request.post('/api/kit/run', { data: { program: PROGRAM } })).json()
    await addGraphic(page, svg)
    await openSource(page)

    // The program's named values are fields; the lines it computes are not.
    const panel = page.getByTestId('kit-values')
    await expect(panel).toBeVisible()
    await expect(panel.locator('input')).toHaveCount(3)
    await expect(page.getByTestId('kit-value-barTop')).toHaveValue('215')
    await expect(page.getByTestId('kit-value-barBottom')).toHaveValue('235')
    await expect(page.getByTestId('kit-value-accent')).toHaveValue('#c85a32')
    // What Em meant the part to be is shown with it, for the person and for later edits.
    await expect(page.getByTestId('kit-intents')).toContainText('ends exactly on the inner edges of the A')
    await page.screenshot({ path: proofPath('kit-values-before.png') })

    // Lower the top of the crossbar. Its ends stay on the A's inner edges: x is recomputed for y = 225.
    await page.getByTestId('kit-value-barTop').fill('225')
    await expect.poll(async () => crossbarOf(await sourceOf(page))?.[1]).toBe('M165.909 225 L234.091 225 L238.636 235 L161.364 235 Z')
    await expect.poll(async () => crossbarOf(await shownSvg(page))?.[1]).toBe('M165.909 225 L234.091 225 L238.636 235 L161.364 235 Z')
    // The A did not move, and the saved program carries the new value.
    const after = await sourceOf(page)
    expect(after).toContain('<path id="A" d="M100 260 L200 40 L300 260 L250 260 L200 150 L150 260 Z"')
    expect(after).toContain('const barTop = 225, barBottom = 235')
    await expect(page.getByTestId('kit-value-barTop')).toHaveValue('225')
    // The picture does not carry the program.
    expect(await shownSvg(page)).not.toContain('a6-kit')

    await page.getByTestId('kit-value-accent').fill('#2e6f95')
    await expect.poll(async () => crossbarOf(await sourceOf(page))?.[2]).toBe('#2E6F95')
    await page.screenshot({ path: proofPath('kit-values-after.png') })

    // One undo per change.
    await page.evaluate(async () => { const { history } = await import('/src/canvas-engine/core/history.js'); history.undo() })
    await expect.poll(async () => crossbarOf(await sourceOf(page))?.[2]).toBe('#C85A32')
    expect(crossbarOf(await sourceOf(page))[1]).toBe('M165.909 225 L234.091 225 L238.636 235 L161.364 235 Z')
  })

  test('a hand edit to the markup is called out before a value change replaces it', async ({ page, request }) => {
    await openBoard(page, request, 'Kit values, hand edit')
    const { svg } = await (await request.post('/api/kit/run', { data: { program: PROGRAM } })).json()
    await addGraphic(page, svg.replace('fill="#C85A32"', 'fill="#3A7D5C"'))
    await openSource(page)
    await expect(page.getByTestId('kit-values-warning')).toContainText('edited by hand')
  })

  test('hand-written SVG has no values panel', async ({ page, request }) => {
    await openBoard(page, request, 'Kit values, plain')
    await addGraphic(page, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="12"/></svg>')
    await openSource(page)
    await expect(page.getByTestId('computed-source')).toBeVisible()
    await expect(page.getByTestId('kit-values')).toHaveCount(0)
  })
})
