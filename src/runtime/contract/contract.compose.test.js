import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { history } from '../../canvas-engine/core/history.js'
import { T7_TRIP } from './oracles/t7.js'
import { T11_JOURNEY_FINAL } from './oracles/t11.js'
import { lintDesign } from '../../../shared/designLint.js'
import { fromA6Shapes } from '../../../shared/designLintAdapters.js'
import { NEUTRALS } from '../../canvas-engine/layout/boardTokens.js'

// Em trim, step 3: a layout recipe is a change_board change (op "compose"),
// so it lands in the same list and the same undo as every other change.
// It runs the recipe code execute_canvas_program's composeRecipe runs.

const program = (h, recipe, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: recipe, mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe, inputs, ...extra }] },
})
const compose = (h, recipe, inputs, extra = {}, more = []) => h.call('change_board', {
  goal: recipe,
  changes: [{ op: 'compose', recipe, inputs, ...extra }, ...more],
})
const page = h => Object.values(h.shapes()).find(s => s.type === 'frame' && !s.parentId && s.meta?.recipe)
const byName = (h, name) => Object.values(h.shapes()).find(s => s.meta?.name === name)
const lint = h => lintDesign(fromA6Shapes(h.shapes()), { background: NEUTRALS.paper })

/** The board without its ids: every item by name or key, where it is and what it says. */
function picture(h) {
  const shapes = h.shapes()
  const label = s => s?.meta?.key || s?.meta?.name || s?.props?.content || s?.type
  return Object.values(shapes)
    .map(s => ({
      item: label(s),
      type: s.type,
      in: s.parentId ? label(shapes[s.parentId]) : null,
      box: [s.x, s.y, s.w, s.h].map(Math.round),
      text: s.props?.content ?? s.props?.text ?? null,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
}

beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())
afterAll(() => vi.restoreAllMocks())

describe('change_board compose', () => {
  it('builds the same board execute_canvas_program builds', async () => {
    for (const [recipe, inputs] of [['timeline', T7_TRIP], ['journey', T11_JOURNEY_FINAL]]) {
      const a = createBoardHarness()
      a.reset()
      await program(a, recipe, inputs)
      const before = picture(a)
      expect(before.length, recipe).toBeGreaterThan(20)
      const b = createBoardHarness()
      b.reset()
      const built = await compose(b, recipe, inputs)
      expect(built.result.confirmed, recipe).toBe(true)
      expect(picture(b), recipe).toEqual(before)
    }
  })

  it('lands with the rest of the list as one undo step, and names every part', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await compose(h, 'timeline', T7_TRIP, { ref: 'trip' }, [
      { op: 'create', type: 'note', ref: 'pack', text: 'Pack rain jackets' },
      { op: 'connect', from: 'pack', to: 'trip' },
    ])
    const { result } = built
    expect(result.confirmed).toBe(true)
    expect(result.summary).toMatch(/1 layout built, 1 created, 1 connected\. One undo step\./)
    expect(result.created[0]).toMatchObject({ id: page(h).id, ref: 'trip', type: 'layout', recipe: 'timeline' })
    expect(result.names['Day 3']).toBe(byName(h, 'Day 3').id)
    // The note found its own space, clear of the new timeline.
    const note = Object.values(h.shapes()).find(s => s.props?.content === 'Pack rain jackets')
    const board = page(h)
    const overlaps = note.x < board.x + board.w && board.x < note.x + note.w && note.y < board.y + board.h && board.y < note.y + note.h
    expect(overlaps).toBe(false)
    const arrow = Object.values(h.shapes()).find(s => s.type === 'arrow')
    expect([arrow.props.startBinding.shapeId, arrow.props.endBinding.shapeId]).toEqual([note.id, board.id])
    // One undo takes the whole list back: the board is empty again.
    history.undo()
    expect(Object.keys(h.shapes())).toEqual([])
  })

  it('redoes a board by its name in place: same ids, no second board', async () => {
    const h = createBoardHarness()
    h.reset()
    await compose(h, 'timeline', T7_TRIP)
    const first = page(h)
    const day1 = byName(h, 'Day 1').id
    const steps = [...T7_TRIP.steps.slice(0, 4), { label: 'Day 5', items: ['Train home'] }]
    const redone = await compose(h, 'timeline', { steps }, { replace: 'Five days in Norway' })
    expect(redone.result.confirmed).toBe(true)
    const frames = Object.values(h.shapes()).filter(s => s.type === 'frame' && !s.parentId)
    expect(frames.map(f => f.id)).toEqual([first.id])
    expect(byName(h, 'Day 1').id).toBe(day1)
    expect(page(h).meta.recipe.inputs.title).toBe('Five days in Norway')
    expect(Object.values(h.shapes()).some(s => s.props?.content === 'Train home')).toBe(true)
  })

  it('two composes in one list do not land on each other', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await h.call('change_board', { changes: [
      { op: 'compose', recipe: 'timeline', inputs: T7_TRIP },
      { op: 'compose', recipe: 'matrix', inputs: { title: 'Effort and impact', x: { label: 'Effort', low: 'Low', high: 'High' }, y: { label: 'Impact', low: 'Low', high: 'High' }, items: [{ text: 'Rain plan', x: 'low', y: 'high' }] } },
    ] })
    expect(built.result.confirmed).toBe(true)
    const [a, b] = Object.values(h.shapes()).filter(s => s.type === 'frame' && !s.parentId)
    const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    expect(overlaps).toBe(false)
    expect(lint(h).checks.filter(c => c.severity === 'error')).toEqual([])
  })

  it('names a wrong recipe and a missing board, and changes nothing', async () => {
    const h = createBoardHarness()
    h.reset()
    const wrong = await h.call('change_board', { changes: [
      { op: 'create', type: 'note', text: 'Keep me out' },
      { op: 'compose', recipe: 'pie', inputs: {} },
      { op: 'compose', recipe: 'timeline', inputs: T7_TRIP, replace: 'Nowhere' },
    ] })
    expect(wrong.result.applied).toBe(0)
    expect(wrong.result.error).toMatch(/change 2 \(compose pie\): no layout recipe "pie"\. Recipes: timeline, matrix, screens, journey\./)
    expect(wrong.result.error).toMatch(/change 3 \(compose timeline over "Nowhere"\): nothing on the board is "Nowhere"/)
    expect(Object.keys(h.shapes())).toEqual([])
  })
})
