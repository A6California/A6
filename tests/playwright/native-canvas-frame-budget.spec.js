/**
 * Native Canvas — frame budget on complex boards.
 *
 * Guards against frame cost that grows with the number of shapes that did not
 * change: every mounted shape re-rendering on a pan or drag step, or a mind
 * node walking the whole board on every store update.
 *
 * What it measures: JavaScript time per pan, drag and pointer-move step, on a
 * small board and on a large one. The difference between the two, per extra
 * shape, is what an idle shape costs. A healthy engine pays almost nothing for
 * a shape that did not change.
 *
 * Why a share and not a millisecond ceiling: absolute times move with the
 * machine and the build. So the same run also measures what it costs to
 * genuinely redraw a note (move every note one pixel), and the gate is the idle
 * cost as a share of that. Both numbers come from the same machine in the same
 * minute, so machine speed cancels out.
 *
 * Note boards are measured zoomed to fit, so every note is mounted. Zoomed in,
 * off-screen shapes are culled and the cost is flat by construction; the
 * regressions this catches only show once many shapes are on screen.
 */
import { expect, test } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

const SMALL_BOARD = 200
const LARGE_BOARD = 2000
const STEPS = 60
/** Each cost is the median of this many runs, to shrug off a noisy runner. */
const TRIALS = 3

/**
 * What one idle shape may cost per step, as a share of redrawing a note.
 *
 * Measured on this spec when it was added (Vite dev build, headless Chromium):
 *
 *                              healthy    before the fix
 *   pan, notes                    7%          79%
 *   drag, notes                  12%          79%
 *   pan, mind-map board           0%         197%
 *   pointer move, mind-map        0%          23%
 *
 * The budgets sit between the two columns with room on both sides. If a real
 * change needs more, raise the budget in the same PR and say why — do not skip
 * the test.
 */
const BUDGET = {
  panShare: 0.3,
  dragShare: 0.3,
  mindMapShare: 0.1,
  editShare: 0.3,
  /** Healthy 16-20% after #941; 30-32% before it. */
  placeShare: 0.25,
}

/** [mind nodes, plain notes] — about 160 and 1,800 shapes. */
const SMALL_MIND_BOARD = [60, 100]
const LARGE_MIND_BOARD = [316, 1500]
/** Fewer steps: a broken build takes hundreds of ms per step on this board. */
const MIND_STEPS = 20

let page
let cdp

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function' && typeof window.__resetCanvas === 'function')
})

test.afterAll(async () => {
  await page?.close()
})

