import { describe, expect, it } from 'vitest'
import { resolveNamedArgs } from './resolveNames.js'

const shapes = {
  page: { id: 'page', type: 'frame', meta: { name: 'Plan' } },
  d1: { id: 'd1', type: 'frame', parentId: 'page', meta: { name: 'Day 1' } },
  d2: { id: 'd2', type: 'frame', parentId: 'page', meta: { name: 'Day 2' } },
  t1: { id: 't1', type: 'text', parentId: 'd1', props: { content: '<p>Pack rain jackets</p>' } },
  n1: { id: 'n1', type: 'note', props: { text: 'Idea' } },
  n2: { id: 'n2', type: 'note', props: { text: 'idea' } },
}

describe('resolveNamedArgs', () => {
  it('keeps ids, turns a name into its id, ignoring case and spacing', () => {
    const r = resolveNamedArgs({ id: 'd1', parentId: '  day 2 ', ids: ['Plan', 'd1'] }, shapes)
    expect(r.args).toEqual({ id: 'd1', parentId: 'd2', ids: ['page', 'd1'] })
    expect(r.renamed).toEqual([{ name: '  day 2 ', id: 'd2' }, { name: 'Plan', id: 'page' }])
  })
  it('resolves targets inside changes[]', () => {
    const r = resolveNamedArgs({ changes: [{ target: 'Day 1', fill: 'blue' }, { target: 'd2' }] }, shapes)
    expect(r.args.changes.map(c => c.target)).toEqual(['d1', 'd2'])
  })
  it('falls back to short text when no name matches', () => {
    expect(resolveNamedArgs({ id: 'Pack rain jackets' }, shapes).args.id).toBe('t1')
  })
  it('refuses a value that names several parts, with candidates', () => {
    const r = resolveNamedArgs({ id: 'Idea' }, shapes)
    expect(r.code).toBe('ambiguous_name')
    expect(r.candidates.map(c => c.id).sort()).toEqual(['n1', 'n2'])
  })
  it('a change to the words means the text, not the box named after it', () => {
    const named = { ...shapes, q: { id: 'q', type: 'frame', meta: { name: 'Quick wins' } }, h: { id: 'h', type: 'text', parentId: 'q', props: { content: 'Quick wins' } } }
    const r = resolveNamedArgs({ changes: [{ target: 'Quick wins', set: { content: 'Do first' } }, { target: 'Quick wins', set: { fill: 'yellow' } }] }, named)
    expect(r.args.changes.map(c => c.target)).toEqual(['h', 'q'])
  })
  it('resolves every item key in a change_board change', () => {
    const r = resolveNamedArgs({ changes: [
      { op: 'move', ids: ['Day 1', 'd2'], into: 'Plan' },
      { op: 'connect', from: 'Day 1', to: 'Day 2' },
      { op: 'create', type: 'note', text: 'Bring snacks', beside: 'Pack rain jackets' },
      { op: 'move', ids: ['t1'], side: 'below', anchor: 'Day 2' },
      { op: 'move', ids: ['Pack rain jackets'], into: 'board' },
      { op: 'create', type: 'note', text: 'Swim', frame: 'Day 1' },
      { op: 'create', type: 'note', text: 'Nap', inside: 'Day 2' },
    ] }, shapes)
    expect(r.args.changes).toEqual([
      { op: 'move', ids: ['d1', 'd2'], into: 'page' },
      { op: 'connect', from: 'd1', to: 'd2' },
      { op: 'create', type: 'note', text: 'Bring snacks', beside: 't1' },
      { op: 'move', ids: ['t1'], side: 'below', anchor: 'd2' },
      { op: 'move', ids: ['t1'], into: 'board' },
      { op: 'create', type: 'note', text: 'Swim', frame: 'd1' },
      { op: 'create', type: 'note', text: 'Nap', inside: 'd2' },
    ])
  })
  it('a change_board ref from the same call is the new item, not a part with that name', () => {
    const r = resolveNamedArgs({ changes: [
      { op: 'create', type: 'frame', label: 'Day 1', ref: 'Day 1' },
      { op: 'create', type: 'note', text: 'Swim', into: 'Day 1' },
      { op: 'connect', from: 'Day 1', to: 'Day 2' },
      { op: 'group', ids: ['Day 1', 'Plan'] },
      { op: 'create', type: 'note', text: 'Lunch', parentId: 'Day 1' },
    ] }, shapes)
    expect(r.args.changes[1].into).toBe('Day 1')
    expect(r.args.changes[4].parentId).toBe('Day 1')
    expect(r.args.changes[2]).toMatchObject({ from: 'Day 1', to: 'd2' })
    expect(r.args.changes[3].ids).toEqual(['Day 1', 'page'])
  })
  it('"into": "out" or "none" still means off every frame, even with a note that says so', () => {
    const named = { ...shapes, o: { id: 'o', type: 'note', props: { text: 'Out' } }, b: { id: 'b', type: 'note', props: { text: 'board' } } }
    const r = resolveNamedArgs({ changes: [{ op: 'move', ids: ['t1'], into: 'out' }, { op: 'move', ids: ['t1'], parentId: 'board' }, { op: 'move', ids: ['t1'], inside: 'None' }] }, named)
    expect(r.args.changes.map(c => c.into ?? c.parentId ?? c.inside)).toEqual(['out', 'board', 'None'])
  })
  it('a change_board update to the words means the text, not the box named after it', () => {
    const named = { ...shapes, q: { id: 'q', type: 'frame', meta: { name: 'Quick wins' } }, h: { id: 'h', type: 'text', parentId: 'q', props: { content: 'Quick wins' } } }
    const r = resolveNamedArgs({ changes: [{ op: 'update', id: 'Quick wins', text: 'Do first' }, { op: 'update', id: 'Quick wins', color: 'yellow' }] }, named)
    expect(r.args.changes.map(c => c.id)).toEqual(['h', 'q'])
  })
  it('refuses a change_board item name that fits several parts', () => {
    const r = resolveNamedArgs({ changes: [{ op: 'delete', ids: ['Idea'] }] }, shapes)
    expect(r.code).toBe('ambiguous_name')
  })
  it('passes unknown values on unchanged', () => {
    expect(resolveNamedArgs({ id: 'nope' }, shapes).args.id).toBe('nope')
  })
})
