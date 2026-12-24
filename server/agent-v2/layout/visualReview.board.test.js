import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBoardHarness, settleLayouts } from '../../../test/contract/boardHarness.js'
import { T10_SCREENS_FINAL } from '../../../src/runtime/contract/oracles/t10.js'
import { executeEmCanvasAction } from '../../../src/services/museCanvasActionExecutor.js'
import { verifyLayoutArtifactIntegrity } from '../../../src/canvas-engine/core/boardLayoutCheck.js'
import { useCanvasStore } from '../../../src/canvas-engine/core/store.js'
import { layoutGeometryFacts, reconcileReviewWithGeometry } from './visualReview.js'
import { resolveArrowEndpoints } from '../../../src/canvas-engine/utils/connectorGeometry.js'

describe('missing-connector findings are overruled only when the board settles them (A6-589)', () => {
  const vague = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'An arrow between the screens is missing.' }] }
  const facts = (bound) => ({ connectors: [{ id: 'x', from: 'a', to: 'b', bound: true, ends: ['log in', 'reset'] }, { id: 'y', from: 'b', to: 'c', bound, ends: ['reset', 'done'] }], multiples: [] })
  it('overrules a vague finding when every connector the build drew is bound', () => {
    const r = reconcileReviewWithGeometry(vague, facts(true), { expectedConnectorIds: ['x', 'y'] })
    expect(r.findings).toHaveLength(0)
    expect(r.overruled).toHaveLength(1)
  })
  it('keeps it when one expected connector is not bound, even though another is', () => {
    const r = reconcileReviewWithGeometry(vague, facts(false), { expectedConnectorIds: ['x', 'y'] })
    expect(r.findings).toHaveLength(1)
  })
  it('overrules the run 8 wording about the picture when every expected arrow is bound (A6-593)', () => {
    const note = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The connector arrow mentioned in the brief and measured by A6 is not visible in the rendered image.' }] }
    expect(reconcileReviewWithGeometry(note, facts(true), { expectedConnectorIds: ['x', 'y'] }).findings).toHaveLength(0)
    expect(reconcileReviewWithGeometry(note, facts(false), { expectedConnectorIds: ['x', 'y'] }).findings).toHaveLength(1)
  })
  it('overrules the run 9 wording ("fails to display the requested connector arrow") when every link is bound', () => {
    const note = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The layout fails to display the requested connector arrow.' }] }
    expect(reconcileReviewWithGeometry(note, facts(true), { expectedConnectorIds: ['x', 'y'] }).findings).toHaveLength(0)
    expect(reconcileReviewWithGeometry(note, facts(false), { expectedConnectorIds: ['x', 'y'] }).findings).toHaveLength(1)
  })
  it('keeps a finding about a different arrow even when every arrow the build drew is bound', () => {
    const help = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The arrow to the Help screen is missing.' }] }
    const r = reconcileReviewWithGeometry(help, facts(true), { expectedConnectorIds: ['x', 'y'] })
    expect(r.findings).toHaveLength(1)
  })
  it('matches end names as whole words, so "log" is not found inside "catalog"', () => {
    const f = { connectors: [{ id: 'x', from: 'a', to: 'b', bound: true, ends: ['log in', 'pay'] }], multiples: [] }
    const note = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The catalog payment arrow is missing.' }] }
    expect(reconcileReviewWithGeometry(note, f).findings).toHaveLength(1)
    const named = { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The arrow from Log in to Pay is missing.' }] }
    expect(reconcileReviewWithGeometry(named, f).findings).toHaveLength(0)
  })
  it('keeps a vague finding with no expectations to check against', () => {
    const r = reconcileReviewWithGeometry(vague, facts(true))
    expect(r.findings).toHaveLength(1)
  })
})

// A6-589, benchmark run 7: the visual review called things wrong that the
// board had right. Each case builds the board the way the benchmark did and
// reproduces the false negative.

// The PNG export needs a browser. Here it hands back the ids it was asked to
// draw, so a reviewer can only see what the capture really holds.
vi.mock('../../../src/canvas-engine/export/pngExporter.js', () => ({
  captureShapesAsPngDataUrl: async ids => ({
    dataUrl: `data:image/png;base64,${Buffer.from(JSON.stringify(ids)).toString('base64')}`,
    width: 800,
    height: 600,
    scale: 1,
    source: 'test',
  }),
}))

