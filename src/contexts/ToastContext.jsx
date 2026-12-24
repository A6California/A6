import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'

const ToastContext = createContext({ showToast: () => {} })

const DEFAULT_MS = 4000
const WITH_ACTION_MS = 8000

/** Element id where canvas banners (sync conflict, runtime down) portal into the notice stack. */
export const NOTICE_BANNER_SLOT_ID = 'a6-notice-banners'

/**
 * showToast({ title, message?, variant?: 'info' | 'success' | 'warn' | 'error', duration?, action?: { label, onClick } })
 *
 * Every temporary message lives in one notice stack: top-center of the visible
 * canvas, just under the chrome row (see .a6-notices in App.css). Canvas banners
 * portal into the banner slot first; toasts follow, newest last. Every notice has
 * a Dismiss. Code outside React can raise a toast with
 * window.dispatchEvent(new CustomEvent('a6:toast', { detail })).
 * A toast with an action stays at least 8s unless a duration is given; hovering or
 * focusing a toast pauses its timer.
 */
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const [hasBanners, setHasBanners] = useState(false)
  const slotRef = useRef(null)
  const nextId = useRef(0)
  const dismiss = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), [])
  const dismissByKey = useCallback((replaceKey) => {
    if (!replaceKey) return
    setToasts((list) => (list.some((t) => t.replaceKey === replaceKey)
      ? list.filter((t) => t.replaceKey !== replaceKey)
      : list))
  }, [])
  const showToast = useCallback((toast) => {
    nextId.current += 1
    const id = nextId.current
    setToasts((list) => {
      const base = toast?.replaceKey ? list.filter((t) => t.replaceKey !== toast.replaceKey) : list
      return [...base, { id, ...toast }]
    })
  }, [])
  const value = useMemo(() => ({ showToast }), [showToast])
  const anchor = useCanvasAnchor(toasts.length > 0 || hasBanners)

  useEffect(() => {
    const onToast = (event) => { if (event.detail?.title) showToast(event.detail) }
    const onDismiss = (event) => { if (event.detail?.replaceKey) dismissByKey(event.detail.replaceKey) }
    window.addEventListener('a6:toast', onToast)
    window.addEventListener('a6:toast-dismiss', onDismiss)
    return () => {
      window.removeEventListener('a6:toast', onToast)
      window.removeEventListener('a6:toast-dismiss', onDismiss)
    }
  }, [showToast, dismissByKey])

  // Banners arrive by portal, so watch the slot to know when to measure the canvas.
  useEffect(() => {
    const slot = slotRef.current
    if (!slot) return undefined
    const sync = () => setHasBanners(slot.childElementCount > 0)
    const observer = new MutationObserver(sync)
    observer.observe(slot, { childList: true })
    sync()
    return () => observer.disconnect()
  }, [])

  const style = anchor
    ? {
        left: `${anchor.x}px`,
        top: `calc(${anchor.top}px + var(--app-chrome-height) + var(--space-2))`,
        maxWidth: `${Math.max(0, Math.min(560, anchor.width - 32))}px`,
      }
    : undefined
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="a6-notices" aria-live="polite" style={style} data-testid="a6-toasts">
        <div className="a6-notices__banners" id={NOTICE_BANNER_SLOT_ID} ref={slotRef} data-testid="a6-notice-banners" />
        {toasts.map((t) => <Toast key={t.id} toast={t} onDismiss={dismiss} />)}
      </div>
    </ToastContext.Provider>
  )
}

/**
 * Top and horizontal center of the visible canvas (between the sidebar and Em),
 * measured while any notice is showing. Follows pane resizes and panel toggles;
 * null when no canvas is mounted, so the stack falls back to the window center.
 */
function useCanvasAnchor(active) {
  const [anchor, setAnchor] = useState(null)
  useEffect(() => {
    if (!active) return undefined
    let observed = null
    const measure = () => {
      const el = document.querySelector('.nce-root')
      if (el !== observed) {
        if (observed) resize.unobserve(observed)
        if (el) resize.observe(el)
        observed = el
      }
      if (!el) { setAnchor(null); return }
      const r = el.getBoundingClientRect()
      const next = { x: Math.round(r.left + r.width / 2), top: Math.round(r.top), width: Math.round(r.width) }
      setAnchor((prev) => (prev && prev.x === next.x && prev.top === next.top && prev.width === next.width ? prev : next))
    }
    const resize = new ResizeObserver(measure)
    measure()
    window.addEventListener('resize', measure)
    // Route changes swap the canvas element; notices are short-lived, so a light re-check is enough.
    const timer = window.setInterval(measure, 400)
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', measure)
      window.clearInterval(timer)
    }
  }, [active])
  return anchor
}

/**
 * One notice row: optional status dot, title + inline message (one line, ellipsis),
 * optional action pill, Dismiss. Toasts and canvas banners both render through it.
 * `actionTone` 'primary' is the yellow next-step pill; 'quiet' is a surface pill in
 * the variant's ink.
 */
export function Notice({
  variant = 'info',
  title,
  message,
  action,
  actionTone = 'primary',
  onDismiss,
  role,
  className = '',
  testId,
  ...rest
}) {
  const label = [title, message].filter(Boolean).join(' ')
  return (
    <div
      className={`a6-notice a6-notice--${variant}${className ? ` ${className}` : ''}`}
      role={role || (variant === 'error' ? 'alert' : 'status')}
      data-testid={testId}
      {...rest}
    >
      {variant !== 'info' ? <span className="a6-notice__dot" aria-hidden="true" /> : null}
      <span className="a6-notice__text" title={label}>
        {title ? <strong className="a6-notice__title">{title}</strong> : null}
        {message ? <span className="a6-notice__message">{message}</span> : null}
      </span>
      {action?.label ? (
        <button
          type="button"
          className={`a6-notice__action a6-notice__action--${actionTone}`}
          onClick={action.onClick}
          data-testid={action.testId}
        >
          {action.label}
        </button>
      ) : null}
      <button type="button" className="a6-notice__dismiss" aria-label="Dismiss" onClick={onDismiss}>
        <X size={12} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  )
}

function Toast({ toast, onDismiss }) {
  const { id, title, message, action, duration } = toast
  const variant = toast.variant || 'info'
  const total = duration || (action?.label ? WITH_ACTION_MS : DEFAULT_MS)
  const [paused, setPaused] = useState(false)
  const remaining = useRef(total)

  useEffect(() => {
    if (paused) return undefined
    const started = Date.now()
    const timer = setTimeout(() => onDismiss(id), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [paused, id, onDismiss])

  const hover = useRef(false)
  const focus = useRef(false)
  const sync = () => setPaused(hover.current || focus.current)

  return (
    <Notice
      variant={variant}
      title={title}
      message={message}
      actionTone={toast.actionTone || 'primary'}
      testId="a6-toast"
      className="a6-toast"
      action={action?.label ? {
        label: action.label,
        testId: action.testId,
        onClick: () => {
          action.onClick?.()
          onDismiss(id)
        },
      } : null}
      onDismiss={() => onDismiss(id)}
      onMouseEnter={() => { hover.current = true; sync() }}
      onMouseLeave={() => { hover.current = false; sync() }}
      onFocus={() => { focus.current = true; sync() }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        focus.current = false
        sync()
      }}
    />
  )
}

export function useToast() {
  return useContext(ToastContext)
}
