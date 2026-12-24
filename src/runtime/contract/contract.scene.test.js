import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { T7, composeLayoutBuild as T7_LAYOUT } from './oracles/t7.js'
import { T8, composeLayoutBuild as T8_LAYOUT } from './oracles/t8.js'
import { T10, composeLayoutBuild as T10_LAYOUT } from './oracles/t10.js'
import { buildSceneGraph } from '../../../server/agent-v2/scene/sceneContract.js'
import { buildStoreState } from '../store-state.js'
import { collectCanvasContext } from '../../services/museLocalClient.js'
import { history } from '../../canvas-engine/core/history.js'

// A6-585 phase 3: the scene says what a part is (role, colour, layout kind),
// so an agent can find "the travel legs" without guessing from positions,
// and that meaning costs Em's turn-start scene no more than about 10%.
// Measured on the hand-written composeLayout builds the oracles sent before
// layout recipes (A6-587), so the budget compares like with like.

// Shape-row sizes (JSON characters) of each task's first-turn board before
// phase 3, measured 7 Nov 2026. Ids have a fixed length, so these are stable.
const BEFORE_PHASE_3 = { T7: 3846, T8: 3730, T10: 1486 }
const GROWTH_LIMIT = 1.1

describe('scene by meaning', () => {
  const scenes = {}
  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const harness = createBoardHarness()
    for (const [task, build] of [[T7, T7_LAYOUT], [T8, T8_LAYOUT], [T10, T10_LAYOUT]]) {
      harness.reset()
      await build.run(harness, {})
      scenes[task.id] = buildSceneGraph(buildStoreState(collectCanvasContext(harness.editor)))
    }
  }, 30_000)
  afterAll(() => vi.restoreAllMocks())

  it('shows a built page and its boxes with role, colour and layout kind', () => {
    const frames = scenes.T7.shapes.filter(s => s.type === 'frame')
    const page = frames.find(s => !s.parentId)
    expect(page).toEqual(expect.objectContaining({ role: 'page', layout: 'row', fill: expect.stringMatching(/^#/) }))
    const boxes = frames.filter(s => s.parentId)
    expect(boxes.length).toBeGreaterThan(5)
    for (const box of boxes) {
      expect(box.layout).toBe('stack')
      expect(box.label).toBeUndefined()
    }
    // The travel legs are the boxes with a fill; the day columns have none.
    const filled = boxes.filter(box => box.fill)
    const legs = scenes.T7.shapes.filter(s => String(s.content || '').startsWith('Travel:'))
    expect(new Set(filled.map(box => box.id))).toEqual(new Set(legs.map(leg => leg.parentId)))
  })

  it('shows text roles other than plain body text', () => {
    const roles = new Set(scenes.T7.shapes.filter(s => s.type === 'text').map(s => s.role))
    expect(roles.has('heading')).toBe(true)
    expect(roles.has('body')).toBe(false)
  })

  it('grows the scene by no more than about 10% on the benchmark boards', () => {
    // Summed over the three boards: a 9-shape board swings by a few names.
    const before = Object.values(BEFORE_PHASE_3).reduce((a, b) => a + b, 0)
    const after = Object.keys(BEFORE_PHASE_3).reduce((sum, task) => sum + JSON.stringify(scenes[task].shapes).length, 0)
    expect(after / before).toBeLessThanOrEqual(GROWTH_LIMIT + 0.005)
  })
})

describe('composeLayout replace (A6-585 phase 4)', () => {
  const day = (n, items) => ({ type: 'stack', gap: 's', children: [
    { type: 'text', role: 'heading', text: `Day ${n}` },
    ...items.map(text => ({ type: 'text', role: 'body', text })),
  ] })
  const build = (h, layout, extra = {}) => h.call('execute_canvas_program', {
    goal: 'Trip', mode: 'commit',
    program: { version: 1, steps: [{ op: 'composeLayout', format: 'slide', layout, ...extra }] },
  })

  it('redoes the page in place: same page, kept parts keep ids, nothing left beside it, one undo', async () => {
    const h = createBoardHarness()
    h.reset()
    const first = await build(h, { type: 'row', gap: 'm', children: [day(1, ['Fly in']), day(2, ['Museum']), day(3, ['Hike'])] })
    const names = first.result.names
    const page = Object.values(names).find(id => id.endsWith('-page'))
    const before = h.shapes()
    const flyIn = Object.values(before).find(s => s.type === 'text' && /Fly in/.test(s.props?.content || s.props?.text || ''))

    const again = await build(h, { type: 'row', gap: 'm', children: [day(1, ['Fly in']), day(2, ['Fish market']), day(4, ['Train home'])] }, { replace: page })
    expect(again.result.names).toMatchObject({ 'Day 1': names['Day 1'], 'Day 2': names['Day 2'] })
    const after = h.shapes()
    const pages = Object.values(after).filter(s => s.type === 'frame' && !s.parentId)
    expect(pages.map(p => p.id)).toEqual([page])
    expect(after[flyIn.id]).toBeTruthy()
    expect(after[names['Day 3']]).toBeUndefined()
    const texts = Object.values(after).filter(s => s.type === 'text').map(s => s.props?.content || s.props?.text || '').join(' ')
    expect(texts).toMatch(/Fish market/)
    expect(texts).not.toMatch(/Museum|Hike/)

    // The person's undo.
    history.undo()
    const undone = h.shapes()
    expect(Object.keys(undone).sort()).toEqual(Object.keys(before).sort())
  })

  it('refuses a page that is not there', async () => {
    const h = createBoardHarness()
    h.reset()
    const r = await build(h, { type: 'stack', children: [{ type: 'text', role: 'title', text: 'x' }] }, { replace: 'Nope' })
    expect(JSON.stringify(r.result)).toMatch(/to replace/)
  })

  it("keeps the page in Em's copy of the board for the rest of the turn", async () => {
    const h = createBoardHarness({ oneTurn: true })
    h.reset()
    const first = await build(h, { type: 'row', children: [day(1, ['Fly in']), day(2, ['Museum'])] })
    const page = Object.values(first.result.names).find(id => id.endsWith('-page'))
    await build(h, { type: 'row', children: [day(1, ['Fly in']), day(3, ['Hike'])] }, { replace: page })
    const seen = (await h.call('observe_canvas', {})).result.shapes
    expect(seen.map(s => s.id)).toContain(page)
    expect(seen.map(s => s.id)).toContain(first.result.names['Day 1'])
    expect(seen.map(s => s.id)).not.toContain(first.result.names['Day 2'])
  })

  it('refuses a name two pages share, and names both', async () => {
    const h = createBoardHarness()
    h.reset()
    const page = { type: 'stack', children: [{ type: 'text', role: 'title', text: 'x' }] }
    await build(h, page)
    await build(h, page)
    const r = await build(h, page, { replace: 'x' })
    expect(JSON.stringify(r.result)).toMatch(/names 2 pages/)
  })
})

describe('observe_canvas within (A6-585 phase 3c)', () => {
  it('reads one built box by name as a small outline', async () => {
    const h = createBoardHarness()
    h.reset()
    const ctx = {}
    await T7.turns[0].run(h, ctx)
    const whole = await h.call('observe_canvas', {})
    const day1 = await h.call('observe_canvas', { within: 'Day 1' })
    const { outline, count } = day1.result
    expect(outline).toMatchObject({ name: 'Day 1', type: 'frame', layout: 'stack' })
    expect(outline.children.map(c => c.text || c.name)).toEqual([
      'Day 1', 'Travel: Fly Oslo to Bergen', 'Check in at the harbour hotel',
    ])
    expect(outline.children[0]).not.toHaveProperty('x')
    expect(count).toBe(5)
    expect(JSON.stringify(day1.result).length).toBeLessThan(JSON.stringify(whole.result).length / 4)
  })
  it('says so when the name is not a box', async () => {
    const h = createBoardHarness()
    h.reset()
    await T7.turns[0].run(h, {})
    expect((await h.call('observe_canvas', { within: 'Nope' })).result.code).toBe('not_found')
    expect((await h.call('observe_canvas', { within: 'Bryggen walk' })).result.code).toBe('not_a_container')
  })
})
