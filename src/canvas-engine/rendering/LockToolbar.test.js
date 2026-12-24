import { describe, expect, it } from 'vitest'
import { lockPill, lockPillPlace } from './LockToolbar.jsx'
import { lockBadges, memberOutlines } from './SelectionLayer.jsx'

const item = (id, locked, more = {}) => ({ id, type: 'note', x: 0, y: 100, w: 200, h: 100, locked, ...more })
const HOME = { x: 0, y: 0, z: 1 }
const badgesFor = (shapes, camera = HOME) => lockBadges(memberOutlines(shapes, camera, 1000, 800), shapes)

describe('lockPill', () => {
  it.each([
    ['nothing selected', [], null],
    ['nothing locked', [item('a', false)], null],
    ['one locked', [item('a', true)], { lockedIds: ['a'], label: 'Unlock', count: null }],
    ['all locked', [item('a', true), item('b', true)], { lockedIds: ['a', 'b'], label: 'Unlock 2 items', count: null }],
    ['one of two', [item('a', false), item('b', true)], { lockedIds: ['b'], label: 'Unlock 1 locked item', count: 1 }],
    ['two of three', [item('a', true), item('b', false), item('c', true)], { lockedIds: ['a', 'c'], label: 'Unlock 2 locked items', count: 2 }],
  ])('%s', (_, shapes, expected) => expect(lockPill(shapes)).toEqual(expected))
})

describe('lockPillPlace', () => {
  it('sits where the format toolbar of a sticky sits, at any zoom', () => {
    expect(lockPillPlace([item('a', true)], { x: 10, y: 20, z: 2 })).toEqual({
      idealLeft: 220, idealTop: 240 - 24 - 44, shapeScreenTop: 240, shapeScreenBottom: 440,
    })
  })

  it('is centred over the whole selection and clears a frame name', () => {
    const place = lockPillPlace([item('a', true), item('f', true, { type: 'frame', x: 400, y: 300 })], HOME)
    expect(place).toEqual({ idealLeft: 300, idealTop: 100 - 26 - 44, shapeScreenTop: 100, shapeScreenBottom: 400 })
  })
})

describe('lockBadges', () => {
  it('marks only the locked members of a mixed selection, inside the top-right corner', () => {
    expect(badgesFor([item('a', true), item('b', false)])).toEqual([{ id: 'a', x: 186, y: 114 }])
  })

  it('is empty when all or none are locked', () => {
    expect(badgesFor([item('a', true), item('b', true)])).toEqual([])
    expect(badgesFor([item('a', false), item('b', false)])).toEqual([])
  })

  it('follows a turned item to its corner', () => {
    const [badge] = badgesFor([item('a', true, { rotation: 90 }), item('b', false)])
    expect(badge.x).toBeCloseTo(136)
    expect(badge.y).toBeCloseTo(236)
  })

  it('leaves out an item too small on screen to hold it', () => {
    expect(badgesFor([item('a', true), item('b', false)], { x: 0, y: 0, z: 0.2 })).toEqual([])
  })
})
