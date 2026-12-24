import { describe, it, expect } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import {
  BOARD_NOTE_HEADER,
  applyBoardNoteToUserMessage,
  describeBoardSinceLastReply,
} from './boardSinceLastReply.js'

function note(id, content, x = 0, y = 0) {
  return { id, type: 'note', x, y, props: { content } }
}

function board(shapes, selectedIds = []) {
  return buildBoardIndex(buildStoreState({ shapes, selectedIds }))
}

describe('board since last reply', () => {
  const base = [note('n1', 'Budget'), note('n2', 'Timeline', 600, 0)]

  it('says nothing when nothing changed', () => {
    const result = describeBoardSinceLastReply(board(base), board(base))
    expect(result.text).toBeNull()
    expect(result.counts).toEqual({ added: 0, connected: 0, removed: 0, edited: 0, moved: 0, selection: false, looking: false })
  })

  it('says nothing, and counts nothing, with no previous mark', () => {
    expect(describeBoardSinceLastReply(null, board(base))).toEqual({ text: null, counts: null })
  })

  it('names added notes with short excerpts', () => {
    const now = board([
      ...base,
      note('n3', 'Call the ferry office about Saturday'),
      note('n4', 'Book the Del Mare house'),
      note('n5', 'Pack the blue tent'),
    ])
    const result = describeBoardSinceLastReply(board(base), now)
    expect(result.text).toBe([
      BOARD_NOTE_HEADER,
      '- Added "Call the ferry office about Saturday", "Book the Del Mare house", "Pack the blue tent"',
    ].join('\n'))
    expect(result.counts.added).toBe(3)
  })

  it('reports edits, deletions and moves, and ignores small nudges', () => {
    const now = board([note('n1', 'Budget: $4k'), note('n9', 'Fresh', 5, 5)])
    const before = board([...base, note('n9', 'Fresh')])
    const result = describeBoardSinceLastReply(before, now)
    expect(result.text).toBe([
      BOARD_NOTE_HEADER,
      '- Rewrote "Budget: $4k"',
      '- Removed "Timeline"',
    ].join('\n'))

    const moved = describeBoardSinceLastReply(board(base), board([note('n1', 'Budget', 400, 0), base[1]]))
    expect(moved.text).toBe(`${BOARD_NOTE_HEADER}\n- Moved "Budget"`)
  })

  it('caps each line at three excerpts and keeps the whole note short', () => {
    const many = Array.from({ length: 9 }, (_, i) => note(`a${i}`, `Idea ${i} ${'x'.repeat(200)}`))
    const now = board([note('n1', 'Budget v2', 900, 900), ...many], ['a0'])
    const result = describeBoardSinceLastReply(board(base), now)
    const lines = result.text.split('\n')
    expect(lines.length).toBeLessThanOrEqual(6)
    expect(lines[1]).toMatch(/^- Added "Idea 0 x+…", "Idea 1 x+…", "Idea 2 x+…" \+6$/)
    expect(lines[1].length).toBeLessThan(400)
    expect(result.counts).toMatchObject({ added: 9, edited: 1, removed: 1, moved: 1, selection: true })
  })

  it('says how much was written and names shapes that have no text', () => {
    const journal = { id: 'j', type: 'text', x: 0, y: 0, props: { content: `hello Saturday ${'the garden needs love '.repeat(20)}` } }
    const drawing = { id: 'd', type: 'draw', x: 0, y: 0, props: {} }
    const result = describeBoardSinceLastReply(board(base), board([...base, journal, drawing]))
    expect(result.text.split('\n')[1]).toMatch(/^- Added text of ~82 words starting "hello Saturday the garden needs love .+…", a drawing$/)
  })

  it('reports a selection-only change', () => {
    const result = describeBoardSinceLastReply(board(base), board(base, ['n2']))
    expect(result.text).toBe(`${BOARD_NOTE_HEADER}\n- Selected "Timeline"`)
    const cleared = describeBoardSinceLastReply(board(base, ['n2']), board(base))
    expect(cleared.text).toBe(`${BOARD_NOTE_HEADER}\n- Selection cleared`)
  })

  it('does not report connectors that only followed their shapes', () => {
    const arrow = (x) => ({ id: 'ar', type: 'arrow', x, y: 0, props: {} })
    const result = describeBoardSinceLastReply(board([...base, arrow(0)]), board([...base, arrow(300)]))
    expect(result.text).toBeNull()
  })

  it('puts the note ahead of the user words, and leaves them alone when silent', () => {
    expect(applyBoardNoteToUserMessage('hi', null)).toBe('hi')
    expect(applyBoardNoteToUserMessage('hi', 'NOTE')).toBe('NOTE\n\nhi')
  })

  describe('where it happened', () => {
    const sticky = (id, content, x, y, extra = {}) => ({ id, type: 'note', x, y, w: 200, h: 200, props: { content }, ...extra })
    const frame = (id, label, x, y, w, h) => ({ id, type: 'frame', x, y, w, h, props: { label } })
    const arrow = (id, from, to) => ({ id, type: 'arrow', x: 0, y: 0, props: { startBinding: { shapeId: from }, endBinding: { shapeId: to } } })
    const trip = frame('f1', 'Trip', 0, 0, 1000, 800)
    const budget = sticky('b1', 'Budget', 2000, 0)

    it('says the frame once when every addition is inside it', () => {
      const before = board([trip, budget])
      const now = board([trip, budget, sticky('a1', 'Flights', 50, 50, { parentId: 'f1' }), sticky('a2', 'Hotel', 300, 50)])
      expect(describeBoardSinceLastReply(before, now).text).toBe(
        `${BOARD_NOTE_HEADER}\n- Added "Flights", "Hotel" in frame "Trip"`,
      )
    })

    it('says "near" the closest labeled shape outside frames, per item when places differ', () => {
      const before = board([trip, budget])
      const now = board([
        trip, budget,
        sticky('a1', 'Flights', 50, 50),
        sticky('a2', 'Tax receipts', 2250, 0),
        sticky('a3', 'Far away', 6000, 6000),
      ])
      expect(describeBoardSinceLastReply(before, now).text).toBe(
        `${BOARD_NOTE_HEADER}\n- Added "Flights" (in frame "Trip"), "Tax receipts" (near "Budget"), "Far away"`,
      )
    })

    it('says where edits are, and when a move crossed a frame edge', () => {
      const flights = sticky('a1', 'Flights', 2500, 0)
      const before = board([trip, budget, flights])
      const now = board([trip, sticky('b1', 'Budget: $4k', 2000, 0), sticky('a1', 'Flights', 100, 100)])
      expect(describeBoardSinceLastReply(before, now).text).toBe([
        BOARD_NOTE_HEADER,
        '- Rewrote "Budget: $4k"',
        '- Moved "Flights" into frame "Trip"',
      ].join('\n'))
      const out = describeBoardSinceLastReply(now, board([trip, sticky('b1', 'Budget: $4k', 2000, 0), sticky('a1', 'Flights', 4000, 4000)]))
      expect(out.text).toBe(`${BOARD_NOTE_HEADER}\n- Moved "Flights" out of frame "Trip"`)
    })

    it('names new connectors by the shapes they join', () => {
      const before = board([trip, budget, sticky('a1', 'Flights', 50, 50)])
      const now = board([trip, budget, sticky('a1', 'Flights', 50, 50), arrow('ar1', 'a1', 'b1'), arrow('ar2', 'nope', 'b1')])
      const result = describeBoardSinceLastReply(before, now)
      expect(result.text).toBe([
        BOARD_NOTE_HEADER,
        '- Added an arrow',
        '- Connected "Flights" → "Budget"',
      ].join('\n'))
      expect(result.counts).toMatchObject({ added: 1, connected: 1 })
    })

    it('keeps working against an old mark with no geometry', () => {
      const oldMark = {
        shapes: {
          f1: { type: 'frame', x: 0, y: 0, label: 'Trip', words: 1, contentHash: board([trip]).shapes.f1.contentHash },
          a1: { type: 'note', x: 3000, y: 3000, label: 'Flights', words: 1, contentHash: board([sticky('a1', 'Flights', 0, 0)]).shapes.a1.contentHash },
        },
        selectedIds: [],
      }
      const now = board([trip, sticky('a1', 'Flights', 100, 100), sticky('a2', 'Hotel', 300, 100)])
      expect(describeBoardSinceLastReply(oldMark, now).text).toBe([
        BOARD_NOTE_HEADER,
        '- Added "Hotel" in frame "Trip"',
        '- Moved "Flights" in frame "Trip"',
      ].join('\n'))
    })

    it('keeps each line short however long the names are', () => {
      const long = 'A very long frame title that goes on and on about the trip plan'
      const before = board([frame('f1', long, 0, 0, 1000, 800)])
      const now = board([
        frame('f1', long, 0, 0, 1000, 800),
        ...Array.from({ length: 6 }, (_, i) => sticky(`a${i}`, `${'word '.repeat(22)}${i}`, 20 + i * 10, 20)),
      ])
      const line = describeBoardSinceLastReply(before, now).text.split('\n')[1]
      expect(line).toMatch(/ \+3 in frame "A very long frame title that goes on an…"$/)
      expect(line.length).toBeLessThan(450)
    })
  })

  describe('where the user is looking', () => {
    const sticky = (id, content, x, y) => ({ id, type: 'note', x, y, w: 200, h: 200, props: { content } })
    const shapes = [
      sticky('t', 'Timeline', 900, 900),
      sticky('q', 'Q3 plan', 1200, 900),
      sticky('z', 'Far corner', 5000, 5000),
      { id: 'f', type: 'frame', x: 3000, y: 0, w: 1200, h: 900, props: { label: 'Trip' } },
    ]

    it('names the labeled shapes nearest the middle of the view', () => {
      const result = describeBoardSinceLastReply(board(shapes), board(shapes), { viewport: { x: 600, y: 600, width: 1000, height: 800 } })
      expect(result.text).toBe(`${BOARD_NOTE_HEADER}\n- Looking at: the area around "Timeline", "Q3 plan"`)
      expect(result.counts.looking).toBe(true)
    })

    it('says the frame when one fills the view', () => {
      const result = describeBoardSinceLastReply(null, board(shapes), { viewport: { x: 3100, y: 50, width: 900, height: 700 } })
      expect(result).toEqual({ text: `${BOARD_NOTE_HEADER}\n- Looking at: inside frame "Trip"`, counts: null })
    })

    it('says nothing when the whole board is in view, or nothing labeled is', () => {
      expect(describeBoardSinceLastReply(board(shapes), board(shapes), { viewport: { x: -100, y: -100, width: 6000, height: 6000 } }).text).toBeNull()
      expect(describeBoardSinceLastReply(board(shapes), board(shapes), { viewport: { x: 2000, y: 2500, width: 400, height: 400 } }).text).toBeNull()
      expect(describeBoardSinceLastReply(board(shapes), board(shapes), { viewport: null }).text).toBeNull()
    })
  })
})
