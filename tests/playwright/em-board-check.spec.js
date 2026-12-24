/**
 * The untouched-items check, tested on its own.
 *
 * Every Em change in a spec runs this check (helpers/emBoard.js). These tests
 * hold the check to its rules in both directions: what it must let through,
 * and what it must catch. They need no browser.
 */
import { test, expect } from '@playwright/test'
import { expectUntouchedItemsUnchanged, touchedBy } from './helpers/emBoard.js'

const note = (id, text, x, extra = {}) => ({ id, type: 'note', x, y: 10, w: 20, h: 20, props: { content: text, color: 'yellow' }, ...extra })
const start = () => [
  { id: 'done', type: 'frame', x: 0, y: 0, w: 90, h: 90, props: { label: 'Done' } },
  note('inside', 'Inside', 10, { parentId: 'done' }),
  note('alpha', 'Alpha', 200),
  note('beta', 'Beta', 300),
  { id: 'link', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'alpha' }, endBinding: { shapeId: 'beta' }, routing: 'curved', points: [1, 2] } },
]
const board = (list) => ({ all: list, has: (id) => list.some((s) => s.id === id), shape: (id) => list.find((s) => s.id === id) })
const withChange = (id, change) => board(start().map((s) => (s.id === id ? change(s) : s)))
const check = (changes, after, made = []) => () => expectUntouchedItemsUnchanged(changes, board(start()), after, made)
const moved = (s) => ({ ...s, x: s.x + 50 })
const reworded = (s) => ({ ...s, props: { ...s.props, content: 'Changed' } })

test.describe('an item Em asked to change', () => {
  test('may change in any way', () => {
    expect(check([{ op: 'update', id: 'alpha' }], withChange('alpha', (s) => reworded(moved(s))))).not.toThrow()
  })
  test('counts as named under the older words too: target, targets, shapeId, shapeIds', () => {
    for (const key of ['target', 'shapeId']) expect(check([{ op: 'update', [key]: 'alpha' }], withChange('alpha', moved))).not.toThrow()
    for (const key of ['targets', 'shapeIds']) expect(check([{ op: 'update', [key]: ['alpha'] }], withChange('alpha', moved))).not.toThrow()
  })
})

test.describe('an item Em did not name', () => {
  test('may not move', () => {
    expect(check([{ op: 'update', id: 'alpha' }], withChange('beta', moved))).toThrow(/"Beta": x 300 → 350/)
  })
  test('may not change its words or look', () => {
    expect(check([{ op: 'update', id: 'alpha' }], withChange('beta', reworded))).toThrow(/"Beta"/)
  })
  test('may not disappear', () => {
    expect(check([{ op: 'update', id: 'alpha' }], board(start().filter((s) => s.id !== 'beta')))).toThrow(/it is gone/)
  })
})

test.describe('an item Em only pointed at', () => {
  test('a shown item may not change, whichever word asks for the show', () => {
    for (const op of ['show', 'zoom', 'focus', 'highlight', 'navigate', 'select']) {
      expect(check([{ op, ids: ['alpha'] }], withChange('alpha', moved)), op).toThrow(/"Alpha"/)
    }
  })
  test('a shown item left alone passes', () => {
    expect(check([{ op: 'show', ids: ['alpha'] }], board(start()))).not.toThrow()
  })
  test('the ends of a new arrow, and the item a new one is placed beside, may not change', () => {
    expect(check([{ op: 'connect', from: 'alpha', to: 'beta' }], withChange('beta', moved))).toThrow(/"Beta"/)
    expect(check([{ op: 'create', type: 'note', text: 'New', beside: 'alpha' }], withChange('alpha', moved))).toThrow(/"Alpha"/)
  })
})

test.describe('an item carried along', () => {
  test('a note inside a named frame may move with it', () => {
    expect(check([{ op: 'move', ids: ['done'] }], withChange('inside', moved))).not.toThrow()
  })
  test('a note inside a named frame may not change its words, look or size', () => {
    expect(check([{ op: 'move', ids: ['done'] }], withChange('inside', reworded))).toThrow(/"Inside"/)
    expect(check([{ op: 'move', ids: ['done'] }], withChange('inside', (s) => ({ ...s, w: 99 })))).toThrow(/"Inside": w 20 → 99/)
  })
  test('an arrow joined to a named item may take a new path', () => {
    expect(check([{ op: 'move', ids: ['alpha'] }], withChange('link', (s) => ({ ...s, x: 5, w: 40, props: { ...s.props, points: [9, 9] } })))).not.toThrow()
  })
  test('an arrow joined to a named item may not change its style or lose an end', () => {
    expect(check([{ op: 'move', ids: ['alpha'] }], withChange('link', (s) => ({ ...s, props: { ...s.props, routing: 'elbow' } })))).toThrow(/routing/)
    expect(check([{ op: 'move', ids: ['alpha'] }], withChange('link', (s) => ({ ...s, props: { ...s.props, endBinding: null } })))).toThrow(/endBinding/)
  })
})

test.describe('a frame that items were put into', () => {
  test('may move and grow to hold them', () => {
    expect(check([{ op: 'move', ids: ['alpha'], into: 'done' }], withChange('done', (s) => ({ ...s, w: 300, h: 300 })))).not.toThrow()
  })
  test('may not be relabelled', () => {
    expect(check([{ op: 'move', ids: ['alpha'], into: 'done' }], withChange('done', (s) => ({ ...s, props: { label: 'Other' } })))).toThrow(/"Done"/)
  })
  test('counts under the other words for it: parentId, frame, inside', () => {
    for (const key of ['parentId', 'frame', 'inside']) expect(touchedBy([{ op: 'move', ids: ['alpha'], [key]: 'done' }], start()).grown.has('done'), key).toBe(true)
  })
})

test.describe('a new item on the board', () => {
  const surprise = note('surprise', 'Surprise', 500)
  test('is fine when the change reported making it', () => {
    expect(check([{ op: 'create', type: 'note', text: 'Surprise' }], board([...start(), surprise]), ['surprise'])).not.toThrow()
  })
  test('fails when the change did not report it', () => {
    expect(check([{ op: 'update', id: 'alpha' }], board([...start(), surprise]), [])).toThrow(/a new note "Surprise"/)
  })
})
