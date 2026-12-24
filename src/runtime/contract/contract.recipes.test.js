import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { runOracle } from '../../../test/contract/runOracle.js'
import { T7, T7_TRIP } from './oracles/t7.js'
import { T8 } from './oracles/t8.js'
import { T10, T10_SCREENS_FINAL } from './oracles/t10.js'
import { T11, T11_JOURNEY_FINAL } from './oracles/t11.js'
import { lintDesign } from '../../../shared/designLint.js'
import { fromA6Shapes } from '../../../shared/designLintAdapters.js'
import { EMPHASIS, NEUTRALS, SPACE } from '../../canvas-engine/layout/boardTokens.js'

// A6-587 layout recipes on the board, through Em's real tools: the boards the
// benchmark tasks end on pass the design lint, and a person's style holds.

const lint = h => lintDesign(fromA6Shapes(h.shapes()), { background: NEUTRALS.paper })
const recipe = (h, id, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: id, mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe: id, inputs, ...extra }] },
})
const byName = (h, name) => Object.values(h.shapes()).find(s => s.meta?.name === name)
const textOf = (h, words) => Object.values(h.shapes()).find(s => s.type === 'text' && s.props?.content === words)

beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterAll(() => vi.restoreAllMocks())

describe('recipe boards pass the design lint (T7, T8, T10 end states)', () => {
  const scores = {}
  for (const task of [T7, T8, T10]) {
    it(`${task.id}: every turn lands, zero lint errors, score 90 or more`, async () => {
      const h = createBoardHarness()
      const run = await runOracle(h, task)
      expect(run.turns.map(t => t.problems)).toEqual(run.turns.map(() => []))
      const { score, checks, metrics } = lint(h)
      scores[task.id] = score
      expect(checks.filter(c => c.severity === 'error')).toEqual([])
      expect(metrics.findings).toMatchObject({ slotAlignment: 0, orphanRow: 0, sizeConsistency: 0 })
      expect(score).toBeGreaterThanOrEqual(90)
    })
  }

  it('T11: the journey map lands every turn and scores 95 or more with zero errors', async () => {
    const h = createBoardHarness()
    const run = await runOracle(h, T11)
    expect(run.turns.map(t => t.problems)).toEqual(run.turns.map(() => []))
    expect(run.turns.map(t => t.calls)).toEqual([1, 1, 1])
    const { score, checks, metrics } = lint(h)
    scores.T11 = score
    expect(checks.filter(c => c.severity === 'error')).toEqual([])
    expect(metrics.findings).toMatchObject({ slotAlignment: 0, orphanRow: 0, sizeConsistency: 0, overlap: 0, textFit: 0, contrast: 0 })
    expect(score).toBeGreaterThanOrEqual(95)
  })
  afterAll(() => process.stdout.write(`recipe lint scores ${JSON.stringify(scores)}\n`))
})

describe('journey map on the board (T11)', () => {
  const stages = (h, key) => Object.values(h.shapes()).filter(s => s.meta?.key && new RegExp(key).test(s.meta.key))

  it('every lane is one strip: equal heights and tops across stages', async () => {
    const h = createBoardHarness()
    h.reset()
    await recipe(h, 'journey', T11_JOURNEY_FINAL)
    for (const lane of ['does', 'feels', 'pain-point', 'opportunity']) {
      const cells = stages(h, `^cell:[^:]+:${lane}$`)
      expect(cells, lane).toHaveLength(6)
      expect(new Set(cells.map(c => c.h)).size, lane).toBe(1)
      expect(new Set(cells.map(c => c.y)).size, lane).toBe(1)
    }
    // A long line typed into one cell grows the whole lane, not just that cell.
    const cook = byName(h, 'Feels · Cook')
    await h.call('change_board', { changes: [{ op: 'create', type: 'text', into: cook.id, text: 'and a little lost when the recipe card skips a step, so they open a video, then another, then give up and order a pizza instead' }] })
    const feels = stages(h, '^cell:[^:]+:feels$')
    expect(new Set(feels.map(c => c.h)).size).toBe(1)
    expect(byName(h, 'Feels · Cook').h).toBeGreaterThan(cook.h)
  })

  it('arrows join consecutive stage headers, bound at both ends', async () => {
    const h = createBoardHarness()
    h.reset()
    await recipe(h, 'journey', T11_JOURNEY_FINAL)
    const arrows = Object.values(h.shapes()).filter(s => s.type === 'arrow')
    const name = id => h.shapes()[id]?.meta?.name
    expect(arrows.map(a => `${name(a.props.startBinding.shapeId)} > ${name(a.props.endBinding.shapeId)}`).sort()).toEqual([
      'Cook header > Share header', 'Discover header > Sign up header', 'First box header > Cook header',
      'Share header > Reorder header', 'Sign up header > First box header',
    ])
  })
})

