import { describe, it, expect } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import { BOARD_WHILE_WORKING_HEADER, createBoardWhileWorking, emTouchedIds, joinRoundNotes } from './boardWhileWorking.js'

const sticky = (id, content, x, y, extra = {}) => ({ id, type: 'note', x, y, w: 200, h: 200, props: { content }, ...extra })
const frame = { id: 'f1', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: { label: 'Trip' } }
const board = (shapes, selectedIds = []) => buildBoardIndex(buildStoreState({ shapes, selectedIds }))
const base = [frame, sticky('n1', 'Budget', 2000, 0)]

describe('board while Em works', () => {
  it('reports what the user did mid-turn, under its own header', () => {
    const watch = createBoardWhileWorking({ start: board(base) })
    const note = watch.observe(board([...base, sticky('u1', 'Pack snacks', 50, 50)], ['n1']))
    expect(note).toBe([
      BOARD_WHILE_WORKING_HEADER,
      '- Added "Pack snacks" in frame "Trip"',
      '- Selected "Budget"',
    ].join('\n'))
    expect(watch.counts()).toMatchObject({ notes: 1, added: 1, selection: 1 })
  })

  it('leaves out shapes Em created, moved, edited or deleted, by id', () => {
    const watch = createBoardWhileWorking({ start: board([...base, sticky('n2', 'Hotel', 3000, 0)]) })
    watch.saw({ name: 'create_shape', arguments: { type: 'note', props: { content: 'x' } } }, { id: 'em1', success: true })
    watch.saw({ name: 'update_shape', arguments: { id: 'n1', props: { x: 2600 } } }, { confirmed: true })
    watch.saw({ name: 'execute_canvas_program', arguments: '{"goal":"tidy"}' }, { createdIds: ['em2'], deletedIds: ['n2'], updatedIds: [] })
    const live = board([
      frame,
      sticky('n1', 'Budget', 2600, 0),
      sticky('em1', 'Something Em wrote', 3000, 3000),
      sticky('em2', 'Program note', 3000, 3400),
    ])
    expect(watch.observe(live)).toBeNull()
    expect(watch.counts().notes).toBe(0)
  })

  it('leaves out a new shape carrying text Em just wrote, even under an id it never saw', () => {
    const watch = createBoardWhileWorking({ start: board(base) })
    watch.saw({ name: 'create_shape', arguments: { type: 'note', props: { content: 'Ferry at 9' } } }, { id: 'synthetic-1', confirmed: false })
    expect(watch.observe(board([...base, sticky('real-9', 'Ferry at 9', 50, 50)]))).toBeNull()
  })

  it('names a connector the user drew between labeled shapes', () => {
    const watch = createBoardWhileWorking({ start: board([...base, sticky('n2', 'Hotel', 2300, 0)]) })
    const arrow = { id: 'a1', type: 'arrow', x: 0, y: 0, props: { startBinding: { shapeId: 'n1' }, endBinding: { shapeId: 'n2' } } }
    expect(watch.observe(board([...base, sticky('n2', 'Hotel', 2300, 0), arrow]))).toBe(`${BOARD_WHILE_WORKING_HEADER}\n- Connected "Budget" → "Hotel"`)
  })

  it('reports each change once, then only what is new', () => {
    const watch = createBoardWhileWorking({ start: board(base) })
    const one = board([...base, sticky('u1', 'First', 3000, 3000)])
    expect(watch.observe(one)).toMatch(/Added "First"/)
    expect(watch.observe(one)).toBeNull()
    expect(watch.observe(board([...base, sticky('u1', 'First, edited', 3000, 3000)]))).toBe(`${BOARD_WHILE_WORKING_HEADER}\n- Rewrote "First, edited"`)
    expect(watch.counts()).toMatchObject({ notes: 2, added: 1, edited: 1 })
  })

  it('is silent without a start index or a live one', () => {
    expect(createBoardWhileWorking({ start: null }).observe(board(base))).toBeNull()
    expect(createBoardWhileWorking({ start: board(base) }).observe(null)).toBeNull()
  })

  it('collects ids from arguments and results', () => {
    expect(emTouchedIds(
      { name: 'connect_shapes', arguments: { from: 'a', to: 'b' } },
      { id: 'c', manipulatedIds: ['d'], results: [{ id: 'e' }] },
    ).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('joins round notes and drops empty ones', () => {
    expect(joinRoundNotes(null, 'B')).toBe('B')
    expect(joinRoundNotes('A', 'B')).toBe('A\n\nB')
    expect(joinRoundNotes(null, '  ')).toBeNull()
  })
})
