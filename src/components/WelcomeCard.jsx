import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, PenLine, X } from 'lucide-react'
import { EmMark } from './icons/EmMark.jsx'
import {
  APP_VERSION,
  OPEN_WELCOME_CARD_EVENT,
  readLastSeenVersion,
  resolveWelcomeCardMode,
  welcomeCardContent,
  writeLastSeenVersion,
} from '../lib/welcome-card.js'
import './welcome-card.css'

function A6CardMark() {
  return (
    <span className="welcome-card__mark" aria-hidden="true">A6</span>
  )
}

function ItemGlyph({ mode, icon }) {
  if (mode === 'update') return <span className="welcome-card__dot" aria-hidden="true" />
  if (icon === 'vault') return <FolderOpen size={14} strokeWidth={1.7} className="welcome-card__glyph" aria-hidden="true" />
  if (icon === 'canvas') return <PenLine size={14} strokeWidth={1.7} className="welcome-card__glyph" aria-hidden="true" />
  return <EmMark size={13} className="welcome-card__glyph" />
}

function isPointOutsideBox(event, dialog) {
  const box = dialog.getBoundingClientRect()
  return event.target === dialog && (
    event.clientX < box.left || event.clientX > box.right
    || event.clientY < box.top || event.clientY > box.bottom
  )
}

function trapDialogTab(event, dialog) {
  if (event.key !== 'Tab') return
  const controls = [...dialog.querySelectorAll('button, a[href], [tabindex]')]
    .filter((element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length)
  if (!controls.length) return
  const first = controls[0]
  const last = controls[controls.length - 1]
  const active = document.activeElement
  if (event.shiftKey && (active === first || active === dialog)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || active === dialog)) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Horizontal A6 index card (148 : 105) for first-run welcome and version updates.
 * Renders in the native top layer via <dialog>.showModal().
 */
export function WelcomeCard({ mode, version = APP_VERSION, previousVersion = null, onDismiss }) {
  const dialogRef = useRef(null)
  const pressedOnScrim = useRef(false)
  const content = welcomeCardContent({ mode, version, previousVersion })

  useEffect(() => {
    const previousFocus = document.activeElement
    const dialog = dialogRef.current
    dialog.showModal()
    dialog.focus()
    return () => {
      if (dialog.open) dialog.close()
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      className={`welcome-card welcome-card--${content.mode}`}
      aria-labelledby="welcome-card-title"
      data-testid="welcome-card"
      data-welcome-mode={content.mode}
      onCancel={(event) => { event.preventDefault(); onDismiss() }}
      onPointerDown={(event) => { pressedOnScrim.current = isPointOutsideBox(event, dialogRef.current) }}
      onClick={(event) => {
        if (pressedOnScrim.current && isPointOutsideBox(event, dialogRef.current)) onDismiss()
        pressedOnScrim.current = false
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        trapDialogTab(event, dialogRef.current)
      }}
    >
      <div className="welcome-card__sheet">
        <div className="welcome-card__top">
          <div className="welcome-card__brand">
            <A6CardMark />
            <span className="welcome-card__sep" aria-hidden="true">·</span>
            <span className="welcome-card__eyebrow">{content.eyebrow}</span>
          </div>
          <button
            type="button"
            className="welcome-card__close"
            aria-label="Dismiss"
            data-testid="welcome-card-close"
            onClick={onDismiss}
          >
            <X size={15} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </div>

        <div className="welcome-card__body">
          <h2 id="welcome-card-title" className="welcome-card__title" data-testid="welcome-card-title">
            {content.title}
          </h2>
          <ul className="welcome-card__list" data-testid="welcome-card-list">
            {content.items.map((item) => (
              <li key={item.id} className="welcome-card__item">
                <span className="welcome-card__item-icon">
                  <ItemGlyph mode={content.mode} icon={item.icon} />
                </span>
                <span className="welcome-card__item-copy">
                  <span className="welcome-card__item-lead">{item.lead}</span>
                  <span className="welcome-card__item-text">{item.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <footer className="welcome-card__foot">
          <span className="welcome-card__meta" data-testid="welcome-card-meta">{content.footerMeta}</span>
          <button
            type="button"
            className="welcome-card__cta"
            data-testid="welcome-card-cta"
            onClick={onDismiss}
          >
            {content.ctaLabel}
          </button>
        </footer>
      </div>
    </dialog>
  )
}

/**
 * Manages automatic first-run / version-update gating plus manual preview
 * triggers (Settings → General and the `a6:open-welcome-card` event).
 */
export function useWelcomeCard({ pathname, settingsOpen, switcherOpen, onManualOpen }) {
  const [card, setCard] = useState(null)
  const checkedRef = useRef(false)

  useEffect(() => {
    if (checkedRef.current || settingsOpen || switcherOpen) return
    checkedRef.current = true
    const automated = typeof navigator !== 'undefined' && Boolean(navigator.webdriver)
    const allowAutomated = typeof window !== 'undefined' && Boolean(window.__a6AllowWelcomeAutoOpen)
    const decision = resolveWelcomeCardMode({
      currentVersion: APP_VERSION,
      lastSeenVersion: readLastSeenVersion(),
      pathname,
      automated,
      allowAutomated,
    })
    if (decision) setCard({ ...decision, preview: false })
  }, [pathname, settingsOpen, switcherOpen])

  const openWelcomeCard = useCallback((mode = 'welcome', options = {}) => {
    onManualOpen?.()
    setCard({
      mode: mode === 'update' ? 'update' : 'welcome',
      version: options.version || APP_VERSION,
      previousVersion: options.previousVersion || null,
      preview: true,
    })
  }, [onManualOpen])

  useEffect(() => {
    const onOpenEvent = (event) => {
      const detail = event?.detail || {}
      openWelcomeCard(detail.mode, detail)
    }
    window.addEventListener(OPEN_WELCOME_CARD_EVENT, onOpenEvent)
    return () => window.removeEventListener(OPEN_WELCOME_CARD_EVENT, onOpenEvent)
  }, [openWelcomeCard])

  const dismissWelcomeCard = useCallback(() => {
    setCard((current) => {
      if (current && !current.preview) writeLastSeenVersion(current.version)
      return null
    })
  }, [])

  return { welcomeCard: card, openWelcomeCard, dismissWelcomeCard }
}
