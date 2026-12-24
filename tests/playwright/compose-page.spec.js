import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { normalizeStyleCard } from '../../server/agent-v2/style/styleCard.js'
import { composePage } from '../../server/agent-v2/layout/composePage.js'
import quietEditorial from '../../server/agent-v2/style/fixtures/quiet-editorial.json' with { type: 'json' }
import pocketPoster from '../../server/agent-v2/style/fixtures/pocket-poster.json' with { type: 'json' }
import giantNumeral from '../../server/agent-v2/style/fixtures/giant-numeral.json' with { type: 'json' }
import pastelDoodle from '../../server/agent-v2/style/fixtures/pastel-doodle.json' with { type: 'json' }
import mintInvitation from '../../server/agent-v2/style/fixtures/mint-invitation.json' with { type: 'json' }

/**
 * composePage proof: draws pages in a saved style through the same compile and
 * batch path Em's execute_canvas_program uses, then screenshots them. Shots
 * land in test-results/compose-page.
 */

const OUT = 'test-results/compose-page'

const STUDY = [
  { type: 'title', text: 'Study the Firing' },
  {
    type: 'columns',
    columns: [
      { icon: 'search', heading: 'Patterns', subhead: 'What the kiln repeats.', items: ['Cone packs', 'Hot spots', 'Shelf layout', 'Glaze runs'] },
      { icon: 'clock', heading: 'Schedule', subhead: 'How the heat moves.', items: ['Ramp rates', 'Holds', 'Cool down', 'Peak cone'] },
      { icon: 'target', heading: 'Decisions', subhead: 'What you choose.', items: ['Clay body', 'Glaze', 'Placement', 'Timing'] },
      { icon: 'circle-alert', heading: 'Mistakes', subhead: 'What you avoid.', items: ['Crawling', 'Pinholes', 'Bloating', 'Dunting'] },
    ],
  },
  { type: 'lede', text: 'Every firing leaves clues.\nYou improve faster when you read the kiln, not just the pots.' },
  { type: 'list', label: 'How to use it', items: ['Log every firing with cones and notes.', 'Photograph the shelves before unloading.', 'Change one variable at a time.', 'Compare the best and worst piece.'] },
  { type: 'inline', label: 'Useful for', text: 'Glaze tests, new clay bodies, kiln upgrades, studio sharing.' },
]

let page

test.beforeAll(async ({ browser }) => {
  mkdirSync(OUT, { recursive: true })
  page = await browser.newPage({ viewport: { width: 1600, height: 1300 } })
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
})

test.afterAll(async () => {
  await page?.close()
})

/** Compile a composeStyledPages step and apply it as one batch, like Em does. */
async function drawStyled(card, step) {
  const normalized = normalizeStyleCard(card)
  const compiled = compileCanvasProgram({
    program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: normalized.id, origin: { x: 6000, y: 6000 }, ...step }] },
    styleCards: { [normalized.id]: normalized },
  })
  expect(compiled.errors).toEqual([])
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  const result = await page.evaluate((batch) => window.__executeEmAction('batch', { batch }), { id: compiled.transactionId, operations: compiled.operations })
  expect(result.errors || []).toEqual([])
  expect(result.applied).toBe(compiled.operations.length)
  const frameIds = compiled.plannedAnchors.map(anchor => anchor.frameId)
  await page.evaluate((ids) => window.__canvasStore?.().zoomToShapes?.(ids), frameIds)
  await page.waitForTimeout(400)
  return { compiled, result }
}

async function draw(ops) {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  for (const op of ops) {
    await page.evaluate(({ actionType, params }) => window.__executeEmAction(actionType, params), op)
  }
  await page.waitForTimeout(300)
}

test('a postcard in the quiet editorial style draws every block as editable shapes', async () => {
  const result = composePage({
    card: quietEditorial,
    format: 'postcard',
    blocks: STUDY,
    page: { number: 1, count: 4 },
    footer: 'Kiln Notes',
    tagline: 'A studio field guide',
    origin: { x: 6000, y: 6000 },
    idPrefix: 'proof',
  })
  expect(result.ok).toBe(true)
  await draw(result.ops)
  const count = await page.evaluate(() => Object.values(window.__canvasStore().shapes).filter(s => s.meta?.source === 'layout:compose-page').length)
  expect(count).toBe(result.ops.length)
  await page.evaluate((ids) => window.__canvasStore?.().zoomToShapes?.(ids), [result.frameId])
  await page.waitForTimeout(400)
  await page.locator('.nce-root').screenshot({ path: `${OUT}/postcard-study-the-firing.png` })
})

