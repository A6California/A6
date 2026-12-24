/**
 * Wraps scrollable document body: hides native scrollbar and shows a fixed-position
 * rail + thumb whenever content overflows (reliable on macOS overlay scrollbars).
 */
import { useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react'
import './DocumentScrollChrome.css'

const THUMB_MIN_H = 28
const WHEEL_LINE_HEIGHT_PX = 16

function clamp(n, lo, hi) {
  return Math.min(Math.max(n, lo), hi)
}

/** Normalize WheelEvent deltaY across pixel, line, and page modes. */
function normalizeWheelDeltaY(event, clientHeight) {
  const raw = Number(event?.deltaY) || 0
  if (event?.deltaMode === 1) return raw * WHEEL_LINE_HEIGHT_PX
  if (event?.deltaMode === 2) return raw * (clientHeight || 400)
  return raw
}

function getScreenScale(el, clientHeight) {
  const raw = clientHeight > 0 ? el.getBoundingClientRect().height / clientHeight : 1
  return Number.isFinite(raw) && raw > 0 ? raw : 1
}

/** Vertical inset of the rail (must match --doc-scroll-rail-inset-y on .document-scroll-chrome) */
function getRailInsetYPx(scrollEl) {
  const wrap = scrollEl?.parentElement
  if (!wrap) return 14
  const raw = getComputedStyle(wrap).getPropertyValue('--doc-scroll-rail-inset-y').trim()
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : 14
}

function computeThumbGeometry(el) {
  const sh = el.scrollHeight
  const ch = el.clientHeight
  const scrollRoom = sh - ch
  const insetY = getRailInsetYPx(el)
  const railH = Math.max(0, ch - 2 * insetY)
  const thumbH = sh > 0 ? Math.max(THUMB_MIN_H, (ch / sh) * railH) : THUMB_MIN_H
  const thumbTravel = Math.max(1, railH - thumbH)
  return { sh, ch, scrollRoom, insetY, railH, thumbH, thumbTravel }
}

export function DocumentScrollChrome({
  children,
  scrollClassName = '',
  wrapClassName = '',
  wrapStyle,
  scrollStyle,
  /** Merged onto the scrollable div (e.g. onClick / onPointerDown for padded hit area) */
  scrollProps = {},
}) {
  const scrollRef = useRef(null)
  const railRef = useRef(null)
  const thumbRef = useRef(null)
  const [rail, setRail] = useState({ show: false, thumbH: 32, thumbTop: 0 })

  const forwardWheelToScroll = useCallback((e) => {
    const el = scrollRef.current
    if (!el) return
    const dy = normalizeWheelDeltaY(e, el.clientHeight)
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    el.scrollTop = clamp(el.scrollTop + dy, 0, maxScroll)
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const measure = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { sh, ch, scrollRoom, thumbH, thumbTravel } = computeThumbGeometry(el)
    if (sh <= ch + 2) {
      setRail((r) => (r.show ? { show: false, thumbH: 32, thumbTop: 0 } : r))
      return
    }
    const thumbTop = scrollRoom > 0 ? (el.scrollTop / scrollRoom) * thumbTravel : 0
    setRail({ show: true, thumbH, thumbTop: clamp(thumbTop, 0, thumbTravel) })
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    measure()
    const onScroll = () => measure()
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    const mo = new MutationObserver(() => {
      requestAnimationFrame(measure)
    })
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
      mo.disconnect()
    }
  }, [measure])

  const onThumbPointerDown = useCallback(
    (e) => {
      if (e.button !== 0) return
      const el = scrollRef.current
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      const startY = e.clientY
      const startScroll = el.scrollTop
      const { ch, scrollRoom, thumbTravel } = computeThumbGeometry(el)
      if (scrollRoom <= 0) return
      const screenScale = getScreenScale(el, ch)

      const onMove = (ev) => {
        const dy = (ev.clientY - startY) / screenScale
        el.scrollTop = clamp(startScroll + (dy / thumbTravel) * scrollRoom, 0, scrollRoom)
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }
      window.addEventListener('pointermove', onMove, { passive: true })
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    []
  )

  const onRailPointerDown = useCallback(
    (e) => {
      if (e.button !== 0 || e.target !== railRef.current) return
      e.stopPropagation()
      const el = scrollRef.current
      const railEl = railRef.current
      if (!el || !railEl) return
      const { ch, scrollRoom, thumbH, thumbTravel } = computeThumbGeometry(el)
      if (scrollRoom <= 0) return
      const rect = railEl.getBoundingClientRect()
      const screenScale = getScreenScale(el, ch)
      const y = (e.clientY - rect.top) / screenScale
      const thumbTop = (el.scrollTop / scrollRoom) * thumbTravel
      const thumbBottom = thumbTop + thumbH
      if (y >= thumbTop && y <= thumbBottom) return
      const jump = y < thumbTop ? -ch * 0.85 : ch * 0.85
      el.scrollTop = clamp(el.scrollTop + jump, 0, scrollRoom)
      requestAnimationFrame(measure)
    },
    [measure]
  )

  // Native bubble listeners on thumb/rail run at the target before ancestors.
  // DocumentShape (and similar) attach a native pointerdown on the outer
  // container that stopPropagation()s while editing — that runs before React's
  // delegated handlers reach the root, so React onPointerDown on the rail never
  // fired. Attach the same handlers natively here so scrollbar UX works in edit mode.
  useLayoutEffect(() => {
    const thumb = thumbRef.current
    if (!thumb || !rail.show) return
    const fn = (e) => {
      onThumbPointerDown(e)
    }
    thumb.addEventListener('pointerdown', fn)
    return () => thumb.removeEventListener('pointerdown', fn)
  }, [rail.show, onThumbPointerDown])

  useLayoutEffect(() => {
    const railEl = railRef.current
    if (!railEl || !rail.show) return
    const fn = (e) => {
      onRailPointerDown(e)
    }
    railEl.addEventListener('pointerdown', fn)
    return () => railEl.removeEventListener('pointerdown', fn)
  }, [rail.show, onRailPointerDown])

  // Native non-passive wheel listeners so preventDefault() blocks browser/canvas scroll.
  useLayoutEffect(() => {
    if (!rail.show) return
    const railEl = railRef.current
    const thumbEl = thumbRef.current
    if (railEl) railEl.addEventListener('wheel', forwardWheelToScroll, { passive: false })
    if (thumbEl) thumbEl.addEventListener('wheel', forwardWheelToScroll, { passive: false })
    return () => {
      if (railEl) railEl.removeEventListener('wheel', forwardWheelToScroll)
      if (thumbEl) thumbEl.removeEventListener('wheel', forwardWheelToScroll)
    }
  }, [rail.show, forwardWheelToScroll])

  return (
    <div className={`document-scroll-chrome ${wrapClassName}`.trim()} style={wrapStyle}>
      <div
        ref={scrollRef}
        className={`document-scroll-chrome__scroll ${scrollClassName}`.trim()}
        style={scrollStyle}
        {...scrollProps}
      >
        {children}
      </div>
      {rail.show && (
        <div
          ref={railRef}
          className="document-scroll-chrome__rail"
        >
          <div
            ref={thumbRef}
            className="document-scroll-chrome__thumb"
            style={{ height: rail.thumbH, top: rail.thumbTop }}
          />
        </div>
      )}
    </div>
  )
}