/** Total JavaScript time the page has spent so far, in milliseconds. */
async function scriptMs() {
  const { metrics } = await cdp.send('Performance.getMetrics')
  return metrics.find(m => m.name === 'ScriptDuration').value * 1000
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function medianOf(measure, ...args) {
  const runs = []
  for (let i = 0; i < TRIALS; i++) runs.push(await measure(...args))
  return median(runs)
}

/** Wait until the page has painted what the store now holds, and fonts are in. */
async function settle(mounted) {
  await expect.poll(
    () => page.evaluate(() => document.querySelectorAll('.nce-shape').length),
    { timeout: 60_000 },
  ).toBe(mounted)
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

/** A grid of notes, then zoom to fit so every one of them is on screen. */
async function seedNotes(count) {
  await page.evaluate((n) => {
    window.__resetCanvas()
    const store = window.__canvasStore()
    const colors = ['yellow', 'blue', 'orange', 'green']
    for (let i = 0; i < n; i++) {
      store.addShape({
        id: `budget-note-${i}`,
        type: 'note',
        x: 40 + (i % 40) * 240,
        y: 40 + Math.floor(i / 40) * 200,
        w: 200,
        h: 160,
        props: { content: `Note ${i}\nsome words here`, color: colors[i % 4] },
      })
    }
    store.setCurrentTool('select')
    store.clearSelection()
    store.zoomToFit(window.innerWidth, window.innerHeight)
  }, count)
  await settle(count)
}

/** A mind map filling the screen, beside a field of notes that are off screen. */
async function seedMindMapBoard([mind, notes]) {
  await page.evaluate(({ m, n }) => {
    window.__resetCanvas()
    const store = window.__canvasStore()
    for (let i = 0; i < m; i++) {
      store.addShape({
        id: `budget-mind-${i}`,
        type: 'mindnode',
        x: 40 + (i % 6) * 230,
        y: 40 + Math.floor(i / 6) * 76,
        w: 180,
        h: 44,
        props: { content: `Node ${i}` },
        meta: {
          mindmap: {
            mapId: 'budget-map',
            parentId: i === 0 ? null : `budget-mind-${Math.floor((i - 1) / 6)}`,
            order: i * 1000,
            author: 'human',
          },
        },
      })
    }
    for (let i = 0; i < n; i++) {
      store.addShape({
        id: `budget-note-${i}`,
        type: 'note',
        x: 4000 + (i % 40) * 240,
        y: 40 + Math.floor(i / 40) * 200,
        w: 200,
        h: 160,
        props: { content: `Note ${i}`, color: 'yellow' },
      })
    }
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.clearSelection()
  }, { m: mind, n: notes })
  // Culling decides how many mount; wait for that number to stop changing.
  let last = -1
  await expect.poll(async () => {
    const now = await page.evaluate(() => document.querySelectorAll('.nce-shape').length)
    const steady = now > 0 && now === last
    last = now
    return steady
  }, { timeout: 60_000 }).toBe(true)
  await settle(last)
  return page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)
}

/** Script ms per pan step: one camera change per animation frame. */
async function measurePan(steps = STEPS) {
  const before = await scriptMs()
  await page.evaluate((n) => new Promise((resolve) => {
    const store = window.__canvasStore()
    let i = 0
    function tick() {
      if (i++ >= n) return resolve()
      store.panCamera(i % 2 ? -3 : 3, 0)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), steps)
  return ((await scriptMs()) - before) / steps
}

/** Script ms per plain pointer move over the canvas, no button held. */
async function measurePointerMove(steps = STEPS) {
  await page.mouse.move(600, 400)
  const before = await scriptMs()
  for (let i = 0; i < steps; i++) {
    await page.mouse.move(600 + (i % 20) * 9, 400 + (i % 10) * 7)
  }
  return ((await scriptMs()) - before) / steps
}

/** Centre of a shape on screen, from the store. */
const shapeCentre = (id) => page.evaluate((shapeId) => {
  const { shapes, camera } = window.__canvasStore()
  const rect = document.querySelector('.nce-root').getBoundingClientRect()
  const s = shapes[shapeId]
  return {
    x: rect.left + (s.x + s.w / 2 + camera.x) * camera.z,
    y: rect.top + (s.y + s.h / 2 + camera.y) * camera.z,
  }
}, id)

const shapePosition = (id) => page.evaluate((shapeId) => {
  const s = window.__canvasStore().shapes[shapeId]
  return { x: s.x, y: s.y }
}, id)

/** Script ms per drag step: a real mouse drag of one note. */
async function measureDrag() {
  const id = 'budget-note-41'
  const start = await shapePosition(id)
  const at = await shapeCentre(id)

  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 8, at.y + 8)
  const before = await scriptMs()
  for (let i = 0; i < STEPS; i++) {
    await page.mouse.move(at.x + 8 + (i % 20) * 3, at.y + 8 + (i % 10) * 3)
  }
  const cost = ((await scriptMs()) - before) / STEPS
  await page.mouse.up()

  const end = await shapePosition(id)
  expect(end.x, 'the drag must actually move the note, or the measurement means nothing').not.toBe(start.x)

  // Put it back and drop the selection so every trial starts the same.
  await page.evaluate(({ shapeId, pos }) => {
    const store = window.__canvasStore()
    store.updateShape(shapeId, pos)
    store.clearSelection()
  }, { shapeId: id, pos: start })
  await expect.poll(() => shapePosition(id)).toEqual(start)
  return cost
}

/**
 * Reference cost: script microseconds to genuinely redraw one note. Moves every
 * note one pixel per animation frame, which every note must re-render for.
 */
async function measureRedrawMicrosPerNote() {
  const REDRAW_STEPS = 8
  const before = await scriptMs()
  const count = await page.evaluate((steps) => new Promise((resolve) => {
    const ids = Object.keys(window.__canvasStore().shapes)
    let i = 0
    function tick() {
      if (i++ >= steps) return resolve(ids.length)
      const store = window.__canvasStore()
      const dx = i % 2 ? 1 : -1
      store.updateShapes(ids.map(id => ({ id, x: store.shapes[id].x + dx })))
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), REDRAW_STEPS)
  return (((await scriptMs()) - before) / REDRAW_STEPS / count) * 1000
}

// ── Behaviour the savings must not cost ─────────────────────────────────────
// Idle shapes no longer listen to the camera, the selection count or the drag
// flag. These prove the one shape that needs them still gets them.

const TOOLBAR = '[data-testid="nce-writing-toolbar"]'

const TOOLBAR_SHAPES = [
  { type: 'note', props: { content: 'Budget note', color: 'yellow' } },
  { type: 'text', props: { content: 'Budget text', fontSize: 22, color: 'rgba(0,0,0,0.85)' } },
  { type: 'primitive', props: { geo: 'rectangle', fill: '#7BB3D6', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5, borderRadius: 0 } },
]

/** Two shapes of one type, mid-viewport so the bar is never edge-clamped. */
async function seedPair(type, props) {
  await page.evaluate(({ shapeType, shapeProps }) => {
    window.__resetCanvas()
    const store = window.__canvasStore()
    store.addShape({ id: 'budget-a', type: shapeType, x: 340, y: 320, w: 200, h: 160, props: shapeProps })
    store.addShape({ id: 'budget-b', type: shapeType, x: 700, y: 320, w: 200, h: 160, props: shapeProps })
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.clearSelection()
  }, { shapeType: type, shapeProps: props })
  await settle(2)
}

const select = (ids) => page.evaluate((list) => window.__canvasStore().setSelection(list), ids)
const toolbarBox = async () => {
  await expect(page.locator(TOOLBAR)).toHaveCount(1)
  return page.locator(TOOLBAR).boundingBox()
}
const toolbarLeft = async () => (await toolbarBox()).x

for (const { type, props } of TOOLBAR_SHAPES) {
  test(`${type}: the format bar follows its shape on pan and on a change of selection`, async () => {
    await seedPair(type, props)

    await select(['budget-a'])
    const atRest = await toolbarBox()

    await page.evaluate(() => window.__canvasStore().panCamera(120, 80))
    await expect.poll(toolbarLeft, { message: 'bar follows the shape sideways' }).toBeCloseTo(atRest.x + 120, 0)
    const afterPan = await toolbarBox()
    expect(afterPan.y - atRest.y, 'bar follows the shape vertically').toBeCloseTo(80, 0)

    await select(['budget-b'])
    await expect.poll(toolbarLeft, { message: 'bar jumps to the newly selected shape' }).toBeCloseTo(afterPan.x + 360, 0)

    await select(['budget-a', 'budget-b'])
    await expect(page.locator(TOOLBAR), 'no floating bar for a multi-selection').toHaveCount(0)
  })
}

test('the format bar hides while its note is dragged and returns after', async () => {
  await seedPair('note', TOOLBAR_SHAPES[0].props)
  const start = await shapeCentre('budget-a')

  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 10, start.y + 10)
  await page.mouse.move(start.x + 60, start.y + 40)
  await expect(page.locator(TOOLBAR), 'hidden mid-drag').toHaveCount(0)
  await page.mouse.up()

  const bar = await toolbarBox()
  const end = await shapeCentre('budget-a')
  expect(end.x - start.x, 'the note moved').toBeCloseTo(60, 0)
  expect(bar.x + bar.width / 2, 'bar is centred on the note where it was dropped').toBeCloseTo(end.x, 0)
})

test('the hover ring follows the pointer from shape to shape', async () => {
  await seedPair('note', TOOLBAR_SHAPES[0].props)
  const a = await shapeCentre('budget-a')
  const b = await shapeCentre('budget-b')
  const hovered = () => page.evaluate(() =>
    [...document.querySelectorAll('.nce-shape--hovered')].map(el => el.dataset.id))

  await page.mouse.move(a.x, a.y)
  await expect.poll(hovered).toEqual(['budget-a'])
  await page.mouse.move(b.x, b.y)
  await expect.poll(hovered).toEqual(['budget-b'])
  await page.mouse.move(b.x + 300, b.y + 300)
  await expect.poll(hovered).toEqual([])
})

// ── The budget ──────────────────────────────────────────────────────────────

const costs = { small: null, large: null, redrawMicrosPerNote: null, mindSmall: null, mindLarge: null }
const measured = () => costs.small && costs.large && costs.redrawMicrosPerNote > 0
const mindMeasured = () => measured() && costs.mindSmall && costs.mindLarge
/** Idle cost per extra note, as a share of a redraw. Never below zero. */
const noteShare = (kind) => {
  const micros = Math.max(0, ((costs.large[kind] - costs.small[kind]) * 1000) / (LARGE_BOARD - SMALL_BOARD))
  return micros / costs.redrawMicrosPerNote
}
/** Idle cost per extra shape on the mind-map boards, as a share of a redraw. */
const mindShare = (kind) => {
  const extraShapes = costs.mindLarge.shapes - costs.mindSmall.shapes
  const micros = Math.max(0, ((costs.mindLarge[kind] - costs.mindSmall[kind]) * 1000) / extraShapes)
  return micros / costs.redrawMicrosPerNote
}
const fmt = (n) => n.toFixed(1)
const pct = (share) => `${Math.round(share * 100)}%`

test('measure a small board and a large board', async () => {
  test.setTimeout(300_000)

  const measureBoard = async (count) => {
    await seedNotes(count)
    await measurePan(10) // warm-up, discarded
    return { pan: await medianOf(measurePan), drag: await medianOf(measureDrag) }
  }
  costs.small = await measureBoard(SMALL_BOARD)
  costs.large = await measureBoard(LARGE_BOARD)
  // Last: it moves every note, so it must not disturb the pan and drag runs.
  costs.redrawMicrosPerNote = await medianOf(measureRedrawMicrosPerNote)

  const report = [
    `frame budget (script ms per step, median of ${TRIALS}, every note on screen):`,
    `  ${SMALL_BOARD} notes   pan ${fmt(costs.small.pan)}   drag ${fmt(costs.small.drag)}`,
    `  ${LARGE_BOARD} notes  pan ${fmt(costs.large.pan)}   drag ${fmt(costs.large.drag)}`,
    `  redrawing one note costs ${fmt(costs.redrawMicrosPerNote)} µs`,
    `  an idle note costs: pan ${pct(noteShare('pan'))} of a redraw (budget ${pct(BUDGET.panShare)}),`
      + ` drag ${pct(noteShare('drag'))} of a redraw (budget ${pct(BUDGET.dragShare)})`,
  ].join('\n')
  console.log(report)
  test.info().annotations.push({ type: 'frame-budget', description: report })
})

for (const [kind, label, budget] of [['pan', 'a pan step', 'panShare'], ['drag', 'a drag step', 'dragShare']]) {
  test(`${label} does not pay for notes that did not change`, async () => {
    test.skip(!measured(), 'measurement did not run')
    const share = noteShare(kind)
    expect(
      share,
      `On ${label}, each idle note costs ${pct(share)} of a full redraw of that note `
        + `(budget ${pct(BUDGET[budget])}). Something re-renders every mounted shape when only the camera `
        + 'or one note moved. Look for a shape component reading `s.camera` from the store, or a '
        + 'prop on ShapeWrapper that changes identity on each render.',
    ).toBeLessThan(BUDGET[budget])
  })
}

test('measure a small and a large mind-map board', async () => {
  test.skip(!measured(), 'note-board measurement did not run')
  test.setTimeout(300_000)

  const measureBoard = async (board) => {
    const shapes = await seedMindMapBoard(board)
    await measurePan(5) // warm-up, discarded
    return {
      shapes,
      pan: await medianOf(measurePan, MIND_STEPS),
      move: await medianOf(measurePointerMove, MIND_STEPS),
    }
  }
  costs.mindSmall = await measureBoard(SMALL_MIND_BOARD)
  costs.mindLarge = await measureBoard(LARGE_MIND_BOARD)

  const report = [
    `frame budget, mind-map boards (script ms per step, median of ${TRIALS}):`,
    `  ${costs.mindSmall.shapes} shapes   pan ${fmt(costs.mindSmall.pan)}   pointer move ${fmt(costs.mindSmall.move)}`,
    `  ${costs.mindLarge.shapes} shapes  pan ${fmt(costs.mindLarge.pan)}   pointer move ${fmt(costs.mindLarge.move)}`,
    `  an idle shape costs: pan ${pct(mindShare('pan'))} of a redraw, pointer move ${pct(mindShare('move'))} of a redraw`
      + ` (budget ${pct(BUDGET.mindMapShare)})`,
  ].join('\n')
  console.log(report)
  test.info().annotations.push({ type: 'frame-budget', description: report })

  await page.evaluate(() => window.__resetCanvas())
})

for (const [kind, label] of [['pan', 'a pan step'], ['move', 'a pointer move']]) {
  test(`a large mind map does not make ${label} pay for the whole board`, async () => {
    test.skip(!mindMeasured(), 'measurement did not run')
    const share = mindShare(kind)
    expect(
      share,
      `With a large mind map on the board, on ${label} each idle shape costs ${pct(share)} of a `
        + `full redraw (budget ${pct(BUDGET.mindMapShare)}). Something walks the whole board once `
        + 'per mind node. Look for a store selector in MindNodeShape, or a per-edge lookup in '
        + 'mindEdgeGeometry, that calls a whole-board helper such as childrenOf or getDirection.',
    ).toBeLessThan(BUDGET.mindMapShare)
  })
}

// ── Editing and placing on a dense board ────────────────────────────────────
// Pan and drag are not the only steps a person takes on a big board: they type
// into a note and put new notes down. Both are gated like pan and drag: what
// each idle note adds, as a share of redrawing a note, measured in the same run.
//
// Placing was measured, not gated, when this was added (25 Dec 2026): each
// idle note then added about 32% of a redraw. #941 (A6-613) brought it to
// 16-20%, so it is gated now, at 25%: between the two, so the old code fails.

const EDIT_KEYS = 40
const PLACE_STEPS = 20
const EDIT_ID = 'budget-note-41'
const editCosts = { small: null, large: null }

/** Script ms per key typed into one note that is being edited. */
async function measureTyping() {
  await page.evaluate((id) => {
    const store = window.__canvasStore()
    store.updateShape(id, { props: { ...store.shapes[id].props, content: 'Note' } })
    store.setSelection([id])
    store.setEditingId(id)
  }, EDIT_ID)
  const editor = page.locator(`.nce-shape[data-id="${EDIT_ID}"] [contenteditable="true"]`).first()
  await expect(editor, 'the note opens for typing').toBeVisible()
  await editor.focus()
  await page.keyboard.press('End')
  const before = await scriptMs()
  for (let i = 0; i < EDIT_KEYS; i++) await page.keyboard.type(i % 8 === 7 ? ' ' : 'w')
  const cost = ((await scriptMs()) - before) / EDIT_KEYS
  await expect.poll(
    () => page.evaluate((id) => window.__canvasStore().shapes[id].props.content.length, EDIT_ID),
    { message: 'the typing must reach the note, or the measurement means nothing' },
  ).toBeGreaterThan(EDIT_KEYS)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.clearSelection()
  })
  return cost
}

/** Script ms per new note put down with the note tool. */
async function measurePlacing() {
  const at = await shapeCentre('budget-note-0')
  const ids = await page.evaluate(() => Object.keys(window.__canvasStore().shapes))
  const before = await scriptMs()
  for (let i = 0; i < PLACE_STEPS; i++) {
    await page.evaluate(() => window.__canvasStore().setCurrentTool('note'))
    await page.mouse.click(at.x + (i % 5) * 6, at.y + Math.floor(i / 5) * 6)
    await page.keyboard.press('Escape')
  }
  const cost = ((await scriptMs()) - before) / PLACE_STEPS
  const added = await page.evaluate((known) => {
    const set = new Set(known)
    return Object.keys(window.__canvasStore().shapes).filter(id => !set.has(id))
  }, ids)
  expect(added.length, 'every click must put a note down, or the measurement means nothing').toBe(PLACE_STEPS)
  await page.evaluate((list) => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.deleteShapes(list)
    store.setCurrentTool('select')
    store.clearSelection()
  }, added)
  await settle(ids.length)
  return cost
}

