/**
 * Portals the floating rich-text / shape style toolbar and clamps it to the
 * canvas viewport (including beside left/right side panels).
 *
 * Measures the wrapper after paint so horizontal clamp uses the real width —
 * not an estimate that still lets CSS shrink-to-fit crush the bar.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  clampWritingToolbarPlacement,
  isWritingToolbarShapeOffscreen,
} from '../utils/writingToolbarViewport'

const DROPDOWN_PAD = 8
const DROPDOWN_GAP = 8
const DROPDOWN_TOP_GAP = 12
const DROPDOWN_MIN_H = 80
const activeWrappers = new Set()

function handleWritingToolbarEscape(event) {
  if (event.key !== 'Escape' || !activeWrappers.size) return
  if (document.querySelector('dialog[open]')) return
  for (const wrap of activeWrappers) {
    const openDropdown = wrap?.querySelector?.('.nce-rtb__dropdown')
    if (!openDropdown) continue
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    const wasFocusedInside = openDropdown.contains(document.activeElement)
    const trigger = openDropdown.parentElement?.querySelector?.(':scope > button')
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: false, cancelable: true }))
    if (wasFocusedInside) trigger?.focus?.()
    return
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', handleWritingToolbarEscape, true)
}

function getViewportRect(toolbarRoot) {
  const host = toolbarRoot?.parentElement || toolbarRoot
  const rect = host?.getBoundingClientRect?.()
  if (rect && rect.width > 0 && rect.height > 0) return rect
  if (typeof window !== 'undefined') {
    return {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
      width: window.innerWidth,
      height: window.innerHeight,
    }
  }
  return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }
}

function horizontalShift(dropdownRect, viewportRect, pad) {
  let dx = 0
  if (dropdownRect.right > viewportRect.right - pad) {
    dx = viewportRect.right - pad - dropdownRect.right
  }
  if (dropdownRect.left + dx < viewportRect.left + pad) {
    dx = viewportRect.left + pad - dropdownRect.left
  }
  return dx
}

function verticalClamp(dropdownRect, toolbarRect, viewportRect, pad) {
  if (dropdownRect.bottom > viewportRect.bottom - pad) {
    const spaceBelow = Math.max(0, viewportRect.bottom - pad - toolbarRect.bottom - DROPDOWN_GAP)
    const spaceAbove = Math.max(0, toolbarRect.top - (viewportRect.top + pad) - DROPDOWN_TOP_GAP)
    if (spaceAbove > spaceBelow) {
      const maxHeight = dropdownRect.height > spaceAbove ? Math.max(DROPDOWN_MIN_H, Math.floor(spaceAbove)) : null
      return { dy: 0, flipAbove: true, maxHeight }
    }
    const maxHeight = dropdownRect.height > spaceBelow ? Math.max(DROPDOWN_MIN_H, Math.floor(spaceBelow)) : null
    return { dy: 0, flipAbove: false, maxHeight }
  }
  if (dropdownRect.top < viewportRect.top + pad) {
    return { dy: viewportRect.top + pad - dropdownRect.top, flipAbove: false, maxHeight: null }
  }
  return { dy: 0, flipAbove: false, maxHeight: null }
}

/**
 * Compute horizontal/vertical shifts, upward flip, and maxHeight so an open
 * `.nce-rtb__dropdown` stays within `viewportRect`.
 */
export function computeDropdownClamp(dropdownRect, toolbarRect, viewportRect, pad = DROPDOWN_PAD) {
  const dx = horizontalShift(dropdownRect, viewportRect, pad)
  const { dy, flipAbove, maxHeight } = verticalClamp(dropdownRect, toolbarRect, viewportRect, pad)
  return { dx: Math.round(dx), dy: Math.round(dy), flipAbove, maxHeight }
}

function clampSingleDropdown(dropdown, toolbarEl, viewportRect) {
  dropdown.style.top = ''
  dropdown.style.bottom = ''
  dropdown.style.transform = ''
  dropdown.style.maxHeight = ''
  dropdown.style.overflowY = ''
  const dropdownRect = dropdown.getBoundingClientRect()
  if (dropdownRect.width <= 0 && dropdownRect.height <= 0) return
  const clamp = computeDropdownClamp(dropdownRect, toolbarEl.getBoundingClientRect(), viewportRect)
  if (clamp.flipAbove) {
    dropdown.style.top = 'auto'
    dropdown.style.bottom = 'calc(100% + var(--space-2))'
  }
  if (clamp.dx !== 0 || clamp.dy !== 0) {
    dropdown.style.transform = `translate(${clamp.dx}px, ${clamp.dy}px)`
  }
  if (clamp.maxHeight != null) {
    dropdown.style.maxHeight = `${clamp.maxHeight}px`
    dropdown.style.overflowY = 'auto'
  }
}

function clampToolbarDropdowns(wrapEl, toolbarRoot) {
  if (!wrapEl || !toolbarRoot) return
  const dropdowns = wrapEl.querySelectorAll('.nce-rtb__dropdown')
  if (!dropdowns.length) return
  const viewportRect = getViewportRect(toolbarRoot)
  for (const dropdown of dropdowns) clampSingleDropdown(dropdown, wrapEl, viewportRect)
}

function samePlacement(a, b) {
  return a && b && a.left === b.left && a.top === b.top && a.vw === b.vw && a.vh === b.vh
}

function defaultPointerDown(e) {
  e.stopPropagation()
  e.preventDefault()
}

export function WritingToolbarPortal({
  toolbarRoot,
  idealLeft,
  idealTop,
  shapeScreenTop,
  shapeScreenBottom,
  onPointerDown = defaultPointerDown,
  children,
}) {
  const wrapRef = useRef(null)
  const [placement, setPlacement] = useState(() =>
    clampWritingToolbarPlacement({ idealLeft, idealTop, toolbarRoot }),
  )

  useLayoutEffect(() => {
    if (!toolbarRoot) return undefined
    const el = wrapRef.current
    if (el) activeWrappers.add(el)

    const apply = () => {
      const next = clampWritingToolbarPlacement({
        idealLeft,
        idealTop,
        toolbarRoot,
        toolbarEl: wrapRef.current,
      })
      setPlacement((prev) => (samePlacement(prev, next) ? prev : next))
      clampToolbarDropdowns(wrapRef.current, toolbarRoot)
    }

    apply()

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null
    if (ro) {
      if (el) ro.observe(el)
      ro.observe(toolbarRoot)
      const parent = toolbarRoot.parentElement
      if (parent && parent !== toolbarRoot) ro.observe(parent)
    }

    const mo = el && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => clampToolbarDropdowns(wrapRef.current, toolbarRoot))
      : null
    if (mo) mo.observe(el, { childList: true, subtree: true })

    window.addEventListener('resize', apply)
    return () => {
      if (el) activeWrappers.delete(el)
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', apply)
    }
  }, [idealLeft, idealTop, toolbarRoot])

  useLayoutEffect(() => {
    clampToolbarDropdowns(wrapRef.current, toolbarRoot)
  }, [placement, toolbarRoot])

  if (!toolbarRoot) return null
  if (isWritingToolbarShapeOffscreen(shapeScreenTop, shapeScreenBottom, toolbarRoot)) {
    return null
  }

  return createPortal(
    <div
      ref={wrapRef}
      className="nce-rich-text-toolbar-wrapper"
      data-testid="nce-writing-toolbar"
      data-drag-hole="writing-toolbar"
      onPointerDown={onPointerDown}
      style={{
        left: placement.left,
        top: placement.top,
      }}
    >
      {children}
    </div>,
    toolbarRoot,
  )
}
