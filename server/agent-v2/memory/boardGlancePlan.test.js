import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import {
  GLANCE_MAX_EDGE,
  GLANCE_MIN_CROP,
  cropAround,
  glanceChanges,
  glanceScale,
  isMostlyVisual,
  keyLine,
  planGlance,
} from '../../../shared/boardGlance.js'

const note = (id, content, x, y, w = 200, h = 120) => ({ id, type: 'note', x, y, w, h, props: { content } })
const draw = (id, x, y, w = 260, h = 180) => ({ id, type: 'draw', x, y, w, h, props: { points: [{ x: 0, y: 0 }, { x: w, y: h }] } })
const arrow = (id, from, to) => ({ id, type: 'arrow', x: 0, y: 0, w: 10, h: 10, props: { startBinding: { shapeId: from }, endBinding: { shapeId: to } } })
const board = (shapes, selectedIds = []) => buildBoardIndex(buildStoreState({ shapes, selectedIds }))

const GLANCE_MARGIN_TEST = 120
const base = [note('n1', 'Budget', 0, 0), note('n2', 'Timeline', 400, 0), note('n3', 'Trip', 800, 0)]

describe('glance crop and scale', () => {
  it('adds the margin and grows small boxes to the minimum crop, centred', () => {
    const crop = cropAround({ x: 100, y: 100, w: 40, h: 40 })
    expect(crop.w).toBe(GLANCE_MIN_CROP.w)
    expect(crop.h).toBe(GLANCE_MIN_CROP.h)
    expect(crop.x + crop.w / 2).toBe(120)
    expect(cropAround({ x: 0, y: 0, w: 2000, h: 1000 })).toEqual({ x: -120, y: -120, w: 2240, h: 1240 })
  })

  it('keeps the long edge at most 1024px and never scales above 2×', () => {
    expect(glanceScale({ w: 4096, h: 1024 })).toEqual({ scale: 0.25, width: 1024, height: 256 })
    expect(glanceScale({ w: 300, h: 200 })).toMatchObject({ scale: 2, width: 600, height: 400 })
    const big = glanceScale({ w: 1600, h: 1200 })
    expect(Math.max(big.width, big.height)).toBe(GLANCE_MAX_EDGE)
  })
})

describe('visual or text changes', () => {
  it('a drawing, an image, an arrow and a layout change are visual', () => {
    expect(isMostlyVisual(glanceChanges(board(base), board([...base, draw('d1', 0, 0)])))).toBe(true)
    expect(isMostlyVisual(glanceChanges(board(base), board([...base, { id: 'i1', type: 'image', x: 0, y: 300, w: 200, h: 200, props: { src: 'data:image/png;base64,AA' } }])))).toBe(true)
    expect(isMostlyVisual(glanceChanges(board(base), board([...base, arrow('a1', 'n1', 'n2')])))).toBe(true)
    const moved = [note('n1', 'Budget', 0, 400), note('n2', 'Timeline', 0, 800), note('n3', 'Trip', 400, 400)]
    const layout = glanceChanges(board(base), board(moved))
    expect(layout.layout).toBe(true)
    expect(isMostlyVisual(layout)).toBe(true)
  })

  it('text-only changes never qualify, and one or two moves are not a layout change', () => {
    expect(isMostlyVisual(glanceChanges(board(base), board([...base, note('n4', 'New idea', 0, 300)])))).toBe(false)
    expect(isMostlyVisual(glanceChanges(board(base), board([note('n1', 'Budget: $4k', 0, 0), base[1], base[2]])))).toBe(false)
    expect(isMostlyVisual(glanceChanges(board(base), board([note('n1', 'Budget', 0, 400), base[1], base[2]])))).toBe(false)
    expect(isMostlyVisual(glanceChanges(null, board(base)))).toBe(false)
  })

  it('more text than visual work is not mostly visual', () => {
    const now = board([...base, draw('d1', 0, 0), note('n4', 'A', 0, 300), note('n5', 'B', 300, 300)])
    expect(isMostlyVisual(glanceChanges(board(base), now))).toBe(false)
  })
})