const editShare = (kind) => {
  const micros = Math.max(0, ((editCosts.large[kind] - editCosts.small[kind]) * 1000) / (LARGE_BOARD - SMALL_BOARD))
  return micros / costs.redrawMicrosPerNote
}

test('measure typing and placing on a small and a large board', async () => {
  test.skip(!measured(), 'note-board measurement did not run')
  test.setTimeout(300_000)
  const measureBoard = async (count) => {
    await seedNotes(count)
    await measureTyping() // warm-up, discarded
    return { type: await medianOf(measureTyping), place: await medianOf(measurePlacing) }
  }
  editCosts.small = await measureBoard(SMALL_BOARD)
  editCosts.large = await measureBoard(LARGE_BOARD)
  const report = [
    `edit budget (script ms per step, median of ${TRIALS}, every note on screen):`,
    `  ${SMALL_BOARD} notes   type ${fmt(editCosts.small.type)}   place ${fmt(editCosts.small.place)}`,
    `  ${LARGE_BOARD} notes  type ${fmt(editCosts.large.type)}   place ${fmt(editCosts.large.place)}`,
    `  an idle note costs: typing ${pct(editShare('type'))} of a redraw, typing budget ${pct(BUDGET.editShare)}, placing ${pct(editShare('place'))} (budget ${pct(BUDGET.placeShare)})`,
  ].join('\n')
  console.log(report)
  test.info().annotations.push({ type: 'frame-budget', description: report })
})

test('a key typed into a note does not pay for notes that did not change', async () => {
  test.skip(!editCosts.small || !editCosts.large, 'edit measurement did not run')
  const share = editShare('type')
  expect(
    share,
    `For each key typed into a note, each idle note costs ${pct(share)} of a full redraw of that note `
      + `(budget ${pct(BUDGET.editShare)}). Something re-renders the whole board while one note is edited: `
      + 'look for a shape component reading the editing id or the edited text from the store.',
  ).toBeLessThan(BUDGET.editShare)
})

test('putting a new note down does not pay for notes that did not change', async () => {
  test.skip(!editCosts.small || !editCosts.large, 'edit measurement did not run')
  const share = editShare('place')
  expect(
    share,
    `For each note put down, each idle note costs ${pct(share)} of a full redraw of that note `
      + `(budget ${pct(BUDGET.placeShare)}). Something re-renders or walks the whole board when a shape is `
      + 'added: look for a selector over every shape in ShapeLayer, or a placement search that is not bounded.',
  ).toBeLessThan(BUDGET.placeShare)
})
