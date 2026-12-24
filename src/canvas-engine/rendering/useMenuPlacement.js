import { useLayoutEffect, useRef, useState } from 'react'

const EDGE_PAD = 8

/**
 * Where a menu opened at (x, y) sits so all of it is on screen.
 * A menu that would run past the bottom or right edge flips to the other side
 * of the cursor, then clamps; one taller than the window scrolls instead.
 * Pure so it can be tested without a DOM.
 *
 * @param {{x:number,y:number}} at       where the menu was asked to open (viewport px)
 * @param {{w:number,h:number}} size     the menu's measured size
 * @param {{w:number,h:number}} viewport window size
 */
export function placeMenu(at, size, viewport, pad = EDGE_PAD) {
  const maxH = Math.max(0, viewport.h - pad * 2)
  const h = Math.min(size.h, maxH)
  let left = at.x
  let top = at.y
  if (left + size.w > viewport.w - pad) left = at.x - size.w
  if (top + h > viewport.h - pad) top = at.y - h
  left = Math.max(pad, Math.min(left, viewport.w - pad - size.w))
  top = Math.max(pad, Math.min(top, viewport.h - pad - h))
  return { left, top, maxHeight: maxH }
}

/** Measure a menu's rendered outer box, keeping vertical borders in scrollHeight. */
export function measureMenuSize(el) {
  const { width, height } = el.getBoundingClientRect()
  const styles = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  const cssBorderY = styles
    ? (parseFloat(styles.borderTopWidth) || 0) + (parseFloat(styles.borderBottomWidth) || 0)
    : 0
  const domBorderY = el.offsetHeight > 0 && el.clientHeight > 0
    ? Math.max(0, el.offsetHeight - el.clientHeight)
    : 0
  const borderY = cssBorderY || domBorderY
  const scrollH = el.scrollHeight > 0 ? el.scrollHeight + borderY : 0
  return { w: width, h: Math.max(height, scrollH) }
}

function samePlacement(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return a.left === b.left && a.top === b.top && a.maxHeight === b.maxHeight
}

/**
 * Ref + style for a fixed-position menu: spread `style` on the element and set
 * `ref` on it. Measures after the first paint-less layout pass, so the menu is
 * never seen in the wrong place, and re-measures on window or menu resize.
 */
export function useMenuPlacement(x, y) {
  const ref = useRef(null)
  const [placed, setPlaced] = useState(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const measure = () => {
      const next = placeMenu({ x, y }, measureMenuSize(el), { w: window.innerWidth, h: window.innerHeight })
      setPlaced((prev) => (samePlacement(prev, next) ? prev : next))
    }
    measure()
    window.addEventListener('resize', measure)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => {
      window.removeEventListener('resize', measure)
      ro?.disconnect()
    }
  }, [x, y])

  const style = placed
    ? { left: placed.left, top: placed.top, maxHeight: placed.maxHeight, overflowY: 'auto', boxSizing: 'border-box' }
    : { left: x, top: y, visibility: 'hidden', boxSizing: 'border-box' }
  return { ref, style }
}
