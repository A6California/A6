import { describe, expect, it } from 'vitest'
import {
  anchorPin,
  isPinId,
  newPinId,
  normalizePin,
  parsePinThreadSurfaceId,
  pinHasUnread,
  pinIdFromThread,
  pinPosition,
  pinThreadId,
  pinThreadSurfaceId,
  settlePins,
  upsertPin,
} from '../shared/commentPins.js'

const note = { id: 'n1', type: 'note', x: 100, y: 200, w: 200, h: 120, props: { content: 'Budget' } }

describe('comment pin anchoring', () => {
  it('on a shape: keeps the shape id and the offset, and follows the shape when it moves', () => {
    const anchor = anchorPin({ x: 150.4, y: 260.6 }, note)
    expect(anchor).toEqual({ shapeId: 'n1', dx: 50, dy: 61, x: 150, y: 261 })
    const pin = normalizePin({ id: 'pin1abc', ...anchor })
    expect(pinPosition(pin, { n1: note })).toEqual({ x: 150, y: 261, anchored: 'shape', live: true })
    const moved = { ...note, x: 400, y: -40 }
    expect(pinPosition(pin, { n1: moved })).toEqual({ x: 450, y: 21, anchored: 'shape', live: true })
  })

  it('on empty board: the point itself', () => {
    const pin = normalizePin({ id: 'pin2abc', ...anchorPin({ x: -30, y: 12 }) })
    expect(pin.shapeId).toBeNull()
    expect(pinPosition(pin, { n1: note })).toEqual({ x: -30, y: 12, anchored: 'point', live: false })
  })

  it('shape deleted: the pin stays at its last settled position', () => {
    const pin = normalizePin({ id: 'pin3abc', ...anchorPin({ x: 150, y: 260 }, note) })
    const moved = { ...note, x: 600, y: 600 }
    const settled = settlePins([pin], { n1: moved })
    expect(settled).toHaveLength(1)
    expect(settled[0]).toMatchObject({ x: 650, y: 660, shapeId: 'n1' })
    // Nothing to settle once the stored spot matches.
    expect(settlePins(settled, { n1: moved })).toEqual([])
    // The shape is gone: the pin reads its last spot.
    expect(pinPosition(settled[0], {})).toEqual({ x: 650, y: 660, anchored: 'point', live: false })
  })
})

describe('comment pin threads', () => {
  it('names the thread and its own conversation surface next to the board', () => {
    expect(pinThreadId('k3x9abcd')).toBe('pin:k3x9abcd')
    expect(pinIdFromThread('pin:k3x9abcd')).toBe('k3x9abcd')
    expect(pinIdFromThread('pin:../etc')).toBeNull()
    expect(pinIdFromThread('board')).toBeNull()
    expect(pinThreadSurfaceId('home', 'k3x9abcd')).toBe('home.pin-k3x9abcd')
    expect(pinThreadSurfaceId('daily-2026-09-29', 'k3x9abcd')).toBe('daily-2026-09-29.pin-k3x9abcd')
    expect(parsePinThreadSurfaceId('project-trip.pin-k3x9abcd')).toEqual({ boardId: 'project-trip', pinId: 'k3x9abcd' })
    expect(parsePinThreadSurfaceId('home')).toBeNull()
    // A bad pin id never makes a new surface: it falls back to the board.
    expect(pinThreadSurfaceId('home', 'a/b')).toBe('home')
  })

  it('makes ids that pass its own check', () => {
    for (let i = 0; i < 20; i += 1) expect(isPinId(newPinId())).toBe(true)
  })
})

describe('comment pin records', () => {
  it('upsert: the newer write wins, new pins go last', () => {
    const a = normalizePin({ id: 'pinaaaa', text: 'first', updatedAt: '2026-09-29T10:00:00.000Z' })
    const b = normalizePin({ id: 'pinbbbb', text: 'second', updatedAt: '2026-09-29T10:00:00.000Z' })
    let list = upsertPin(upsertPin([], a), b)
    expect(list.map((p) => p.id)).toEqual(['pinaaaa', 'pinbbbb'])
    list = upsertPin(list, { ...a, resolved: true, updatedAt: '2026-09-29T09:00:00.000Z' })
    expect(list[0].resolved).toBe(false)
    list = upsertPin(list, { ...a, resolved: true, updatedAt: '2026-09-29T11:00:00.000Z' })
    expect(list[0].resolved).toBe(true)
    expect(upsertPin(list, { id: 'x' })).toBe(list)
  })

  it('unread when Em replied after the user last opened the thread', () => {
    expect(pinHasUnread({ repliedAt: null })).toBe(false)
    expect(pinHasUnread({ repliedAt: '2026-09-29T10:00:01Z', readAt: '2026-09-29T10:00:00Z' })).toBe(true)
    expect(pinHasUnread({ repliedAt: '2026-09-29T10:00:01Z', readAt: '2026-09-29T10:00:01Z' })).toBe(false)
  })
})