describe('glance plan', () => {
  it('crops around the change with context, outlines it, tags it first and keys it', () => {
    const now = board([...base, draw('d1', -30, -30)])
    const { ok, plan } = planGlance({ target: 'changes', previous: board(base), current: now })
    expect(ok).toBe(true)
    expect(plan.outlined).toEqual(['d1'])
    expect(plan.tags[0]).toMatchObject({ n: 1, id: 'd1', status: 'added', text: 'drawing' })
    expect(plan.tags.map((t) => t.id)).toContain('n1')
    expect(plan.shapeIds).toContain('n1')
    expect(plan.shapeIds).not.toContain('n3')
    expect(Math.max(plan.width, plan.height)).toBeLessThanOrEqual(GLANCE_MAX_EDGE)
    expect(plan.key.split('\n')).toEqual([
      expect.stringMatching(/^\[Glance: changes since your last reply, area around "Budget"\. \d+×\d+px\./),
      '1 = drawing (added) — id d1',
      '2 = note "Budget" — id n1',
    ])
    expect(plan.area).toBe('area around "Budget"')
  })

  it('draws removed shapes as ghosts at their old place and tags them', () => {
    const { plan } = planGlance({ target: 'changes', previous: board(base), current: board([base[0], base[2]]) })
    expect(plan.ghosts).toEqual([{ id: 'n2', x: 400, y: 0, w: 200, h: 120 }])
    expect(plan.tags.find((t) => t.id === 'n2')).toMatchObject({ status: 'removed', text: 'note "Timeline"' })
  })

  it('a layout change keeps where moved shapes were in the crop, as dashed boxes', () => {
    const moved = [note('n1', 'Budget', 0, 400), note('n2', 'Timeline', 0, 800), note('n3', 'Trip', 400, 400)]
    const { plan } = planGlance({ target: 'changes', previous: board(base), current: board(moved) })
    expect(plan.movedFrom.map((m) => m.id).sort()).toEqual(['n1', 'n2', 'n3'])
    expect(plan.movedFrom.find((m) => m.id === 'n3')).toMatchObject({ x: 800, y: 0 })
    expect(plan.crop.y).toBeLessThanOrEqual(-GLANCE_MARGIN_TEST)
    expect(plan.crop.x + plan.crop.w).toBeGreaterThanOrEqual(1000)
    expect(plan.tags.map((t) => t.status)).toEqual(['moved', 'moved', 'moved'])
  })

  it('names connector ends in the key', () => {
    const { plan } = planGlance({ target: 'changes', previous: board(base), current: board([...base, arrow('a1', 'n1', 'n2')]) })
    expect(plan.key).toContain('1 = arrow "Budget" → "Timeline" (added) — id a1')
  })

  it('same boards, same fingerprint; a different board, a different one', () => {
    const now = board([...base, draw('d1', 0, 0)])
    const a = planGlance({ target: 'changes', previous: board(base), current: now }).plan.fingerprint
    const b = planGlance({ target: 'changes', previous: board(base), current: board([...base, draw('d1', 0, 0)]) }).plan.fingerprint
    const c = planGlance({ target: 'changes', previous: board(base), current: board([...base, draw('d1', 50, 0)]) }).plan.fingerprint
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })

  it('a restyled board is a new picture: colour, font size and opacity change the fingerprint', () => {
    const plan = (shapes) => planGlance({ target: 'shapeIds', current: board(shapes), shapeIds: ['n1'] }).plan.fingerprint
    const styled = (props) => [{ ...base[0], props: { ...base[0].props, ...props } }, ...base.slice(1)]
    const plain = plan(base)
    expect(plan(base)).toBe(plain)
    expect(plan(styled({ color: 'red' }))).not.toBe(plain)
    expect(plan(styled({ fontSize: 36 }))).not.toBe(plain)
    expect(plan(styled({ opacity: 0.4 }))).not.toBe(plain)
    // Words stay in contentHash; the look hash leaves them out.
    expect(board(styled({ content: 'Other words' })).shapes.n1.lookHash).toBe(board(base).shapes.n1.lookHash)
  })

  it('selection, view and shapeIds targets, and factual refusals', () => {
    expect(planGlance({ target: 'selection', current: board(base, ['n3']) }).plan.tags[0].id).toBe('n3')
    expect(planGlance({ target: 'shapeIds', current: board(base), shapeIds: ['n2'] }).plan.shapeIds[0]).toBe('n2')
    const view = planGlance({ target: 'view', current: board(base), viewport: { x: 0, y: 0, width: 700, height: 400 } }).plan
    expect(view.crop).toEqual({ x: 0, y: 0, w: 700, h: 400 })
    expect(view.area).toBe('the view')
    expect(planGlance({ target: 'changes', previous: board(base), current: board(base) })).toEqual({ ok: false, reason: 'nothing changed on the board since your last reply' })
    expect(planGlance({ target: 'selection', current: board(base) }).reason).toBe('nothing is selected')
    expect(planGlance({ target: 'shapeIds', current: board(base), shapeIds: ['zz'] }).ok).toBe(false)
    expect(planGlance({ target: 'nope', current: board(base) }).ok).toBe(false)
  })

  it('caps tags at twelve', () => {
    const many = Array.from({ length: 20 }, (_, i) => note(`m${i}`, `Idea ${i}`, (i % 5) * 220, Math.floor(i / 5) * 140))
    const { plan } = planGlance({ target: 'view', current: board(many), viewport: { x: 0, y: 0, width: 1200, height: 700 } })
    expect(plan.tags).toHaveLength(12)
    expect(keyLine(plan.tags[11])).toMatch(/^12 = note "Idea \d+" — id m\d+$/)
  })
})
