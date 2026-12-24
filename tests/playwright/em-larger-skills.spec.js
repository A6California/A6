import { expect, test } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { normalizeStyleCard } from '../../server/agent-v2/style/styleCard.js'
import quietEditorial from '../../server/agent-v2/style/fixtures/quiet-editorial.json' with { type: 'json' }

/**
 * What A6 promises about Em's larger skills, in the browser (Linear A6-623).
 * Espen decided each answer on 25 Nov 2026:
 *
 * 1. A page that lands half drawn stays on the board, marked unfinished, and
 *    Em is told what is missing.
 * 2. A report that finishes while Em is laying out a page waits for her to
 *    finish, then lands.
 * 3. One undo takes back a whole composed page, or a whole placed report.
 * 5. A report never covers or moves work on the board, including work the
 *    person added after they asked for it.
 *
 * The job runner's side of these is in test/em-larger-skills.test.js. Pages
 * go through the same compile and batch path as Em's execute_canvas_program;
 * reports go through the real window delivery, with the job routes and the
 * event stream scripted in the page. No live model.
 *
 * `test.fail()` marks a promise the product does not keep yet; each names its
 * product gap in Linear. When the product is fixed the test goes red; then
 * remove the `test.fail()` line in the same PR.
 */

const BLOCKS = [
  { type: 'title', text: 'Study the Firing' },
  { type: 'lede', text: 'Every firing leaves clues.\nYou improve faster when you read the kiln.' },
  { type: 'list', label: 'How to use it', items: ['Log every firing.', 'Photograph the shelves.', 'Change one thing at a time.'] },
  { type: 'inline', label: 'Useful for', text: 'Glaze tests and new clay bodies.' },
]

const PERSON_NOTE = { id: 'person-note', type: 'note', x: -900, y: -600, w: 200, h: 200, props: { content: 'My own note', color: 'yellow', variant: 'sticky' } }

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function composeProgram(idPrefix) {
  const card = normalizeStyleCard(quietEditorial)
  const compiled = compileCanvasProgram({
    program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: card.id, origin: { x: 6000, y: 6000 }, format: 'postcard', idPrefix, pages: [{ blocks: BLOCKS }] }] },
    styleCards: { [card.id]: card },
  })
  expect(compiled.errors).toEqual([])
  return compiled
}

async function openBench(page) {
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  await page.evaluate((note) => window.__canvasStore().addShape(note), PERSON_NOTE)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes))).toEqual(['person-note'])
}

const shapeIds = (page) => page.evaluate(() => Object.keys(window.__canvasStore().shapes).sort())
const runBatch = (page, batch) => page.evaluate((b) => window.__executeEmAction('batch', { batch: b }), batch)

test.describe('gap 3: one undo for a whole piece of work', () => {
  test('one undo takes back a whole composed page and leaves the person\'s note', async ({ page }) => {
    await openBench(page)
    const compiled = composeProgram('undo-page')
    const result = await runBatch(page, { id: compiled.transactionId, transactionId: compiled.transactionId, goal: 'Compose a page', operations: compiled.operations })
    expect(result.errors || []).toEqual([])
    const created = await shapeIds(page)
    expect(created.length).toBeGreaterThan(3)

    await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+Z')
    await expect.poll(() => shapeIds(page)).toEqual(['person-note'])
  })
})

test.describe('gap 1: a page that lands half drawn', () => {
  test('the part that landed stays, and Em is told what is missing', async ({ page }) => {
    await openBench(page)
    const compiled = composeProgram('half-page')
    const operations = [...compiled.operations]
    // One step in the middle of the page cannot be drawn.
    operations.splice(Math.floor(operations.length / 2), 0, { id: 'broken-step', actionType: 'not-a-real-action', params: {} })
    const result = await runBatch(page, { id: compiled.transactionId, transactionId: compiled.transactionId, goal: 'Compose a page', operations })

    expect(result.success).toBe(false)
    expect(result.applied).toBe(compiled.operations.length)
    expect(result.operationResults.find((r) => r.id === 'broken-step')).toMatchObject({ success: false, error: expect.stringMatching(/not-a-real-action/) })
    // The drawn part is still on the board.
    await expect.poll(async () => (await shapeIds(page)).length).toBe(compiled.operations.length + 1)
  })

  test('the part that landed is marked unfinished on the board', async ({ page }) => {
    // Product gap: A6-644 (A6-623 gap 1, pages). Nothing on the board says the page is not finished.
    test.fail()
    await openBench(page)
    const compiled = composeProgram('half-page-mark')
    const operations = [...compiled.operations]
    operations.splice(Math.floor(operations.length / 2), 0, { id: 'broken-step', actionType: 'not-a-real-action', params: {} })
    await runBatch(page, { id: compiled.transactionId, transactionId: compiled.transactionId, goal: 'Compose a page', operations })

    const marked = await page.evaluate(() => Object.values(window.__canvasStore().shapes)
      .filter((shape) => shape.id !== 'person-note')
      .some((shape) => shape.meta?.a6Unfinished === true
        || /unfinished|not finished|incomplete/i.test(`${shape.props?.content || ''} ${shape.props?.text || ''} ${shape.props?.title || shape.props?.name || ''}`)))
    expect(marked).toBe(true)
  })
})

// ── Reports, through the real window delivery ───────────────────────────────

const JOB = 'mj_larger_skills'

function reportOp(docId, at) {
  return {
    opId: 'op-report',
    actionType: 'create',
    params: {
      type: 'document',
      config: {
        id: docId,
        ...at,
        w: 794,
        h: 1123,
        title: 'Solar Sails',
        content: '<h1>Solar Sails</h1><p>Light pressure is small but constant, so a sail keeps accelerating for months.</p>',
        background: '#FBF8F4',
        meta: { a6Kind: 'research-report', jobId: JOB },
      },
    },
  }
}

