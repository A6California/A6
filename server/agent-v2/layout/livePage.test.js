import { describe, expect, it } from 'vitest'
import { composePage } from './composePage.js'
import { solveLayout } from '../../../src/canvas-engine/layout/flowLayout.js'
import { verifyLayoutArtifactIntegrity } from '../../../src/canvas-engine/core/boardLayoutCheck.js'
import quietEditorial from '../style/fixtures/quiet-editorial.json' with { type: 'json' }
import swissPrinciples from '../style/fixtures/swiss-principles.json' with { type: 'json' }

const PAGE = [
  { type: 'eyebrow', text: 'Studio notes' },
  { type: 'title', text: 'Ten Rules for the Kiln', byline: 'Kiln House' },
  { type: 'lede', text: 'Daily habits for steady firings and fewer cracked pots.' },
  { type: 'rule' },
  { type: 'grid', items: [1, 2, 3, 4, 5, 6].map(n => ({ heading: `Rule ${n}`, text: 'A short line about why this rule matters.' })) },
  { type: 'list', label: 'Before you fire', items: ['Check the shelves.', 'Log the cone pack.'] },
]

/** Ops → shapes the solver reads (geometry on the shape, the rest in props). */
function shapesOf(ops) {
  return ops.map(({ params: { type, config } }) => {
    const { id, parentId, x, y, w, h, meta, ...props } = config
    return { id, type, parentId, x, y, w, h, meta, props }
  })
}

const compose = (extra = {}) => composePage({ card: swissPrinciples, blocks: PAGE, format: 'poster', page: { number: 1, count: 3 }, footer: 'Kiln House', origin: { x: 0, y: 0 }, idPrefix: 'p', ...extra })

describe('live composed pages', () => {
  it('draws the page as a stack, the grid as a grid, and keeps furniture in place', () => {
    const r = compose()
    const shapes = shapesOf(r.ops)
    const page = shapes[0]
    expect(page.props.layout).toMatchObject({ mode: 'stack', hug: false })
    const grid = shapes.find(s => s.props.layout?.mode === 'grid')
    expect(grid.parentId).toBe(page.id)
    expect(shapes.filter(s => s.parentId === grid.id)).toHaveLength(6)
    // Texts in the flow measure themselves; nothing else is pinned.
    expect(shapes.filter(s => s.type === 'text' && s.props.fixedHeight && !s.props.layoutItem?.ignore)).toEqual([])
    expect(shapes.filter(s => s.meta.role === 'page-counter').every(s => s.props.layoutItem?.ignore)).toBe(true)
    expect(shapes.filter(s => s.meta.role === 'footer-wordmark').every(s => s.props.layoutItem?.ignore)).toBe(true)
  })

  it('opens exactly as composed', () => {
    const shapes = shapesOf(compose().ops)
    const out = solveLayout(shapes, shapes[0].id, { measure: s => s.h })
    for (const s of shapes.slice(1)) {
      const b = out.get(s.id)
      if (!b) continue
      expect(Math.abs(b.y - s.y), s.id).toBeLessThanOrEqual(2)
      expect(Math.abs(b.x - s.x), s.id).toBeLessThanOrEqual(2)
    }
  })

  it('a longer lede pushes everything below it down; nothing above moves', () => {
    const shapes = shapesOf(compose().ops)
    const lede = shapes.find(s => s.meta.role === 'lede')
    const title = shapes.find(s => s.meta.role === 'title')
    const grid = shapes.find(s => s.props.layout?.mode === 'grid')
    const list = shapes.find(s => s.meta.role === 'list')
    const out = solveLayout(shapes, shapes[0].id, { measure: s => (s.id === lede.id ? s.h + 120 : s.h) })
    expect(out.get(title.id).y).toBeCloseTo(title.y, 0)
    expect(out.get(grid.id).y - grid.y).toBeCloseTo(120, 0)
    expect(out.get(list.id).y - list.y).toBeCloseTo(120, 0)
  })

  it('pages with columns and diagrams keep those blocks as one fixed box', () => {
    const r = composePage({ card: quietEditorial, blocks: [{ type: 'title', text: 'Study' }, { type: 'columns', columns: [{ heading: 'A', items: ['one'] }, { heading: 'B', items: ['two'] }] }], idPrefix: 'c' })
    const shapes = shapesOf(r.ops)
    const heading = shapes.find(s => s.meta.role === 'column-heading')
    const box = shapes.find(s => s.id === heading.parentId)
    expect(box.meta.role).toBe('layout-box')
    expect(box.props.layout).toBeUndefined()
  })

  it('live: false draws the old flat page', () => {
    const shapes = shapesOf(compose({ live: false }).ops)
    expect(shapes[0].props.layout).toBeUndefined()
    expect(shapes.slice(1).every(s => s.parentId === shapes[0].id)).toBe(true)
  })

  it('boxes inside a page are not reported as duplicate pages', () => {
    const shapes = shapesOf(compose().ops)
    const report = verifyLayoutArtifactIntegrity({ shapes })
    expect((report.findings || []).filter(f => f.type === 'duplicate-overlapping-frame')).toEqual([])
  })
})
