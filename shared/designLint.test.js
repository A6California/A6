import { describe, expect, it } from 'vitest'
import { DESIGN_LINT_WEIGHTS, contrastRatio, lintDesign, parseColor } from './designLint.js'
import { A6_NOTE_COLORS, fromA6Shapes, parseMarkup } from './designLintAdapters.js'
import { NOTE_COLORS } from '../src/canvas-engine/shapes/NoteShape.jsx'

const sticky = (id, x, y, extra = {}) => ({ id, kind: 'sticky', x, y, w: 200, h: 200, fill: '#FFF9B1', ...extra })
const rulesOf = result => result.checks.map(c => c.rule)
const only = (items, rule, opts = {}) => lintDesign(items, { ...opts, rules: [rule] })

// Three stickies in a row with even 20px gaps: the clean baseline every rule must accept.
const cleanRow = [sticky('a', 0, 0), sticky('b', 220, 0), sticky('c', 440, 0)]

describe('lintDesign', () => {
  it('scores a clean row 100 with no findings', () => {
    const result = lintDesign(cleanRow)
    expect(result.checks).toEqual([])
    expect(result.score).toBe(100)
    expect(result.metrics.itemCount).toBe(3)
  })

  it('is deterministic', () => {
    const board = [sticky('a', 0, 0), sticky('b', 150, 3), { id: 't', kind: 'text', x: 0, y: 300, w: 40, h: 20, text: 'far too much text here', fontSize: 20 }]
    expect(lintDesign(board)).toEqual(lintDesign(board))
  })

  describe('overlap', () => {
    it('fires for overlapping siblings', () => {
      const result = only([sticky('a', 0, 0), sticky('b', 150, 0)], 'overlap')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0]).toMatchObject({ rule: 'overlap', severity: 'error', ids: ['a', 'b'] })
    })

    it('measures growing text by the lines it needs, not an estimated stored height', () => {
      // Miro exports 45px for one 16px line; the field starts 38px below the label.
      const label = { id: 'label', kind: 'text', x: 0, y: 0, w: 100, h: 45, text: 'Email', fontSize: 16, grows: true }
      const field = { id: 'field', kind: 'shape', x: 0, y: 38, w: 326, h: 48 }
      expect(only([label, field], 'overlap').checks).toEqual([])
      expect(only([{ ...label, grows: false }, field], 'overlap').checks).toHaveLength(1)
    })

    it('ignores overlaps under 2px', () => {
      expect(only([sticky('a', 0, 0), sticky('b', 198.5, 0)], 'overlap').checks).toEqual([])
      expect(only([sticky('a', 0, 0), sticky('b', 197, 0)], 'overlap').checks).toHaveLength(1)
    })

    it('ignores a child inside its parent, lines, touching edges and a label on a card', () => {
      const items = [
        { id: 'f', kind: 'frame', x: 0, y: 0, w: 1000, h: 600 },
        sticky('a', 20, 20, { parent: 'f' }),
        sticky('b', 220, 20, { parent: 'f' }), // touches a's edge
        { id: 'l', kind: 'connector', parent: 'f', x: 50, y: 50, w: 300, h: 10 },
        { id: 'card', kind: 'shape', parent: 'f', x: 500, y: 20, w: 300, h: 200 },
        { id: 'label', kind: 'text', parent: 'f', x: 520, y: 40, w: 200, h: 30, text: 'Title', fontSize: 18 },
      ]
      expect(only(items, 'overlap').checks).toEqual([])
    })
  })

  describe('backdrops', () => {
    // A 2×2 grid of stickies sitting on a quadrant rectangle that is a sibling, not a parent.
    const quadrant = { id: 'q', kind: 'shape', x: 0, y: 0, w: 600, h: 600, fill: '#1E1E1E', text: 'Do first' }
    const onQuadrant = [
      quadrant,
      sticky('a', 40, 80), sticky('b', 260, 80), sticky('c', 40, 300), sticky('d', 260, 300),
    ]

    it('does not count stickies on a backdrop shape as overlaps', () => {
      const result = lintDesign(onQuadrant)
      expect(result.checks).toEqual([])
      expect(result.metrics.backdrops).toBe(4)
    })

    it('still flags stickies that overlap each other on the backdrop and a sticky half off it', () => {
      const items = [quadrant, sticky('a', 40, 80), sticky('b', 140, 80), sticky('half', 500, 300)]
      const pairs = only(items, 'overlap').checks.map(c => c.ids).sort()
      expect(pairs).toEqual([['a', 'b'], ['half', 'q']])
    })

    it('needs a blank or heading-only backdrop', () => {
      const card = { ...quadrant, text: 'A long paragraph of copy that fills this card from edge to edge, so it is content.' }
      expect(only([card, sticky('a', 40, 80)], 'overlap').checks).toHaveLength(1)
    })

    it('groups and checks contrast against the backdrop', () => {
      const items = [
        quadrant,
        { id: 't', kind: 'text', x: 40, y: 20, w: 300, h: 30, text: 'Label', fontSize: 14, textColor: '#222222' },
      ]
      const result = only(items, 'contrast')
      expect(result.checks.map(c => c.ids)).toEqual([['t']])
    })
  })

  describe('outside', () => {
    const frame = { id: 'f', kind: 'frame', x: 0, y: 0, w: 500, h: 300 }
    it('fires for a child sticking out of its frame', () => {
      const result = only([frame, sticky('a', 400, 50, { parent: 'f' })], 'outside')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0]).toMatchObject({ severity: 'error', ids: ['a', 'f'] })
      expect(result.checks[0].message).toMatch(/100px/)
    })
    it('does not fire for a child inside its frame', () => {
      expect(only([frame, sticky('a', 50, 50, { parent: 'f' })], 'outside').checks).toEqual([])
    })
  })

  describe('alignment', () => {
    it('flags left edges a few pixels apart as one cluster', () => {
      const column = [sticky('a', 0, 0), sticky('b', 3, 220), sticky('c', 0, 440)]
      const result = only(column, 'alignment')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0]).toMatchObject({ rule: 'alignment', severity: 'warn', ids: ['a', 'b', 'c'] })
      expect(result.checks[0].message).toMatch(/left edges/)
    })
    it('flags top edges that nearly line up', () => {
      const result = only([sticky('a', 0, 0), sticky('b', 220, 5)], 'alignment')
      expect(result.checks.map(c => c.message)).toEqual([expect.stringMatching(/top edges/)])
    })
    it('accepts exact alignment and deliberate offsets', () => {
      expect(only(cleanRow, 'alignment').checks).toEqual([])
      expect(only([sticky('a', 0, 0), sticky('b', 220, 40)], 'alignment').checks).toEqual([])
      expect(only([sticky('a', 0, 0), sticky('b', 220, 0.4)], 'alignment').checks).toEqual([])
    })
  })

  describe('spacing rhythm', () => {
    it('finds the hole left after moving an item out of a row', () => {
      const row = [sticky('a', 0, 0), sticky('b', 220, 0), sticky('d', 660, 0), sticky('e', 880, 0)]
      const result = only(row, 'spacing')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].ids).toEqual(['b', 'd'])
      expect(result.checks[0].message).toMatch(/Hole in a row.*one item/)
    })
    it('flags uneven gaps in a column and reports the variation', () => {
      const column = [sticky('a', 0, 0), sticky('b', 0, 210), sticky('c', 0, 460), sticky('d', 0, 670)]
      const result = only(column, 'spacing')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].message).toMatch(/Uneven gaps in a column/)
      expect(result.metrics.spacingCvMax).toBeGreaterThan(0.3)
    })
    it('does not call a gap with a label or divider in it a hole', () => {
      const column = [
        { id: 'a', kind: 'shape', x: 0, y: 0, w: 300, h: 48 },
        { id: 'b', kind: 'shape', x: 0, y: 60, w: 300, h: 48 },
        { id: 'rule', kind: 'line', x: 0, y: 140, w: 300, h: 0 },
        { id: 'c', kind: 'shape', x: 0, y: 172, w: 300, h: 48 },
        { id: 'd', kind: 'shape', x: 0, y: 232, w: 300, h: 48 },
      ]
      expect(only(column, 'spacing').checks).toEqual([])
      const emptied = column.filter(b => b.id !== 'rule')
      expect(only(emptied, 'spacing').checks[0].message).toMatch(/Hole in a column/)
    })

    it('keeps text out of the rhythm of boxes', () => {
      const tiles = [
        { id: 'axis', kind: 'text', x: 0, y: 100, w: 30, h: 120, text: 'Impact', fontSize: 16 },
        { id: 'q1', kind: 'shape', x: 90, y: 0, w: 400, h: 400 },
        { id: 'q2', kind: 'shape', x: 490, y: 0, w: 400, h: 400 },
      ]
      expect(only(tiles, 'spacing').checks).toEqual([])
    })

    it('accepts even gaps and treats a wide break as two groups', () => {
      expect(only(cleanRow, 'spacing').checks).toEqual([])
      const twoGroups = [sticky('a', 0, 0), sticky('b', 220, 0), sticky('c', 440, 0), sticky('d', 1500, 0), sticky('e', 1720, 0)]
      expect(only(twoGroups, 'spacing').checks).toEqual([])
      expect(only(cleanRow, 'spacing').metrics.spacingCv).toEqual([0])
    })
  })

  describe('size consistency', () => {
    it('flags a sticky that is nearly the common size', () => {
      const result = only([...cleanRow, sticky('d', 660, 0, { w: 180, h: 190 })], 'sizeConsistency')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].ids).toEqual(['d'])
    })
    it('flags a group where every size differs', () => {
      const items = [sticky('a', 0, 0, { w: 150 }), sticky('b', 220, 0, { w: 180 }), sticky('c', 440, 0, { w: 210 })]
      expect(only(items, 'sizeConsistency').checks[0].message).toMatch(/all have different sizes/)
    })
    it('accepts equal sizes, a deliberate hero, and different kinds', () => {
      expect(only(cleanRow, 'sizeConsistency').checks).toEqual([])
      expect(only([...cleanRow, sticky('hero', 0, 300, { w: 420, h: 420 })], 'sizeConsistency').checks).toEqual([])
      const mixed = [...cleanRow, { id: 's', kind: 'shape', x: 0, y: 300, w: 120, h: 80 }]
      expect(only(mixed, 'sizeConsistency').checks).toEqual([])
    })
  })

  describe('type scale', () => {
    const body = 'This paragraph is long enough to count as body copy on the board.'
    it('flags more than four font sizes', () => {
      const sizes = [12, 14, 18, 24, 32]
      const items = sizes.map((s, i) => ({ id: `t${i}`, kind: 'text', x: 0, y: i * 100, w: 900, h: 80, text: 'Hi', fontSize: s }))
      const result = only(items, 'typeScale')
      expect(result.checks).toHaveLength(1)
      expect(result.metrics.fontSizes).toEqual(sizes)
    })
    it('flags a heading that is not larger than the body', () => {
      const items = [
        { id: 'h', kind: 'text', x: 0, y: 0, w: 600, h: 30, text: 'Findings', fontSize: 16, fontWeight: 700 },
        { id: 'p', kind: 'text', x: 0, y: 50, w: 600, h: 80, text: body, fontSize: 16 },
      ]
      const result = only(items, 'typeScale')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].message).toMatch(/Heading h/)
    })
    it('accepts a clear scale', () => {
      const items = [
        { id: 'h', kind: 'text', x: 0, y: 0, w: 600, h: 40, text: 'Findings', fontSize: 28, fontWeight: 700 },
        { id: 'p', kind: 'text', x: 0, y: 60, w: 600, h: 80, text: body, fontSize: 16 },
      ]
      expect(only(items, 'typeScale').checks).toEqual([])
    })
  })

  describe('contrast', () => {
    it('flags light text on a light fill', () => {
      const result = only([sticky('a', 0, 0, { text: 'Hi', fontSize: 16, textColor: '#cccccc', fill: '#ffffff' })], 'contrast')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0]).toMatchObject({ severity: 'error', ids: ['a'] })
    })
    it('uses the parent fill under a see-through box and the 3:1 bar for large text', () => {
      const dark = { id: 'f', kind: 'frame', x: 0, y: 0, w: 800, h: 600, fill: '#1E1E1E' }
      const small = { id: 's', kind: 'text', parent: 'f', x: 10, y: 10, w: 400, h: 40, text: 'Hi', fontSize: 14, textColor: '#767676' }
      const large = { ...small, id: 'l', y: 100, fontSize: 32 }
      const result = only([dark, small, large], 'contrast')
      expect(result.checks.map(c => c.ids[0])).toEqual(['s'])
    })
    it('accepts dark text on white, blends alpha, and skips unknown colors', () => {
      const items = [
        { id: 'a', kind: 'text', x: 0, y: 0, w: 300, h: 30, text: 'Hi', fontSize: 14, textColor: 'rgba(0,0,0,0.85)' },
        sticky('b', 400, 0, { text: 'Auto ink' }),
      ]
      const result = only(items, 'contrast')
      expect(result.checks).toEqual([])
      expect(result.metrics.contrastSkipped).toBe(1)
      expect(result.metrics.minContrast).toBeGreaterThan(10)
    })
    it('computes WCAG ratios', () => {
      expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
      expect(parseColor('#fff8')).toEqual([255, 255, 255, 0x88 / 255])
      expect(parseColor('none')).toBeNull()
    })
  })

  describe('text fit', () => {
    it('flags text that overflows its box', () => {
      const text = 'A long sentence that cannot possibly fit inside this tiny sticky note at this size'
      const result = only([sticky('a', 0, 0, { w: 160, h: 120, text, fontSize: 24 })], 'textFit')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].message).toMatch(/lines/)
    })
    it('flags a single word wider than the box', () => {
      const result = only([{ id: 't', kind: 'text', x: 0, y: 0, w: 60, h: 200, text: 'Supercalifragilistic', fontSize: 20 }], 'textFit')
      expect(result.checks[0].message).toMatch(/word is wider/)
    })
    it('accepts short text and boxes that grow', () => {
      expect(only([sticky('a', 0, 0, { text: 'Short idea', fontSize: 20 })], 'textFit').checks).toEqual([])
      const grows = { id: 't', kind: 'text', x: 0, y: 0, w: 100, h: 20, text: 'many words '.repeat(20), fontSize: 16, grows: true }
      expect(only([grows], 'textFit').checks).toEqual([])
    })
  })

  describe('slot alignment', () => {
    // Three cards in a row, each with a heading and a body text inside it.
    const card = (id, x, headingY = 16, bodyY = 56) => [
      { id, kind: 'shape', x, y: 0, w: 200, h: 160, fill: '#FFFFFF' },
      { id: `${id}-h`, kind: 'text', parent: id, x: x + 16, y: headingY, w: 168, h: 24, text: 'Title', fontSize: 18 },
      { id: `${id}-b`, kind: 'text', parent: id, x: x + 16, y: bodyY, w: 168, h: 60, text: 'Body copy', fontSize: 14 },
    ]
    it('flags a heading that sits lower than in the other members', () => {
      const items = [...card('a', 0), ...card('b', 220), ...card('c', 440, 26, 66)]
      const result = only(items, 'slotAlignment')
      expect(result.checks.map(c => c.ids)).toEqual([['c-h'], ['c-b']])
      expect(result.checks[0].message).toMatch(/Headings.*10px off/)
      expect(result.checks[1].message).toMatch(/Slot 2 \(text\)/)
    })
    it('flags a later slot when members share a structure', () => {
      const items = [...card('a', 0), ...card('b', 220), ...card('c', 440, 16, 70)]
      expect(only(items, 'slotAlignment').checks.map(c => c.ids)).toEqual([['c-b']])
    })
    it('accepts a shared template, small offsets and pairs', () => {
      expect(only([...card('a', 0), ...card('b', 220), ...card('c', 440)], 'slotAlignment').checks).toEqual([])
      expect(only([...card('a', 0), ...card('b', 220), ...card('c', 440, 19, 59)], 'slotAlignment').checks).toEqual([])
      expect(only([...card('a', 0), ...card('b', 220, 40, 80)], 'slotAlignment').checks).toEqual([])
    })
  })

  describe('orphan row', () => {
    const grid = counts => counts.flatMap((n, row) => Array.from({ length: n }, (_, i) => sticky(`r${row}c${i}`, i * 220, row * 220)))
    it('flags a last row holding one member', () => {
      const result = only(grid([3, 3, 1]), 'orphanRow')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0]).toMatchObject({ ids: ['r2c0'], severity: 'warn' })
      expect(result.checks[0].message).toMatch(/3 \+ 3 \+ 1/)
    })
    it('accepts full rows, short rows of two and uneven columns', () => {
      expect(only(grid([3, 3, 3]), 'orphanRow').checks).toEqual([])
      expect(only(grid([3, 2]), 'orphanRow').checks).toEqual([])
      expect(only(grid([5, 4, 1]), 'orphanRow').checks).toEqual([])
    })
  })

  describe('group gap', () => {
    // A frame holding two groups, each a frame with three stickies 20px apart.
    const board = (between, pad = 60) => {
      const group = (id, gx, gy) => [
        { id, kind: 'frame', parent: 'f', x: gx, y: gy, w: 380, h: 140 },
        ...[0, 1, 2].map(i => sticky(`${id}-${i}`, gx + 20 + i * 120, gy + 20, { parent: id, w: 100, h: 100 })),
      ]
      return [
        { id: 'f', kind: 'frame', x: 0, y: 0, w: 2 * pad + 760 + between, h: 2 * pad + 140 },
        ...group('g1', pad, pad),
        ...group('g2', pad + 380 + between, pad),
      ]
    }
    it('flags groups closer to each other than 1.5× the gap inside them', () => {
      const result = only(board(10), 'groupGap')
      expect(result.checks).toHaveLength(1)
      expect(result.checks[0].ids).toEqual(['g1', 'g2'])
      expect(result.checks[0].message).toMatch(/one mass: 10px between groups vs 20px/)
    })
    it('flags padding tighter than the gaps inside', () => {
      const items = [
        { id: 'f', kind: 'frame', x: 0, y: 0, w: 400, h: 120 },
        ...[0, 1, 2].map(i => sticky(`s${i}`, 10 + i * 140, 10, { parent: 'f', w: 100, h: 100 })),
      ]
      const result = only(items, 'groupGap')
      expect(result.checks.map(c => c.message)).toEqual([expect.stringMatching(/cramped at the edges: 10px padding .* 40px/)])
    })
    it('accepts groups with room between them and tiled groups', () => {
      expect(only(board(60), 'groupGap').checks).toEqual([])
      expect(only(board(0), 'groupGap').checks).toEqual([])
    })
  })

  describe('density', () => {
    const frame = { id: 'f', kind: 'frame', x: 0, y: 0, w: 300, h: 300 }
    const two = (w, h) => [frame, sticky('a', 0, 0, { parent: 'f', w, h }), sticky('b', 300 - w, 0, { parent: 'f', w, h })]
    it('warns above 0.62 and errors above 0.75', () => {
      const dense = only(two(140, 210), 'density')
      expect(dense.checks).toHaveLength(1)
      expect(dense.checks[0]).toMatchObject({ severity: 'warn', ids: ['f'] })
      expect(dense.metrics.density).toEqual([{ id: 'f', fill: 0.65 }])
      const crammed = only(two(140, 280), 'density')
      expect(crammed.checks[0]).toMatchObject({ severity: 'error' })
      expect(crammed.checks[0].message).toMatch(/crammed/)
    })
    it('skips airy containers, a full-bleed single child and the board root', () => {
      expect(only(two(100, 100), 'density').checks).toEqual([])
      expect(only([frame, sticky('img', 0, 0, { parent: 'f', w: 300, h: 300 })], 'density').checks).toEqual([])
      expect(only([sticky('a', 0, 0), sticky('b', 200, 0)], 'density').checks).toEqual([])
    })
    it('measures text by the room its lines take, not its box', () => {
      const items = [frame, { id: 't', kind: 'text', parent: 'f', x: 0, y: 0, w: 300, h: 300, text: 'Hi', fontSize: 16, grows: true }]
      expect(only(items, 'density').checks).toEqual([])
    })
    it('flags more than nine loose items, but counts a wrapped set per row and column', () => {
      // Ten loose boxes of different sizes: no set to wrap them.
      const loose = n => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, kind: 'shape', x: i * 300, y: 0, w: 60 + i * 20, h: 60 + i * 20 }))
      expect(only(loose(10), 'density').checks[0].message).toMatch(/10 loose items: too many to scan/)
      expect(only(loose(9), 'density').checks).toEqual([])
      // A 4 × 4 grid of equal stickies is wrapped already.
      const grid = Array.from({ length: 16 }, (_, i) => sticky(`g${i}`, (i % 4) * 220, Math.floor(i / 4) * 220))
      expect(only(grid, 'density').checks).toEqual([])
      // One unbroken row of ten equal stickies is not.
      const row = Array.from({ length: 10 }, (_, i) => sticky(`r${i}`, i * 220, 0))
      expect(only(row, 'density').checks[0].message).toMatch(/lines up 10 items in one run/)
    })

    it('treats a backdrop as a container, not fill, and measures density inside it', () => {
      // A frame almost covered by a quadrant backdrop that holds two stickies.
      const items = [
        { id: 'f', kind: 'frame', x: 0, y: 0, w: 1000, h: 1000 },
        { id: 'q', kind: 'shape', parent: 'f', x: 50, y: 50, w: 900, h: 900, fill: '#F5F5F5' },
        sticky('a', 100, 100, { parent: 'f' }),
        sticky('b', 320, 100, { parent: 'f' }),
      ]
      const result = only(items, 'density')
      expect(result.checks).toEqual([])
      expect(result.metrics.density).toEqual([{ id: 'q', fill: 0.1 }])
      const packed = [
        { id: 'f', kind: 'frame', x: 0, y: 0, w: 1000, h: 1000 },
        { id: 'q', kind: 'shape', parent: 'f', x: 50, y: 50, w: 440, h: 440 },
        sticky('a', 60, 60, { parent: 'f' }), sticky('b', 280, 60, { parent: 'f' }),
        sticky('c', 60, 280, { parent: 'f' }), sticky('d', 280, 280, { parent: 'f' }),
      ]
      expect(only(packed, 'density').checks.map(c => [c.ids[0], c.severity])).toEqual([['q', 'error']])
    })
  })

  it('scores with the weight table and caps each rule', () => {
    const pile = Array.from({ length: 8 }, (_, i) => sticky(`s${i}`, i * 10, 0))
    const result = lintDesign(pile, { rules: ['overlap'] })
    expect(result.metrics.findings.overlap).toBe(28)
    expect(result.metrics.penalties.overlap).toBe(DESIGN_LINT_WEIGHTS.overlap.cap)
    expect(result.score).toBe(100 - DESIGN_LINT_WEIGHTS.overlap.cap)
    const two = lintDesign([sticky('a', 0, 0), sticky('b', 150, 0)], { rules: ['overlap'] })
    expect(two.score).toBe(100 - DESIGN_LINT_WEIGHTS.overlap.each)
  })

  it('limits the lint to an area', () => {
    const items = [...cleanRow, sticky('x', 5000, 0), sticky('y', 5100, 0)]
    expect(lintDesign(items, { area: { x: -10, y: -10, w: 700, h: 260 } }).checks).toEqual([])
    expect(rulesOf(lintDesign(items))).toContain('overlap')
  })
})