const drawnIds = dataUrl => JSON.parse(Buffer.from(dataUrl.split(',')[1], 'base64').toString())

/** The visual review of one page on the harness board: the window's capture, the measured board, then the reviewer's findings checked against it. */
async function reviewFrame(h, frameId, reviewer) {
  const capture = await executeEmCanvasAction(h.editor, 'capture_shapes_as_png', { shapeIds: [frameId], settle: true })
  const geometry = layoutGeometryFacts(h.shapes(), [frameId])
  const review = reconcileReviewWithGeometry(await reviewer({ dataUrl: capture.dataUrl, context: { frameId, geometry } }), geometry)
  return { layoutVisualReview: review }
}

const rootOf = (h, made) => made.result?.names && Object.values(h.shapes()).find(s => s.type === 'frame' && !s.parentId && s.meta?.recipe)?.id

describe('visual review false negatives (A6-589)', () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())
  beforeEach(() => useCanvasStore.getState().reset())

  async function screensWithLink() {
    const h = createBoardHarness()
    h.reset()
    const made = await h.call('execute_canvas_program', {
      goal: 'Phone login wireframe',
      mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'screens', inputs: T10_SCREENS_FINAL }] },
    })
    expect(made.result.error).toBeUndefined()
    const root = rootOf(h, made)
    const arrow = Object.values(h.shapes()).find(s => s.type === 'arrow')
    expect(root).toBeTruthy()
    expect(arrow?.props.startBinding?.shapeId && arrow?.props.endBinding?.shapeId).toBeTruthy()
    return { h, root, arrow }
  }

  it('(a) the capture of a screens page holds its `to` arrow, so the review does not call it missing', async () => {
    const { h, root, arrow } = await screensWithLink()
    const capture = await executeEmCanvasAction(h.editor, 'capture_shapes_as_png', { shapeIds: [root] })
    expect(capture.shapeIds).toContain(arrow.id)

    // A faithful reviewer: it reports the link missing only when the picture lacks it.
    const reviewer = vi.fn(async ({ dataUrl }) => {
      const seen = drawnIds(dataUrl).some(id => h.shapes()[id]?.type === 'arrow')
      return seen
        ? { ok: true, findings: [] }
        : { ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'The arrow from "Forgot password?" to the reset screen is missing.', recommendation: 'Add it.' }] }
    })
    const out = await reviewFrame(h, root, reviewer)
    expect(out.layoutVisualReview.ok).toBe(true)
    expect(out.layoutVisualReview.findings).toEqual([])
    // The reviewer is told what A6 measured, too.
    const context = reviewer.mock.calls[0][0].context
    expect(context.geometry.connectors).toEqual([expect.objectContaining({ id: arrow.id, bound: true })])
  })

  it('(a) a vision model that still calls a drawn, bound arrow missing is overruled by the board', async () => {
    const { h, root } = await screensWithLink()
    const reviewer = async () => ({ ok: false, findings: [{ severity: 'error', area: 'flow', issue: 'No arrow connects the link to the Reset password screen.', recommendation: 'Draw it.' }] })
    const out = await reviewFrame(h, root, reviewer)
    expect(out.layoutVisualReview.ok).toBe(true)
    expect(out.layoutVisualReview.overruled).toEqual([expect.objectContaining({ by: expect.stringMatching(/bound at both ends/) })])
  })

  it('the link arrow runs straight from the link to the next screen, at the link\'s height (A6-593)', async () => {
    const { h, arrow } = await screensWithLink()
    settleLayouts()
    const board = h.shapes()
    const link = board[arrow.props.startBinding.shapeId]
    const screen = board[arrow.props.endBinding.shapeId]
    const { start, end } = resolveArrowEndpoints(board[arrow.id], board)
    // Leaves the link's side, lands on the screen's facing edge, level with the link.
    expect(start.x).toBeGreaterThanOrEqual(link.x + link.w - 1)
    expect(end.x).toBeLessThanOrEqual(screen.x + 1)
    expect(Math.abs(end.y - start.y)).toBeLessThan(1)
    expect(Math.abs(start.y - (link.y + link.h / 2))).toBeLessThan(2)
  })

  it('(c) layout integrity does not call an arrow between screens an orphan', async () => {
    const { h, arrow } = await screensWithLink()
    const integrity = verifyLayoutArtifactIntegrity({ shapes: Object.values(h.shapes()) })
    expect(integrity.findings.filter(f => f.shapeId === arrow.id)).toEqual([])
    expect(integrity.findings.filter(f => f.type === 'orphaned-layout-child')).toEqual([])
    // It is broken only when what it is bound to is gone.
    const shapes = Object.values(h.shapes()).filter(s => s.id !== arrow.props.endBinding.shapeId)
    const broken = verifyLayoutArtifactIntegrity({ shapes })
    expect(broken.findings).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'dangling-layout-connector', shapeId: arrow.id })]))
  })

  // A journey map as T11/T12 built it: one set of stages, each with labelled rows of uneven length.
  const stage = (name, doing, feeling) => ({ type: 'stack', gap: 's', padding: 'm', fill: 'surface', children: [
    { type: 'text', role: 'heading', text: name },
    { type: 'stack', gap: 'xs', children: [{ type: 'text', role: 'label', text: 'Doing' }, { type: 'text', role: 'body', text: doing }] },
    { type: 'stack', gap: 'xs', children: [{ type: 'text', role: 'label', text: 'Feeling' }, { type: 'text', role: 'body', text: feeling }] },
  ] })
  const journey = { type: 'stack', gap: 'l', children: [
    { type: 'text', role: 'title', text: 'Checkout journey' },
    { type: 'multiples', columns: 3, gap: 'm', children: [
      stage('Browse', 'Scrolls the catalogue', 'Curious'),
      stage('Basket', 'Adds two items, removes one, then reads the delivery terms twice before going on', 'Unsure about the delivery cost'),
      stage('Pay', 'Enters card', 'Relieved'),
    ] },
  ] }
  const misaligned = { ok: false, findings: [{ severity: 'warning', area: 'stage cards', issue: 'Row labels ("Doing", "Feeling") are misaligned across the stage cards.', recommendation: 'Align the rows.' }] }

  async function journeyBoard() {
    const h = createBoardHarness()
    h.reset()
    const made = await h.call('execute_canvas_program', {
      goal: 'Journey map', mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeLayout', format: 'board', width: 1200, layout: journey }] },
    })
    expect(made.result.error).toBeUndefined()
    settleLayouts()
    const root = Object.values(h.shapes()).find(s => s.type === 'frame' && !s.parentId).id
    return { h, root }
  }

  it('(b) row labels across a multiples set are measured aligned, and a review saying otherwise is overruled', async () => {
    const { h, root } = await journeyBoard()
    const facts = layoutGeometryFacts(h.shapes(), [root])
    expect(facts.multiples).toEqual([expect.objectContaining({ members: 3, aligned: true })])
    expect(facts.multiples[0].rowsChecked).toBeGreaterThanOrEqual(3)
    // The "Feeling" labels sit on one line across all three stages.
    const feelings = Object.values(h.shapes()).filter(s => s.type === 'text' && /^Feeling$/i.test(s.props?.content || ''))
    expect(new Set(feelings.map(s => Math.round(s.y))).size).toBe(1)

    const reviewer = vi.fn(async () => misaligned)
    const out = await reviewFrame(h, root, reviewer)
    expect(out.layoutVisualReview.ok).toBe(true)
    expect(out.layoutVisualReview.findings).toEqual([])
    expect(out.layoutVisualReview.overruled[0].by).toMatch(/lines up/)
    // The capture waited for the layout to settle.
    expect(reviewer.mock.calls[0][0].context.geometry.multiples[0].aligned).toBe(true)
  })

  it('(b) a set whose rows really drift keeps the finding', async () => {
    const { h, root } = await journeyBoard()
    const label = Object.values(h.shapes()).filter(s => s.type === 'frame' && s.parentId && h.shapes()[s.parentId]?.parentId && h.shapes()[h.shapes()[s.parentId].parentId]?.props?.layout?.mode === 'multiples').at(-1)
    const board = { ...h.shapes(), [label.id]: { ...label, y: label.y + 30 } }
    const facts = layoutGeometryFacts(board, [root])
    expect(facts.multiples[0].aligned).toBe(false)
    const kept = reconcileReviewWithGeometry(misaligned, facts)
    expect(kept.ok).toBe(false)
    expect(kept.findings).toHaveLength(1)
  })
})
