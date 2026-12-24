import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

const UNPIN_SCROLL_DELTA_PX = 2
const AT_BOTTOM_SLOP_PX = 8
const REPIN_NEAR_BOTTOM_PX = 32

/**
 * Pure transition for sticky bottom auto-scroll on a `scroll` event.
 * - Never unpins when content grows or the viewport shrinks (scrollTop did not decrease).
 * - Unpins immediately when the user scrolls up away from the bottom.
 * - Re-pins when the user scrolls back near the bottom.
 */
export function nextStickyScrollState(
  { pinned, lastScrollTop },
  { scrollTop, scrollHeight, clientHeight },
) {
  const distanceFromBottom = Math.max(0, scrollHeight - scrollTop - clientHeight)
  const scrolledUp = scrollTop < lastScrollTop - UNPIN_SCROLL_DELTA_PX
  let nextPinned = pinned

  if (scrolledUp && distanceFromBottom > AT_BOTTOM_SLOP_PX) {
    nextPinned = false
  } else if (!scrolledUp && distanceFromBottom <= REPIN_NEAR_BOTTOM_PX) {
    nextPinned = true
  }

  return { pinned: nextPinned, lastScrollTop: scrollTop }
}

function snapToBottom(el, stateRef) {
  if (!el) return
  el.scrollTop = el.scrollHeight
  stateRef.current.lastScrollTop = el.scrollTop
}

/**
 * Keeps a chat scroller pinned to its bottom through streaming growth, composer
 * height changes, sidebar resizes, and thread switches — while immediately
 * yielding when the user scrolls up to read earlier messages.
 */
export function useStickyAutoScroll(scroller, contentRef, { open, thread, messages, approval }) {
  const stateRef = useRef({ pinned: true, lastScrollTop: 0 })
  const rafRef = useRef(null)

  const scheduleSnap = useCallback(() => {
    const el = scroller.current
    if (!el || !stateRef.current.pinned) return
    snapToBottom(el, stateRef)
    if (rafRef.current != null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      if (stateRef.current.pinned) snapToBottom(scroller.current, stateRef)
    })
  }, [scroller])

  useEffect(() => {
    if (!open) return undefined
    const el = scroller.current
    if (!el) return undefined
    stateRef.current = { pinned: true, lastScrollTop: el.scrollTop }
    snapToBottom(el, stateRef)

    const onScroll = () => {
      stateRef.current = nextStickyScrollState(stateRef.current, el)
    }
    el.addEventListener('scroll', onScroll, { passive: true })

    let ro = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (stateRef.current.pinned) scheduleSnap()
      })
      ro.observe(el)
      if (contentRef?.current) ro.observe(contentRef.current)
    }

    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [open, scroller, contentRef, scheduleSnap])

  useLayoutEffect(() => {
    stateRef.current.pinned = true
    if (open) scheduleSnap()
  }, [thread, open, scheduleSnap])

  useLayoutEffect(() => {
    if (!open || !stateRef.current.pinned) return
    scheduleSnap()
  }, [messages, open, approval, scheduleSnap])

  return useCallback(() => {
    stateRef.current.pinned = true
    scheduleSnap()
  }, [scheduleSnap])
}
