/**
 * Compact anchored tool-group menu for split bottom-bar buttons
 * (Pointer / Hand / Comment and Card / Sticky / Document).
 */
import { useCallback, useEffect, useRef } from 'react'

const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function isFocusableElement(el) {
  if (!el || !el.isConnected || el === document.body) return false
  if (el.matches?.(FOCUSABLE_SELECTOR)) return true
  return Number.isInteger(el.tabIndex) && el.tabIndex >= 0
}

export function resolveRestoreFocusTarget(anchorEl, previousEl) {
  if (isFocusableElement(anchorEl)) return anchorEl
  if (anchorEl && isFocusableElement(previousEl) && anchorEl.contains?.(previousEl)) return previousEl
  const anchorButton = anchorEl?.querySelector?.('button:not([disabled])')
  if (isFocusableElement(anchorButton)) return anchorButton
  if (isFocusableElement(previousEl)) return previousEl
  return null
}

function nextMenuFocusIndex(key, pos, len) {
  if (key === 'Home') return 0
  if (key === 'End') return len - 1
  if (key === 'ArrowDown') return pos < 0 ? 0 : (pos + 1) % len
  if (key === 'ArrowUp') return pos < 0 ? len - 1 : (pos - 1 + len) % len
  return -1
}

function focusedToolId(popEl) {
  const activeItem = document.activeElement?.closest?.('[role="menuitemradio"]')
  if (!activeItem || !popEl?.contains?.(activeItem)) return null
  return activeItem.dataset?.toolId || null
}

function handleMenuNavigationKey(e, popEl) {
  const items = [...(popEl?.querySelectorAll('[role="menuitemradio"]') || [])]
  if (!items.length) return
  const next = nextMenuFocusIndex(e.key, items.indexOf(document.activeElement), items.length)
  if (next < 0) return
  e.preventDefault()
  items[next]?.focus()
}

function handleMenuKeyDown(e, popEl, { onPick, onClose, restoreFocus }) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    restoreFocus()
    onClose?.()
    return
  }
  if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
    const pickedId = focusedToolId(popEl)
    if (pickedId) {
      e.preventDefault()
      e.stopPropagation()
      restoreFocus()
      onPick(pickedId)
    }
    return
  }
  handleMenuNavigationKey(e, popEl)
}

function readInitialReturnFocus(popEl) {
  const prev = document.activeElement
  if (prev && prev !== document.body && !popEl?.contains?.(prev)) return prev
  return null
}

function focusInitialMenuItem(popEl) {
  const target =
    popEl?.querySelector('[role="menuitemradio"][aria-checked="true"]') ??
    popEl?.querySelector('[role="menuitemradio"]')
  target?.focus?.({ preventScroll: true })
}

export function PointerToolMenu({
  tools,
  activeId,
  anchorRef,
  onPick,
  onClose,
  ariaLabel = 'Cursor tools',
  testIdPrefix = 'native-toolbar-pointer-menu',
}) {
  const popRef = useRef(null)
  const returnFocusRef = useRef(null)

  const restoreFocus = useCallback(() => {
    resolveRestoreFocusTarget(anchorRef?.current, returnFocusRef.current)?.focus?.({ preventScroll: true })
  }, [anchorRef])

  useEffect(() => {
    const handler = (e) => {
      if (popRef.current?.contains(e.target)) return
      if (anchorRef?.current?.contains(e.target)) return
      onClose()
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [onClose, anchorRef])

  useEffect(() => {
    const prev = readInitialReturnFocus(popRef.current)
    if (prev) returnFocusRef.current = prev
    focusInitialMenuItem(popRef.current)
  }, [])

  useEffect(() => {
    const onWindowKeyDown = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation?.()
      restoreFocus()
      onClose?.()
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [onClose, restoreFocus])

  const onKeyDown = (e) => handleMenuKeyDown(e, popRef.current, { onPick, onClose, restoreFocus })

  return (
    <div
      ref={popRef}
      className="nce-toolbar-popover nce-tool-menu"
      data-testid={testIdPrefix}
      role="menu"
      aria-label={ariaLabel}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {tools.map(({ id, icon: Icon, label, shortcut }) => {
        const checked = id === activeId
        return (
          <button
            key={id}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            data-tool-id={id}
            data-testid={`${testIdPrefix}-${id}`}
            className={`nce-tool-menu__opt${checked ? ' nce-tool-menu__opt--active' : ''}`}
            onClick={(e) => {
              if (e.detail === 0) restoreFocus()
              onPick(id)
            }}
          >
            <span className="nce-tool-menu__label">
              <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </span>
            {shortcut && <span className="nce-tool-menu__kbd">{shortcut}</span>}
          </button>
        )
      })}
    </div>
  )
}
