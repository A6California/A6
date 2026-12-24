import { mkdirSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { normalizeStyleCard } from '../../server/agent-v2/style/styleCard.js'
import quietEditorial from '../../server/agent-v2/style/fixtures/quiet-editorial.json' with { type: 'json' }
import pocketPoster from '../../server/agent-v2/style/fixtures/pocket-poster.json' with { type: 'json' }
import mintInvitation from '../../server/agent-v2/style/fixtures/mint-invitation.json' with { type: 'json' }

/**
 * Styled spot illustrations: pages drawn through the same compile and batch
 * path Em uses, with spots a live model drew in each style (saved as fixtures,
 * already lifted off their paper). Shots land in test-results/styled-illustrations.
 */

const OUT = 'test-results/styled-illustrations'
const FIXTURES = new URL('./fixtures/illustrations/', import.meta.url)
const CARDS = { 'mint-invitation': mintInvitation, 'quiet-editorial': quietEditorial, 'pocket-poster': pocketPoster }

function withFixtureImages(step) {
  const fill = blocks => blocks.map(block => (typeof block.src === 'string' && block.src.startsWith('fixture:')
    ? { ...block, src: `data:image/png;base64,${readFileSync(new URL(block.src.slice(8), FIXTURES)).toString('base64')}` }
    : block))
  return { ...step, pages: step.pages.map(page => ({ ...page, blocks: fill(page.blocks) })) }
}

const program = JSON.parse(readFileSync(new URL('program.json', FIXTURES), 'utf8'))
const stepFor = styleId => withFixtureImages(program.steps.find(step => step.styleId === styleId))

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

async function drawStyled(styleId, step) {
  const card = normalizeStyleCard(CARDS[styleId])
  const compiled = compileCanvasProgram({
    program: { version: 1, steps: [{ ...step, op: 'composeStyledPages', styleId: card.id, origin: { x: 6000, y: 6000 } }] },
    styleCards: { [card.id]: card },
  })
  expect(compiled.errors).toEqual([])
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  const result = await page.evaluate((batch) => window.__executeEmAction('batch', { batch }), { id: compiled.transactionId, operations: compiled.operations })
  expect(result.errors || []).toEqual([])
  expect(result.applied).toBe(compiled.operations.length)
  await page.evaluate((ids) => window.__canvasStore?.().zoomToShapes?.(ids), compiled.plannedAnchors.map(a => a.frameId))
  // Wait for every picture to finish decoding so the shot never shows half an image.
  await page.waitForFunction(() => [...document.querySelectorAll('.nce-root img')].every(img => img.complete && img.naturalWidth > 0))
  await page.evaluate(() => Promise.all([...document.querySelectorAll('.nce-root img')].map(img => img.decode().catch(() => {}))))
  await page.waitForTimeout(600)
  return compiled
}

const illustrations = compiled => compiled.operations.filter(op => op.params?.config?.meta?.role === 'illustration')

for (const styleId of Object.keys(CARDS)) {
  test(`spots drawn in the ${styleId} style land as editable images on the page`, async () => {
    const step = stepFor(styleId)
    const compiled = await drawStyled(styleId, step)
    const spots = illustrations(compiled)
    const expected = step.pages.flatMap(p => p.blocks).filter(b => b.type === 'image').length
    expect(spots).toHaveLength(expected)
    expect(spots.every(op => op.params.config.fit === 'contain')).toBe(true)
    await expect(page.locator('.nce-root img').first()).toBeVisible()
    await page.locator('.nce-root').screenshot({ path: `${OUT}/${styleId}.png` })
  })
}

test('a page without its pictures keeps a named slot', async () => {
  const step = { pages: [{ blocks: [{ type: 'title', text: 'Study the Firing' }, { type: 'image', subject: 'a kiln with a small flame', beside: 'Every firing leaves clues.' }] }] }
  const compiled = await drawStyled('quiet-editorial', step)
  const hint = compiled.operations.find(op => op.params?.config?.meta?.role === 'illustration-slot' && op.params.config.content)
  expect(hint.params.config.content).toBe('a kiln with a small flame')
  await page.locator('.nce-root').screenshot({ path: `${OUT}/empty-slot.png` })
})