describe('a person\'s style over the recipe', () => {
  it('overrides emphasis, font and palette in the built board', async () => {
    const h = createBoardHarness()
    h.reset()
    const style = { emphasis: '#1F5FAD', font: 'sans', palette: { blue: '#9FD2C4' } }
    const trip = { ...T7_TRIP, steps: T7_TRIP.steps.map((s, i) => (i === 2 ? { ...s, emphasis: true } : s)) }
    await recipe(h, 'timeline', trip, { style })
    expect(textOf(h, 'Day 3').props.color.toLowerCase()).toBe('#1f5fad')
    expect(byName(h, 'Travel: Fly Oslo to Bergen').props.background.toLowerCase()).toBe('#9fd2c4')
    // Sans for the person's words too, because they asked for it.
    expect(textOf(h, 'Fish market lunch').props.fontFamily).toBe('sans')
    expect(textOf(h, 'Five days in Norway').props.fontFamily).toBe('sans')
  })

  it('a redo keeps the stored style: no snap back to the defaults', async () => {
    const h = createBoardHarness()
    h.reset()
    await recipe(h, 'timeline', T7_TRIP, { style: { emphasis: '#1F5FAD', font: 'sans' } })
    const page = Object.values(h.shapes()).find(s => s.type === 'frame' && !s.parentId)
    expect(page.meta.recipe).toMatchObject({ id: 'timeline', style: { emphasis: '#1f5fad', font: 'sans' } })
    // Change only one step's items; send no style.
    await recipe(h, 'timeline', { steps: [...T7_TRIP.steps.slice(0, 4), { label: 'Day 5', emphasis: true, items: ['Train home'] }] }, { replace: page.id })
    const after = Object.values(h.shapes()).find(s => s.type === 'frame' && !s.parentId)
    expect(after.id).toBe(page.id)
    expect(after.meta.recipe.style).toEqual({ emphasis: '#1f5fad', font: 'sans' })
    expect(after.meta.recipe.inputs.title).toBe('Five days in Norway')
    expect(textOf(h, 'Day 5').props.color.toLowerCase()).toBe('#1f5fad')
    expect(textOf(h, 'Train home').props.fontFamily).toBe('sans')
  })

  it('obeys a low-contrast override and says so once in the receipt', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await recipe(h, 'screens', T10_SCREENS_FINAL, { style: { fills: { ink: '#D9D4D0' } } })
    // The primary button keeps its white label on the pale fill, as asked.
    const button = byName(h, 'Log in button')
    expect(button.props.background.toLowerCase()).toBe('#d9d4d0')
    const label = Object.values(h.shapes()).find(s => s.parentId === button.id)
    expect(label.props.color.toUpperCase()).toBe(NEUTRALS.white)
    const warned = built.result.warnings.filter(w => /below AA contrast/.test(w))
    expect(warned).toHaveLength(1)
    expect(warned[0]).toMatch(/Kept the colours you asked for/)
  })

  it('without an override, text still follows the fill', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await recipe(h, 'screens', T10_SCREENS_FINAL)
    expect(built.result.warnings.filter(w => /contrast/.test(w))).toEqual([])
    const label = Object.values(h.shapes()).find(s => s.parentId === byName(h, 'Log in button').id)
    expect(label.props.color.toUpperCase()).toBe(NEUTRALS.white)
    // Links are brick.
    expect(textOf(h, 'Forgot password?').props.color.toUpperCase()).toBe(EMPHASIS)
  })

  it('notes an unknown style key and still builds', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await recipe(h, 'timeline', T7_TRIP, { style: { sparkle: true, density: 'roomy' } })
    expect(built.result.confirmed).toBe(true)
    expect(built.result.warnings.join(' ')).toMatch(/style\.sparkle is not a style A6 knows/)
    expect(built.result.warnings.join(' ')).toMatch(/style\.density takes airy, normal, compact/)
  })

  it('compact density keeps the structure: equal members, aligned slots, gaps at the shifted step', async () => {
    const h = createBoardHarness()
    h.reset()
    await recipe(h, 'timeline', T7_TRIP, { style: { density: 'compact' } })
    await h.call('change_board', { changes: [{ op: 'create', type: 'text', into: 'Day 4', text: 'A long walk along the harbour at sunset, then back up the hill' }] })
    const days = [1, 2, 3, 4, 5].map(n => byName(h, `Day ${n}`))
    expect(new Set(days.map(d => d.h)).size).toBe(1)
    expect(new Set(days.map(d => d.w)).size).toBe(1)
    // m between steps moves to s, never lower.
    expect(days[1].x - (days[0].x + days[0].w)).toBe(SPACE.s)
    expect(days[0].props.layout.padding).toBe(SPACE.s)
    const { metrics } = lint(h)
    expect(metrics.findings).toMatchObject({ slotAlignment: 0, orphanRow: 0, sizeConsistency: 0, overlap: 0 })
  })

  it('a saved style card colours the recipe; an explicit style beats it', async () => {
    const h = createBoardHarness()
    h.reset()
    const { compileCanvasProgram } = await import('../../../server/agent-v2/canvas-program/compile.js')
    const card = { id: 'mine', name: 'Mine', palette: { paper: '#FFFDF0', ink: '#202020', surface: '#E8F0FF' } }
    const compile = style => compileCanvasProgram({
      program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'matrix', inputs: { title: 'Q', items: [{ text: 'A', x: 'low', y: 'high' }] }, ...(style ? { style } : {}) }] },
      storeState: { shapes: {} },
      styleCards: { mine: card },
    })
    const quadrant = ops => ops.find(op => op.params.config.meta?.key === 'quadrant:top-left').params.config
    expect(quadrant(compile().operations).background.toUpperCase()).toBe('#E8F0FF')
    expect(quadrant(compile({ fills: { surface: '#F0E0D0' } }).operations).background.toLowerCase()).toBe('#f0e0d0')
  })
})