const CRACK = [
  { type: 'title', text: 'Catch the Crack' },
  { type: 'flow', steps: ['Fast cool', 'Stress', 'Dunt', 'Faster firing'], loop: true },
  { type: 'lede', text: 'Rushing the cool usually is not saving time.\nIt is paying for it later.' },
  { type: 'emphasis', text: 'Name the step you are rushing.' },
  { type: 'rule' },
  { type: 'list', label: 'How to use it', items: ['Hold through quartz inversion.', 'Note the hour you opened the lid.', 'If a piece dunts, slow that stage first.'] },
  { type: 'inline', label: 'Useful for', text: 'Thick bases, large platters, flameware.' },
]

for (const [name, card] of Object.entries({ 'pocket-poster': pocketPoster, 'giant-numeral': giantNumeral, 'pastel-doodle': pastelDoodle, 'mint-invitation': mintInvitation })) {
  test(`the same content draws in the ${name} style`, async () => {
    await drawStyled(card, {
      format: 'postcard',
      footer: 'Kiln Notes',
      tagline: 'A studio field guide',
      idPrefix: `proof-${name}`,
      pages: [{ blocks: [{ type: 'eyebrow', text: 'Studio guide' }, ...STUDY] }, { blocks: CRACK }],
    })
    await page.locator('.nce-root').screenshot({ path: `${OUT}/style-${name}.png` })
  })
}

test('a four-page series in the quiet editorial style lands in one batch', async () => {
  const { result } = await drawStyled(quietEditorial, {
    format: 'postcard',
    footer: 'Kiln Notes',
    tagline: 'A studio field guide',
    columns: 4,
    idPrefix: 'proof-series',
    pages: [
      { blocks: STUDY },
      { blocks: CRACK },
      { blocks: [{ type: 'title', text: 'Glaze Like a Chemist' }, { type: 'columns', framed: false, columns: [{ heading: 'Flux', items: ['Melts', 'Moves'] }, { heading: 'Silica', items: ['Glass', 'Hardness'] }, { heading: 'Alumina', items: ['Stiffens', 'Mattes'] }] }, { type: 'lede', text: 'Three oxides do most of the work.\nChange one at a time and write it down.' }, { type: 'inline', label: 'Useful for', text: 'Fixing crazing, running glazes and dull surfaces.' }] },
      { blocks: [{ type: 'title', text: 'Keep the Log' }, { type: 'emphasis', text: 'A firing you did not write down is a firing you will repeat.' }, { type: 'rule' }, { type: 'list', label: 'Write down', items: ['Cone and witness cones.', 'Schedule and holds.', 'Shelf map.', 'What surprised you.'] }] },
    ],
  })
  expect(result.layoutIntegrity?.ok ?? true).toBe(true)
  await page.locator('.nce-root').screenshot({ path: `${OUT}/series.png` })
})

test('a style\'s letter spacing and capitals draw on the canvas and stay editable', async () => {
  const tracked = {
    ...pocketPoster,
    type: {
      ...pocketPoster.type,
      display: { ...pocketPoster.type.display, family: 'sans', weight: 700, case: 'sentence', tracking: -0.05 },
      label: { ...pocketPoster.type.label, case: 'upper', tracking: 0.14 },
    },
  }
  await drawStyled(tracked, {
    format: 'poster',
    idPrefix: 'proof-tracking',
    pages: [{ blocks: [{ type: 'eyebrow', text: 'A field guide' }, { type: 'title', text: 'Ten Ideas for Quiet Design' }, { type: 'lede', text: 'Less, but better.' }] }],
  })
  const drawn = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes).filter(s => s.meta?.source === 'layout:compose-page')
    const style = (role) => {
      const shape = shapes.find(s => s.meta?.role === role)
      const el = document.querySelector(`.nce-shape[data-id="${shape?.id}"] .nce-text__content`)
      const cs = el ? getComputedStyle(el) : null
      return { content: shape?.props.content, letterSpacing: cs?.letterSpacing, textTransform: cs?.textTransform, fontSize: cs?.fontSize }
    }
    return { title: style('title'), eyebrow: style('eyebrow') }
  })
  // Words keep the case they were typed in; the shape draws the capitals.
  expect(drawn.eyebrow.content).toBe('A field guide')
  expect(drawn.eyebrow.textTransform).toBe('uppercase')
  expect(parseFloat(drawn.eyebrow.letterSpacing)).toBeGreaterThan(0)
  expect(parseFloat(drawn.title.letterSpacing)).toBeLessThan(0)
  await page.locator('.nce-root').screenshot({ path: `${OUT}/letter-spacing.png` })
})