describe('design lint adapters', () => {
  it('reads A6 shapes at absolute coordinates with parent frames', () => {
    const shapes = {
      f: { id: 'f', type: 'frame', parentId: null, x: 100, y: 100, w: 700, h: 300, props: { label: 'Ideas', layout: { mode: 'stack', direction: 'row', gap: 20 } } },
      n1: { id: 'n1', type: 'note', parentId: 'f', x: 120, y: 120, w: 200, h: 200, props: { content: 'One', color: 'blue', variant: 'sticky' } },
      n2: { id: 'n2', type: 'note', parentId: 'f', x: 340, y: 120, w: 200, h: 200, props: { content: 'Two' } },
      n3: { id: 'n3', type: 'note', parentId: 'f', x: 700, y: 120, w: 200, h: 200, props: { content: 'Three' } },
      t: { id: 't', type: 'text', parentId: null, x: 100, y: 40, w: 300, h: 30, props: { content: '<p>Title</p>', fontSize: 28 } },
      a: { id: 'a', type: 'arrow', parentId: 'f', x: 300, y: 200, w: 60, h: 4, props: {} },
      d: { id: 'd', type: 'draw', x: 0, y: 0, w: 10, h: 10, props: {} },
    }
    const items = fromA6Shapes(shapes)
    expect(items.map(i => i.id)).toEqual(['f', 'n1', 'n2', 'n3', 't', 'a'])
    expect(items.find(i => i.id === 'n1')).toMatchObject({ kind: 'sticky', parent: 'f', x: 120, y: 120, fill: '#7BB3D6', fontSize: 36, text: 'One' })
    expect(items.find(i => i.id === 'n2')).toMatchObject({ fill: '#F5CA49', fontSize: 14, grows: true })
    expect(items.find(i => i.id === 'f')).toMatchObject({ kind: 'frame', fill: '#ffffff', layout: { mode: 'stack' } })
    expect(items.find(i => i.id === 't')).toMatchObject({ kind: 'text', text: 'Title', textColor: 'rgba(0,0,0,0.85)' })
    expect(items.find(i => i.id === 'a').kind).toBe('connector')
    const result = lintDesign(items)
    expect(result.checks.filter(c => c.rule === 'outside').map(c => c.ids)).toEqual([['n3', 'f']])
  })

  it('keeps the A6 note palette in step with the canvas', () => {
    expect(A6_NOTE_COLORS).toEqual(NOTE_COLORS)
  })

  it('parses nested markup with rich text bodies', () => {
    const root = parseMarkup('<a x="1"><b>hi <i>there</i></b><c/></a>')
    expect(root.children[0].children.map(n => n.tag)).toEqual(['b', 'c'])
    expect(root.children[0].children[0].inner).toBe('hi <i>there</i>')
  })
})
