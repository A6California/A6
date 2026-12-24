import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { composeLayout } from './composeLayout.js'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { lintDesign } from '../../../shared/designLint.js'
import { fromA6Shapes } from '../../../shared/designLintAdapters.js'
import { NEUTRALS, SPACE } from '../../../src/canvas-engine/layout/boardTokens.js'

// A6-587 principles 6 and 7 through composeLayout and the live board: a set
// of members from one template stays equal and aligned as people edit it.

const day = (n, items) => ({
  type: 'stack', gap: 's', padding: 'm', fill: 'surface', radius: 16,
  children: [{ type: 'text', role: 'heading', text: `Day ${n}` }, ...items.map(text => ({ type: 'text', role: 'body', text }))],
})
const trip = (days = 5) => ({
  type: 'stack', gap: 'l', padding: 'xl',
  children: [
    { type: 'text', role: 'title', text: 'Bergen in five days' },
    {
      type: 'multiples', columns: 6, gap: 'm',
      children: [
        day(1, ['Fly in', 'Check in at the harbour hotel']),
        day(2, ['Fløyen funicular', 'Fish market lunch', 'Evening walk on the quay']),
        day(3, ['Bryggen walk']),
        day(4, ['Fjord cruise', 'Dinner at Lysverket']),
        day(5, ['Train home']),
        ...Array.from({ length: days - 5 }, (_, i) => day(6 + i, ['Rest'])),
      ],
    },
  ],
})

const SET_RULES = ['slotAlignment', 'orphanRow', 'sizeConsistency']
const lintSet = shapes => lintDesign(fromA6Shapes(shapes), { background: NEUTRALS.paper, rules: SET_RULES })

function boardFrom(ops) {
  return ops.map(op => ({ type: op.params.type, ...op.params.config, props: op.params.config }))
}
const boxesOf = (board, prefix) => board.filter(s => s.type === 'frame' && /^Day \d/.test(s.meta?.name || '') && s.id.startsWith(prefix))

describe('composeLayout multiples', () => {
  it('draws members of equal size with aligned slots on a board that grows', () => {
    const r = composeLayout({ format: 'board', width: 1600, trees: [trip()], idPrefix: 'm' })
    expect(r.ok).toBe(true)
    const board = boardFrom(r.ops)
    const days = boxesOf(board, 'm')
    expect(days).toHaveLength(5)
    expect(new Set(days.map(d => d.h)).size).toBe(1)
    expect(new Set(days.map(d => d.w)).size).toBe(1)
    const set = board.find(s => s.layout?.mode === 'multiples')
    expect(set.layout).toMatchObject({ columns: 6, gap: SPACE.m })
    // The board hugs its content: no fixed page height, nothing shrunk.
    const page = board.find(s => !s.parentId)
    expect(page.h).toBe(Math.round(r.pages[0].rect.h))
    expect(r.pages[0].shrink).toBe(1)
    expect(lintSet(board).checks).toEqual([])
  })

  it('wraps seven members 4 + 3, not 6 + 1', () => {
    const r = composeLayout({ format: 'board', width: 1600, trees: [trip(7)], idPrefix: 'w' })
    const days = boxesOf(boardFrom(r.ops), 'w')
    const rows = new Map()
    for (const d of days) rows.set(d.y, (rows.get(d.y) || 0) + 1)
    expect([...rows.values()]).toEqual([4, 3])
    expect(lintSet(boardFrom(r.ops)).metrics.findings.orphanRow).toBe(0)
  })

  it('says when a group holds more than nine items', () => {
    const many = { type: 'stack', children: [{ type: 'stack', name: 'Ideas', children: Array.from({ length: 11 }, (_, i) => ({ type: 'text', text: `Idea ${i + 1}` })) }] }
    const r = composeLayout({ format: 'board', trees: [many], idPrefix: 'g' })
    expect(r.warnings.join(' ')).toMatch(/"Ideas" holds 11 items; A6 wrapped them into rows/)
    const group = r.ops.find(op => op.params.config.meta?.name === 'Ideas')
    expect(group.params.config.layout.wrap).toBe(true)
  })

  it('only claims a wrap where one happened: a crowded row or the page is not wrapped', () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ type: 'text', text: `Idea ${i + 1}` }))
    const r = composeLayout({ format: 'board', trees: [{ type: 'stack', children: [{ type: 'row', name: 'Strip', children: items }] }], idPrefix: 'r' })
    const note = r.warnings.find(w => w.includes('"Strip"'))
    expect(note).toMatch(/"Strip" holds 11 items\. Consider splitting/)
    expect(note).not.toMatch(/wrapped/)
    const page = composeLayout({ format: 'board', trees: [{ type: 'stack', name: 'Page', children: items }], idPrefix: 'p' })
    expect(page.warnings.join(' ')).not.toMatch(/wrapped/)
  })
})

describe('multiples on the live board', () => {
  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  it('adding an item to one member keeps every member equal and aligned', async () => {
    const h = createBoardHarness()
    h.reset()
    const built = await h.call('execute_canvas_program', {
      goal: 'Trip', mode: 'commit',
      program: { version: 1, steps: [{ op: 'composeLayout', format: 'board', width: 1600, layout: trip() }] },
    })
    expect(built.result.confirmed).toBe(true)
    const days = () => Object.values(h.shapes()).filter(s => s.type === 'frame' && /^Day \d$/.test(s.meta?.name || ''))
    const before = days()
    const tallBefore = before[0].h

    // A person (or Em) adds two long items to Day 3 only.
    await h.call('change_board', { changes: [{ op: 'create', type: 'text', into: 'Day 3', text: 'Lunch at the old fish market by the harbour, then a slow walk up through the wooden houses' }] })
    await h.call('change_board', { changes: [{ op: 'create', type: 'text', into: 'Day 3', text: 'KODE art museums' }] })

    const after = days()
    expect(after).toHaveLength(5)
    expect(new Set(after.map(d => d.h)).size).toBe(1)
    expect(new Set(after.map(d => d.w)).size).toBe(1)
    expect(after[0].h).toBeGreaterThan(tallBefore)
    // Same rows: every member's heading and first item sit at the same offsets.
    const shapes = h.shapes()
    const day3 = after.find(d => d.meta.name === 'Day 3')
    expect(Object.values(shapes).filter(s => s.parentId === day3.id).map(s => s.props.content)).toEqual(expect.arrayContaining(['KODE art museums', expect.stringMatching(/^Lunch at the old fish market/)]))
    const slot =(box, k) => {
      const kids = Object.values(shapes).filter(s => s.parentId === box.id).sort((a, b) => a.y - b.y)
      return kids[k] ? kids[k].y - box.y : null
    }
    expect(new Set(after.map(d => slot(d, 0))).size).toBe(1)
    expect(new Set(after.map(d => slot(d, 1))).size).toBe(1)
    // The gap between members stays at its token.
    const row = [...after].sort((a, b) => a.x - b.x)
    expect(row[1].x - (row[0].x + row[0].w)).toBe(SPACE.m)
    expect(lintSet(shapes).checks).toEqual([])
  })
})