/** Script the runtime event stream, Em's turns and the job routes for one report on Home. */
async function scriptHome(page, op) {
  const state = { ready: false, placed: false, acks: [], jobFetches: 0 }
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const sources = []
    class FakeEventSource {
      constructor(url) { this.url = url; this.onmessage = null; sources.push(this) }
      close() { sources.splice(sources.indexOf(this), 1) }
    }
    window.EventSource = FakeEventSource
    window.__emitEmEvent = (event) => {
      for (const source of [...sources]) source.onmessage?.({ data: JSON.stringify(event) })
    }
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
  await page.route((url) => url.pathname === '/api/muse/jobs', (route) => {
    const surfaceId = new URL(route.request().url()).searchParams.get('surfaceId')
    if (surfaceId === 'home' && state.ready) state.jobFetches += 1
    return route.fulfill({
      json: {
        surfaceId,
        running: [],
        ready: surfaceId === 'home' && state.ready && !state.placed
          ? [{ jobId: JOB, surfaceId: 'home', title: 'Solar Sails', topic: 'solar sails', status: 'done', percent: 100, ops: [op] }]
          : [],
      },
    })
  })
  await page.route((url) => url.pathname === '/api/muse/jobs/ready', (route) => route.fulfill({ json: { boards: [], reminder: null } }))
  await page.route('**/api/muse/jobs/ack', async (route) => {
    state.acks.push(route.request().postDataJSON())
    state.placed = true
    await route.fulfill({ json: { ok: true, remaining: 0 } })
  })
  await page.route('**/api/muse/board-mark', (route) => route.fulfill({ json: { ok: true } }))

  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-input')).toBeEnabled()
  return state
}

const reportReady = async (page, state) => {
  state.ready = true
  await page.evaluate((e) => window.__emitEmEvent(e), { type: 'job_ready', jobId: JOB, surfaceId: 'home', title: 'Solar Sails', topic: 'solar sails', boardTitle: 'Home', href: '/home', status: 'done', percent: 100 })
}

/** The test vault outlives a run: take this test's shapes off Home again. */
async function tidyHome(page, ids) {
  await page.evaluate((list) => {
    const store = window.__canvasStore?.()
    if (!store) return
    for (const id of list) if (store.shapes[id]) store.deleteShapes?.([id])
  }, ids).catch(() => {})
}

test.describe('reports placed on the board', () => {
  test('gap 3: one undo takes back a placed report and leaves the person\'s note', async ({ page }) => {
    const docId = `report-undo-${Date.now()}`
    const noteId = `note-undo-${Date.now()}`
    const state = await scriptHome(page, reportOp(docId, { x: 4000, y: 4000 }))
    await page.evaluate((note) => window.__canvasStore().addShape(note), { ...PERSON_NOTE, id: noteId })
    await reportReady(page, state)
    await expect.poll(() => state.acks.length).toBe(1)
    await expect.poll(() => page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), docId)).toBe(true)

    await page.locator('.nce-root').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+Z')
    await expect.poll(() => page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), docId)).toBe(false)
    expect(await page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), noteId)).toBe(true)
    await tidyHome(page, [docId, noteId])
  })

  test('gap 2: a report that finishes while Em is working waits for her turn to end, then lands', async ({ page }) => {
    const docId = `report-wait-${Date.now()}`
    const state = await scriptHome(page, reportOp(docId, { x: 4000, y: 5400 }))

    // Em is in the middle of a turn (laying out a page).
    await page.getByTestId('em-input').fill('Lay out a page about the kiln')
    await page.getByTestId('em-input').press('Enter')
    await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
    await page.evaluate(() => window.__emTurns[0].push({ type: 'content', content: 'Laying out the page now.' }))
    await expect(page.getByTestId('em-message-assistant').last()).toContainText('Laying out the page now.')

    // The report finishes and the window has looked at it: it waits.
    await reportReady(page, state)
    await expect.poll(() => state.jobFetches).toBeGreaterThan(0)
    expect(state.acks).toEqual([])
    expect(await page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), docId)).toBe(false)

    // Em's turn ends: now the report lands.
    await page.evaluate(() => window.__emTurns[0].end())
    await expect.poll(() => state.acks.length).toBe(1)
    await expect.poll(() => page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), docId)).toBe(true)
    await tidyHome(page, [docId])
  })

  test('gap 5: a report does not cover a note the person added after asking for it', async ({ page }) => {
    const docId = `report-late-${Date.now()}`
    const noteId = `note-late-${Date.now()}`
    const spot = { x: 4000, y: 7000 }
    const state = await scriptHome(page, reportOp(docId, spot))
    // After asking, the person puts a note right where the report was going to go.
    const note = { ...PERSON_NOTE, id: noteId, x: spot.x + 200, y: spot.y + 200 }
    await page.evaluate((n) => window.__canvasStore().addShape(n), note)
    await reportReady(page, state)
    await expect.poll(() => state.acks.length).toBe(1)

    const [report, after] = await page.evaluate(([d, n]) => {
      const shapes = window.__canvasStore().shapes
      return [shapes[d], shapes[n]]
    }, [docId, noteId])
    await tidyHome(page, [docId, noteId])
    // The note did not move...
    expect({ x: after.x, y: after.y }).toEqual({ x: note.x, y: note.y })
    // ...and the report is not on top of it.
    expect(overlaps(report, after)).toBe(false)
  })
})
