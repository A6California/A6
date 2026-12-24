import { describe, expect, it } from 'vitest'
import { compileChanges, handler, schema } from './changeBoard.js'

const board = () => ({
  a: { id: 'a', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'A' } },
  b: { id: 'b', type: 'note', x: 300, y: 0, w: 200, h: 200, props: { content: 'B' } },
  c: { id: 'c', type: 'note', x: 600, y: 300, w: 200, h: 200, props: { content: 'C' } },
  far: { id: 'far', type: 'document', x: 2000, y: 0, w: 400, h: 500, props: { title: 'Far' } },
  ab: { id: 'ab', type: 'arrow', x: 200, y: 100, w: 100, h: 1, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } },
  bc: { id: 'bc', type: 'arrow', x: 500, y: 100, w: 100, h: 200, props: { startBinding: { shapeId: 'b' }, endBinding: { shapeId: 'far' } } },
})

let n = 0
const newId = () => `group-${++n}`
const compile = (changes, shapes = board()) => {
  n = 0
  return compileChanges({ changes }, { shapes, newId })
}
const creates = (out) => out.operations.filter((op) => op.actionType === 'create')
const parentUpdates = (out) => out.operations.filter((op) => op.actionType === 'update' && op.params.config.parentId !== undefined)

describe('change_board group', () => {
  it('offers group and ungroup in the schema', () => {
    const op = schema.function.parameters.properties.changes.items.properties.op
    expect(op.enum).toEqual(expect.arrayContaining(['group', 'ungroup']))
    expect(schema.function.description).toMatch(/- group:/)
    expect(schema.function.description).toMatch(/- ungroup:/)
  })

  it('makes one group around the items, with a tight box, and puts each item in it', () => {
    const out = compile([{ op: 'group', ids: ['a', 'b', 'c'], label: 'Ideas' }])
    expect(out.error).toBeUndefined()
    const [create] = creates(out)
    expect(create.params).toEqual({ type: 'group', config: { id: 'group-1', x: 0, y: 0, w: 800, h: 500, label: 'Ideas' } })
    // The arrow between two members comes along; the arrow out to "far" does not.
    expect(parentUpdates(out).map((op) => op.params.id)).toEqual(['a', 'b', 'c', 'ab'])
    expect(parentUpdates(out).every((op) => op.params.config.parentId === 'group-1')).toBe(true)
    expect(out.created).toEqual([{ id: 'group-1', type: 'group', members: ['a', 'b', 'c'] }])
    expect(out.counts.group).toBe(1)
  })

  it('refuses fewer than two items, and items already together in one group', () => {
    expect(compile([{ op: 'group', ids: ['a'] }]).error).toMatch(/2 or more/)
    const grouped = { ...board(), g: { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 200 } }
    grouped.a = { ...grouped.a, parentId: 'g' }
    grouped.b = { ...grouped.b, parentId: 'g' }
    grouped.inner = { id: 'inner', type: 'group', parentId: 'g', x: 0, y: 0, w: 10, h: 10 }
    grouped.x = { ...grouped.c, id: 'x', parentId: 'inner' }
    expect(compile([{ op: 'group', ids: ['x', 'inner'] }], grouped).error).toMatch(/already together in group "g"/)
    expect(compile([{ op: 'group', ids: ['ghost', 'a'] }]).error).toMatch(/ghost/)
  })

  it('keeps the frame all members share, and goes on the board when they differ', () => {
    const framed = board()
    framed.f = { id: 'f', type: 'frame', x: -100, y: -100, w: 1200, h: 800, props: { label: 'F' } }
    framed.a = { ...framed.a, parentId: 'f' }
    framed.b = { ...framed.b, parentId: 'f' }
    const shared = creates(compile([{ op: 'group', ids: ['a', 'b'] }], framed))[0]
    expect(shared.params.config.parentId).toBe('f')
    const mixed = creates(compile([{ op: 'group', ids: ['a', 'c'] }], framed))[0]
    expect(mixed.params.config.parentId).toBeUndefined()
  })

  it('takes a whole mind-map when one of its nodes is named', () => {
    const shapes = {
      ...board(),
      r: { id: 'r', type: 'mindnode', x: 1000, y: 0, w: 168, h: 44, meta: { mindmap: { mapId: 'm', parentId: null } } },
      k: { id: 'k', type: 'mindnode', x: 1300, y: 100, w: 168, h: 44, meta: { mindmap: { mapId: 'm', parentId: 'r' } } },
    }
    const out = compile([{ op: 'group', ids: ['a', 'k'] }], shapes)
    expect(out.created[0].members).toEqual(['a', 'r', 'k'])
    expect(creates(out)[0].params.config).toMatchObject({ x: 0, y: 0, w: 1468, h: 200 })
  })

  it('nests an existing group, or makes a group inside one when all items share it', () => {
    const shapes = { ...board(), g: { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 200 } }
    shapes.a = { ...shapes.a, parentId: 'g' }
    shapes.b = { ...shapes.b, parentId: 'g' }
    shapes.c = { ...shapes.c, parentId: 'g' }
    const nested = compile([{ op: 'group', ids: ['a', 'far'] }], shapes)
    expect(nested.created[0].members).toEqual(['g', 'far'])
    const inside = compile([{ op: 'group', ids: ['a', 'b'] }], shapes)
    expect(inside.created[0].members).toEqual(['a', 'b'])
    expect(creates(inside)[0].params.config.parentId).toBe('g')
  })

  it('lets a later move in the same call target the new group by ref, moving its items with it', () => {
    const out = compile([
      { op: 'group', ids: ['a', 'b'], ref: 'pair' },
      { op: 'move', ids: ['pair'], dx: 50, dy: 0 },
      { op: 'show', ids: ['pair'], how: 'highlight' },
    ])
    expect(out.error).toBeUndefined()
    const move = out.operations.find((op) => op.params?.operation === 'move')
    expect(move.params.targets).toEqual(['group-1', 'a', 'b'])
    expect(out.views[0].ids).toEqual(['group-1'])
  })

  it('moving a grouped item moves the whole group, and says so', () => {
    const shapes = { ...board(), g: { id: 'g', type: 'group', x: 0, y: 0, w: 500, h: 200 } }
    shapes.a = { ...shapes.a, parentId: 'g' }
    shapes.b = { ...shapes.b, parentId: 'g' }
    const out = compile([{ op: 'move', ids: ['a'], dx: 10 }], shapes)
    expect(out.operations[0].params.targets).toEqual(['g', 'a', 'b'])
    expect(out.notes.join(' ')).toMatch(/whole group/)
  })

  it('fits a group around new items once they are placed', () => {
    const out = compile([
      { op: 'create', type: 'note', text: 'one', ref: 'one', x: 4000, y: 4000 },
      { op: 'create', type: 'note', text: 'two', ref: 'two', x: 4300, y: 4000 },
      { op: 'group', ids: ['one', 'two'], ref: 'g' },
    ])
    expect(out.error).toBeUndefined()
    const group = creates(out).find((op) => op.params.type === 'group')
    expect(group.params.config).toMatchObject({ x: 4000, y: 4000 })
    expect(group.params.config.w).toBeGreaterThan(300)
    expect(parentUpdates(out).map((op) => op.params.id)).toEqual(['group-1', 'group-2'])
  })
})

