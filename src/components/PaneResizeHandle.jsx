import { useEffect, useRef, useState } from 'react'

export function clampPaneWidth(next, { min, max }) {
  return Math.max(min, Math.min(max, Math.round(next)))
}

/** Native-style divider: pointer drag, arrow keys, and double-click to reset. */
export function PaneResizeHandle({ label, controls, value, onChange, min, max, defaultWidth, direction, maxFraction, testId }) {
  const ref = useRef(null)
  const drag = useRef(null)
  const [limits, setLimits] = useState({ min, max, current: value })

  useEffect(() => {
    const panel = ref.current.parentElement
    const parent = panel.parentElement
    const measure = () => {
      const availableMax = Math.max(0, Math.min(max, Math.floor(parent.clientWidth * maxFraction)))
      setLimits({ min: Math.min(min, availableMax), max: availableMax, current: Math.round(panel.getBoundingClientRect().width) })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    observer.observe(panel)
    measure()
    return () => observer.disconnect()
  }, [min, max, maxFraction])

  // Clamp against the measured limits so tight layouts (availableMax < min) never jump past limits.max.
  const resize = (next) => onChange(clampPaneWidth(next, limits))
  const finish = () => { drag.current = null }

  return (
    <div ref={ref} className={`pane-resize-handle pane-resize-handle--${direction === 1 ? 'left' : 'right'}`}
      role="separator" tabIndex={0} aria-label={label} aria-controls={controls} aria-orientation="vertical"
      aria-valuemin={limits.min} aria-valuemax={limits.max} aria-valuenow={limits.current}
      data-testid={testId}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width: event.currentTarget.parentElement.getBoundingClientRect().width }
      }}
      onPointerMove={(event) => {
        if (drag.current) resize(drag.current.width + (event.clientX - drag.current.x) * direction)
      }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onDoubleClick={() => resize(defaultWidth)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8
        // Read the width now: the observer's last measure can trail a drag that just ended.
        const current = Math.round(event.currentTarget.parentElement.getBoundingClientRect().width)
        const next = event.key === 'ArrowRight' ? current + step * direction
          : event.key === 'ArrowLeft' ? current - step * direction
            : event.key === 'Home' ? limits.min
              : event.key === 'End' ? limits.max
                : event.key === 'Enter' ? defaultWidth : null
        if (next !== null) { event.preventDefault(); event.stopPropagation(); resize(next) }
      }} />
  )
}
