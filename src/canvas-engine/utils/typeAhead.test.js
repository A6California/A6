import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import {
  armTypeAhead, holdTypeAhead, takeTypeAhead, typeAheadOpenFor, printableKey, shouldHoldTypeAhead,
  TYPE_AHEAD_WINDOW_MS,
} from './typeAhead.js'

describe('type-ahead for a shape that just opened', () => {
  beforeEach(() => { vi.useFakeTimers(); armTypeAhead(null) })
  afterEach(() => vi.useRealTimers())

  it('holds letters for the shape that opened and hands them over once', () => {
    armTypeAhead('a')
    expect(holdTypeAhead('a', 'S')).toBe(true)
    expect(holdTypeAhead('a', 'n')).toBe(true)
    expect(takeTypeAhead('a')).toBe('Sn')
    expect(takeTypeAhead('a')).toBe('')
  })

  it('holds nothing for another shape or when nothing opened', () => {
    expect(holdTypeAhead('a', 'x')).toBe(false)
    armTypeAhead('a')
    expect(holdTypeAhead('b', 'x')).toBe(false)
    expect(takeTypeAhead('b')).toBe('')
  })

  it('stops holding after the window, so shortcuts work again', () => {
    armTypeAhead('a')
    vi.advanceTimersByTime(TYPE_AHEAD_WINDOW_MS + 1)
    expect(typeAheadOpenFor('a')).toBe(false)
    expect(holdTypeAhead('a', 'x')).toBe(false)
  })

  it('opening another shape drops letters held for the last one', () => {
    armTypeAhead('a')
    holdTypeAhead('a', 'x')
    armTypeAhead('b')
    expect(takeTypeAhead('a')).toBe('')
    expect(takeTypeAhead('b')).toBe('')
  })

  it('only plain printable keys count', () => {
    expect(printableKey({ key: 'a' })).toBe('a')
    expect(printableKey({ key: 'S', shiftKey: true })).toBe('S')
    expect(printableKey({ key: 'a', metaKey: true })).toBe('')
    expect(printableKey({ key: 'a', ctrlKey: true })).toBe('')
    expect(printableKey({ key: 'a', altKey: true })).toBe('')
    expect(printableKey({ key: 'Enter' })).toBe('')
    expect(printableKey({ key: 'Tab' })).toBe('')
  })

  it('holds while focus is nowhere or on the field just left, not in a new field', () => {
    const leaving = { name: 'old editor' }
    const other = { name: 'new editor' }
    const originalDocument = globalThis.document
    globalThis.document = { activeElement: leaving }
    try {
      armTypeAhead('a')
      const typing = () => true
      expect(shouldHoldTypeAhead('a', leaving, typing)).toBe(true)
      expect(shouldHoldTypeAhead('a', null, () => false)).toBe(true)
      expect(shouldHoldTypeAhead('a', other, typing)).toBe(false)
    } finally {
      globalThis.document = originalDocument
    }
  })
})