describe('change_board ungroup', () => {
  const grouped = () => {
    const shapes = board()
    shapes.f = { id: 'f', type: 'frame', x: -100, y: -100, w: 1200, h: 800, props: { label: 'F' } }
    shapes.g = { id: 'g', type: 'group', parentId: 'f', x: 0, y: 0, w: 500, h: 200, props: { label: 'Pair' } }
    shapes.a = { ...shapes.a, parentId: 'g' }
    shapes.b = { ...shapes.b, parentId: 'g' }
    shapes.ab = { ...shapes.ab, parentId: 'g' }
    return shapes
  }

  it('hands the items to the group\'s parent, then removes the empty group', () => {
    const out = compile([{ op: 'ungroup', ids: ['g'] }], grouped())
    expect(out.error).toBeUndefined()
    expect(out.operations.map((op) => op.params)).toEqual([
      { operation: 'style', targets: ['a', 'b', 'ab'], params: { parentId: 'f' } },
      { operation: 'delete', targets: ['g'] },
    ])
    expect(out.counts.ungroup).toBe(1)
  })

  it('reads an item inside a group as its outermost group, and refuses loose items', () => {
    const shapes = grouped()
    shapes.outer = { id: 'outer', type: 'group', x: -200, y: -200, w: 2000, h: 2000 }
    shapes.f = { ...shapes.f, parentId: 'outer' }
    // The frame stops the climb: "a" sits in g, inside frame f.
    const out = compile([{ op: 'ungroup', ids: ['a'] }], shapes)
    expect(out.operations.at(-1).params).toEqual({ operation: 'delete', targets: ['g'] })
    expect(compile([{ op: 'ungroup', ids: ['c'] }], shapes).error).toMatch(/"c" is not a group/)
  })

  it('takes apart a group made earlier in the same call, onto the board', () => {
    const out = compile([
      { op: 'group', ids: ['a', 'b'], ref: 'pair' },
      { op: 'ungroup', ids: ['pair'] },
    ])
    expect(out.error).toBeUndefined()
    const [out1, del] = out.operations.slice(-2)
    expect(out1.params).toEqual({ operation: 'style', targets: ['a', 'b', 'ab'], params: { parentId: null } })
    expect(del.params).toEqual({ operation: 'delete', targets: ['group-1'] })
  })

  it('answers with the grouped counts through the board', async () => {
    const batches = []
    const ctx = {
      getStoreState: () => ({ shapes: board() }),
      clientBridge: { applyCanvasBatch: async (batch) => { batches.push(batch); return { success: true, applied: batch.operations.length, operationResults: batch.operations.map(() => ({ success: true })) } } },
    }
    const res = await handler({ goal: 'Group', changes: [{ op: 'group', ids: ['a', 'b'], label: 'Pair' }] }, ctx)
    expect(res.confirmed).toBe(true)
    expect(res.summary).toMatch(/1 grouped/)
    expect(res.created[0]).toMatchObject({ type: 'group', members: ['a', 'b'] })
    expect(batches[0].operations[0].params.type).toBe('group')
  })
})
