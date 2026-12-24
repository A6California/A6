/**
 * Native canvas — note/card Markdown rendering.
 *
 * Route: /canvas-bench (DEV). Local bench has no __executeEmAction /
 * __NCE_EDITOR__. Notes are seeded through window.__canvasStore; NoteShape
 * converts Markdown at display time when htmlContent is missing.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

test.describe.configure({ mode: 'serial' })

let page

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(300)
})

test.afterAll(async () => {
  await page.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

/** Create a card note with raw Markdown in `content` and no `htmlContent`. */
async function createRawNote(content) {
  const id = await page.evaluate((text) => {
    const store = window.__canvasStore()
    return store.addShape({
      type: 'note',
      x: 200,
      y: 160,
      w: 320,
      h: 240,
      props: { content: text, variant: 'card' },
    })
  }, content)
  expect(id, 'store returned a created note id').toBeTruthy()

  const body = page.locator(`.nce-shape[data-id="${id}"] .nce-note__body`)
  await expect(body).toHaveCount(1, { timeout: 5000 })

  return page.evaluate((shapeId) => {
    const el = document.querySelector(`.nce-shape[data-id="${shapeId}"] .nce-note__body`)
    const shape = window.__canvasStore().shapes[shapeId]
    return {
      id: shapeId,
      richHtml: el?.innerHTML ?? '',
      bodyText: el?.innerText ?? '',
      hasStoredHtmlContent: Boolean(shape?.props?.htmlContent),
    }
  }, id)
}

test('bold / italic / list Markdown renders as formatted HTML, not raw tokens', async () => {
  await resetCanvas()
  const { richHtml, bodyText } = await createRawNote(
    '**Role:** Designer and *storyteller*\n\n- Sketch ideas\n- Ship one page',
  )

  expect(richHtml).toContain('<strong>')
  expect(richHtml).toContain('<em>')
  expect(richHtml).toMatch(/<ul>\s*<li>/)

  // No raw Markdown leaks through to the reader.
  expect(bodyText).not.toContain('**')
  expect(bodyText).toContain('Role:')
  expect(bodyText).toContain('Sketch ideas')
})

test('escaped \\n sequences become real paragraph breaks (no literal backslash-n)', async () => {
  await resetCanvas()
  // Literal backslash + n, as models frequently emit.
  const { richHtml, bodyText } = await createRawNote('**Stage 1**\\n\\nFind your footing.')

  expect(richHtml).toContain('<strong>')
  expect(richHtml.match(/<p>/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  expect(richHtml).not.toContain('\\n')
  expect(bodyText).not.toContain('\\n')
})

test('note with raw Markdown content but no htmlContent still renders formatted (live daily path)', async () => {
  await resetCanvas()
  const { richHtml, bodyText, hasStoredHtmlContent } = await createRawNote(
    '## Weekend Plan\n\n**Goal:** ship one page\n\n- Sketch ideas\n- Build it',
  )

  // Precondition: this note really has no stored htmlContent — it mirrors the
  // daily-canvas bug where the creation-time converter never ran.
  expect(hasStoredHtmlContent, 'note intentionally created without htmlContent').toBe(false)

  // Render-time fallback converts the Markdown for display.
  expect(richHtml).toContain('<h2>')
  expect(richHtml).toContain('<strong>')
  expect(richHtml).toMatch(/<ul>\s*<li>/)

  // No raw Markdown leaks through to the reader.
  expect(bodyText).not.toContain('##')
  expect(bodyText).not.toContain('**')
  expect(bodyText).toContain('Weekend Plan')
  expect(bodyText).toContain('Sketch ideas')
})

test('plain-text note (no Markdown) stays plain — no spurious formatting', async () => {
  await resetCanvas()
  const { richHtml, bodyText } = await createRawNote('Just a quick reminder to call Sam')

  expect(richHtml).not.toContain('<h1>')
  expect(richHtml).not.toContain('<strong>')
  expect(richHtml).not.toContain('<ul>')
  expect(bodyText).toContain('Just a quick reminder to call Sam')
})
