import * as React from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import PropTypes from 'prop-types'

let suppressedFocus = null

function isFocusVisible(element) {
  if (!element || typeof element.matches !== 'function') return false
  try {
    return element.matches(':focus-visible')
  } catch {
    return false
  }
}

function isSuppressedFocus(element) {
  if (!suppressedFocus || !element) return false
  if (Date.now() > suppressedFocus.until) {
    suppressedFocus = null
    return false
  }
  return suppressedFocus.element === element || Boolean(element.contains?.(suppressedFocus.element))
}

function clearSuppressedFocus(element) {
  if (suppressedFocus && (suppressedFocus.element === element || element?.contains?.(suppressedFocus.element))) {
    suppressedFocus = null
  }
}

/**
 * Restore focus to an element (for example after closing a modal) without
 * scrolling the page or popping any attached Radix Tooltip open.
 */
export function restoreFocusWithoutTooltip(element) {
  if (!element?.isConnected || typeof element.focus !== 'function') return
  suppressedFocus = { element, until: Date.now() + 250 }
  element.focus({ preventScroll: true })
}

/**
 * A reusable tooltip component based on Radix UI.
 * Matches A6 tooltip specs.
 */
export const Tooltip = ({
  children,
  content,
  shortcut,
  side = 'top',
  align = 'center',
  sideOffset = 5,
  className = '',
  ...props
}) => {
  if (!content) return children

  const handleTriggerFocus = (event) => {
    const target = event.currentTarget
    if (isSuppressedFocus(target) || !isFocusVisible(target)) {
      event.preventDefault()
    }
  }
  const handleTriggerBlur = (event) => {
    clearSuppressedFocus(event.currentTarget)
  }

  return (
    <TooltipPrimitive.Root delayDuration={400}>
      <TooltipPrimitive.Trigger asChild onFocus={handleTriggerFocus} onBlur={handleTriggerBlur}>
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          className={`hx-tooltip-content ${className}`}
          {...props}
        >
          <div className="hx-tooltip-inner">
            <span className="hx-tooltip-label">{content}</span>
            {shortcut && <span className="hx-tooltip-shortcut">{shortcut}</span>}
          </div>
          <TooltipPrimitive.Arrow className="hx-tooltip-arrow" width={10} height={5} />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

Tooltip.propTypes = {
  children: PropTypes.node.isRequired,
  content: PropTypes.node,
  shortcut: PropTypes.string,
  side: PropTypes.oneOf(['top', 'right', 'bottom', 'left']),
  align: PropTypes.oneOf(['start', 'center', 'end']),
  sideOffset: PropTypes.number,
  className: PropTypes.string,
}

export default Tooltip

