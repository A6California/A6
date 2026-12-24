import { describe, expect, it } from 'vitest'
import { nextStickyScrollState } from '../src/hooks/useStickyAutoScroll.js'

describe('nextStickyScrollState', () => {
  it('stays pinned when content grows and a stale scroll event fires', () => {
    const prev = { pinned: true, lastScrollTop: 500 }
    // scrollHeight grew by 220px before auto-scroll ran; scrollTop did not move up.
    const next = nextStickyScrollState(prev, { scrollTop: 500, scrollHeight: 1220, clientHeight: 500 })
    expect(next.pinned).toBe(true)
    expect(next.lastScrollTop).toBe(500)
  })

  it('stays pinned when the viewport shrinks (composer/chip/task card grows)', () => {
    const prev = { pinned: true, lastScrollTop: 500 }
    const next = nextStickyScrollState(prev, { scrollTop: 500, scrollHeight: 1000, clientHeight: 380 })
    expect(next.pinned).toBe(true)
    expect(next.lastScrollTop).toBe(500)
  })

  it('stays pinned when content shrinks and the browser clamps scrollTop to the new bottom', () => {
    const prev = { pinned: true, lastScrollTop: 500 }
    const next = nextStickyScrollState(prev, { scrollTop: 420, scrollHeight: 920, clientHeight: 500 })
    expect(next.pinned).toBe(true)
    expect(next.lastScrollTop).toBe(420)
  })

  it('unpins immediately when the user scrolls up away from the bottom', () => {
    const prev = { pinned: true, lastScrollTop: 500 }
    const next = nextStickyScrollState(prev, { scrollTop: 460, scrollHeight: 1000, clientHeight: 500 })
    expect(next.pinned).toBe(false)
    expect(next.lastScrollTop).toBe(460)
  })

  it('stays unpinned while the user remains scrolled up even as new messages arrive', () => {
    const prev = { pinned: false, lastScrollTop: 200 }
    const next = nextStickyScrollState(prev, { scrollTop: 200, scrollHeight: 1400, clientHeight: 500 })
    expect(next.pinned).toBe(false)
  })

  it('re-pins when the user scrolls back down near the bottom', () => {
    const prev = { pinned: false, lastScrollTop: 200 }
    const next = nextStickyScrollState(prev, { scrollTop: 485, scrollHeight: 1000, clientHeight: 500 })
    expect(next.pinned).toBe(true)
    expect(next.lastScrollTop).toBe(485)
  })
})
