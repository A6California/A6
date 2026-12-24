import { useCallback, useEffect, useRef, useState } from 'react'
import { APP_VERSION, readLastSeenVersion, writeLastSeenVersion } from '../lib/welcome-card.js'
import {
  NUX_STEPS,
  OPEN_NUX_TOUR_EVENT,
  WELCOME_BOARD_PATH,
  WELCOME_NOTES_SHAPE_ID,
  clampNuxStep,
  readNuxSeen,
  shouldAutoStartNux,
  writeNuxSeen,
} from '../lib/nux-tour.js'
import { notesPane } from '../services/notesPane.js'
import './nux-tour.css'

let activeNuxKeyHandler = null
let nuxKeyListenerAttached = false

function onWindowNuxKeyDown(event) {
  activeNuxKeyHandler?.(event)
}

function ensureNuxKeyListener() {
  if (nuxKeyListenerAttached || typeof window === 'undefined') return
  // Registered at module load (before CanvasRoot mounts) so NuxTour runs ahead
  // of canvas capture listeners and stops Arrow/Escape keys from bleeding through.
  window.addEventListener('keydown', onWindowNuxKeyDown, true)
  nuxKeyListenerAttached = true
}

ensureNuxKeyListener()

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (nuxKeyListenerAttached && typeof window !== 'undefined') {
      window.removeEventListener('keydown', onWindowNuxKeyDown, true)
      nuxKeyListenerAttached = false
    }
    activeNuxKeyHandler = null
  })
}

function isEditableTarget(target) {
  if (!target) return false
  return Boolean(target.isContentEditable || target.closest?.('input, textarea, select, [contenteditable="true"]'))
}

function stopTourKey(event) {
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
}

function handleNuxTourKey(event, { isFirst, onNext, onPrev, onSkip }) {
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return
  if (isEditableTarget(event.target)) return
  if (event.key === 'Escape') {
    stopTourKey(event)
    onSkip()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'ArrowRight') {
    stopTourKey(event)
    onNext()
    return
  }
  if (event.key === 'ArrowLeft') {
    stopTourKey(event)
    if (!isFirst) onPrev()
  }
}

async function hasWelcomeBoard() {
  try {
    const res = await fetch('/api/home')
    if (!res.ok) return false
    const data = await res.json()
    return Boolean(data?.welcomeHref)
  } catch {
    return false
  }
}

function applyStepChrome(stepId, { setSidebarVisible, setEmOpen }) {
  if (stepId === 'sidebar') {
    setSidebarVisible(true)
    setEmOpen(false)
    notesPane.close()
    return
  }
  if (stepId === 'notes') {
    setSidebarVisible(false)
    setEmOpen(false)
    notesPane.open(WELCOME_NOTES_SHAPE_ID)
    return
  }
  if (stepId === 'em-connect') {
    setSidebarVisible(false)
    notesPane.close()
    setEmOpen(true)
    return
  }
  setSidebarVisible(false)
  notesPane.close()
  setEmOpen(false)
}

/**
 * Coordinates the first-run Welcome board redirect and automatic 5-step NUX tour,
 * plus manual replay from Settings → General or `a6:open-nux-tour`.
 */
export function useNuxTour({
  pathname,
  navigate,
  settingsOpen,
  switcherOpen,
  setSidebarVisible,
  setEmOpen,
  onManualOpen,
}) {
  const [stepIndex, setStepIndex] = useState(null)
  const checkedRef = useRef(false)
  const arrivedRef = useRef(false)
  const active = stepIndex !== null

  const startTour = useCallback((initialStep = 0) => {
    onManualOpen?.()
    arrivedRef.current = pathname === WELCOME_BOARD_PATH
    if (pathname !== WELCOME_BOARD_PATH) navigate(WELCOME_BOARD_PATH)
    setStepIndex(clampNuxStep(initialStep))
  }, [navigate, onManualOpen, pathname])

  const finishTour = useCallback(() => {
    writeNuxSeen()
    writeLastSeenVersion(APP_VERSION)
    arrivedRef.current = false
    setStepIndex(null)
    document.body.removeAttribute('data-nux-step')
  }, [])

  // First-run auto-start: land on the Welcome board when the vault has one.
  useEffect(() => {
    if (checkedRef.current) return
    const automated = typeof navigator !== 'undefined' && Boolean(navigator.webdriver)
    const allowAutomated = typeof window !== 'undefined' && Boolean(window.__a6AllowNuxAutoOpen)
    const canStart = shouldAutoStartNux({
      seen: readNuxSeen(),
      lastSeenVersion: readLastSeenVersion(),
      pathname,
      settingsOpen,
      switcherOpen,
      automated,
      allowAutomated,
    })
    if (!canStart) {
      checkedRef.current = true
      return
    }
    let cancelled = false
    hasWelcomeBoard().then((exists) => {
      if (cancelled) return
      checkedRef.current = true
      if (!exists) return
      if (pathname !== WELCOME_BOARD_PATH) navigate(WELCOME_BOARD_PATH, { replace: true })
      setStepIndex(0)
    })
    return () => { cancelled = true }
  }, [navigate, pathname, settingsOpen, switcherOpen])

  // Manual replay trigger via custom event.
  useEffect(() => {
    const onOpen = (event) => startTour(event?.detail?.step ?? 0)
    window.addEventListener(OPEN_NUX_TOUR_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_NUX_TOUR_EVENT, onOpen)
  }, [startTour])

  // Sync real A6 chrome (sidebar, Notes, Em) with the active tour step.
  useEffect(() => {
    if (!active) {
      document.body.removeAttribute('data-nux-step')
      return
    }
    const step = NUX_STEPS[stepIndex]
    document.body.setAttribute('data-nux-step', step.id)
    applyStepChrome(step.id, { setSidebarVisible, setEmOpen })
  }, [active, setEmOpen, setSidebarVisible, stepIndex])

  // End the tour cleanly if the user navigates away after landing on the Welcome board.
  useEffect(() => {
    if (!active) return
    if (pathname === WELCOME_BOARD_PATH) {
      arrivedRef.current = true
      return
    }
    if (arrivedRef.current) finishTour()
  }, [active, finishTour, pathname])

  const nextStep = useCallback(() => {
    setStepIndex((curr) => {
      if (curr === null || curr >= NUX_STEPS.length - 1) {
        writeNuxSeen()
        writeLastSeenVersion(APP_VERSION)
        document.body.removeAttribute('data-nux-step')
        return null
      }
      return curr + 1
    })
  }, [])

  const prevStep = useCallback(() => {
    setStepIndex((curr) => (curr === null ? null : clampNuxStep(curr - 1)))
  }, [])

  return {
    nuxActive: active,
    nuxStepIndex: stepIndex,
    startNuxTour: startTour,
    goToNuxStep: setStepIndex,
    nextNuxStep: nextStep,
    prevNuxStep: prevStep,
    finishNuxTour: finishTour,
  }
}

export function willAutoStartNux({ pathname, settingsOpen, switcherOpen }) {
  return shouldAutoStartNux({
    seen: readNuxSeen(),
    lastSeenVersion: readLastSeenVersion(),
    pathname,
    settingsOpen,
    switcherOpen,
    automated: typeof navigator !== 'undefined' && Boolean(navigator.webdriver),
    allowAutomated: typeof window !== 'undefined' && Boolean(window.__a6AllowNuxAutoOpen),
  })
}

export function NuxTourSlot({ active, hidden, stepIndex, onNext, onPrev, onJump, onSkip }) {
  if (!active || hidden) return null
  return (
    <NuxTour
      stepIndex={stepIndex}
      onNext={onNext}
      onPrev={onPrev}
      onJump={onJump}
      onSkip={onSkip}
    />
  )
}

/** Floating coachmark card rendered over the Welcome board during the NUX tour. */
export function NuxTour({ stepIndex, onNext, onPrev, onJump, onSkip }) {
  const step = NUX_STEPS[clampNuxStep(stepIndex)]
  const isFirst = stepIndex === 0

  useEffect(() => {
    ensureNuxKeyListener()
    const onKey = (event) => handleNuxTourKey(event, { isFirst, onNext, onPrev, onSkip })
    activeNuxKeyHandler = onKey
    return () => {
      if (activeNuxKeyHandler === onKey) activeNuxKeyHandler = null
    }
  }, [isFirst, onNext, onPrev, onSkip])

  return (
    <aside
      className={`nux-tour nux-tour--${step.placement}`}
      role="region"
      aria-label={`Welcome tour: ${step.title}`}
      data-testid="nux-tour"
      data-nux-step={step.id}
    >
      <div className="nux-tour__top">
        <span className="nux-tour__eyebrow" data-testid="nux-tour-eyebrow">{step.eyebrow}</span>
        <button type="button" className="nux-tour__skip" data-testid="nux-tour-skip" onClick={onSkip}>
          Skip tour
        </button>
      </div>
      <h2 className="nux-tour__title" data-testid="nux-tour-title">{step.title}</h2>
      <p className="nux-tour__body" data-testid="nux-tour-body">{step.body}</p>
      <footer className="nux-tour__foot">
        <div className="nux-tour__dots" role="tablist" aria-label="Tour steps">
          {NUX_STEPS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={idx === stepIndex}
              aria-label={`Step ${idx + 1}: ${item.title}`}
              className={`nux-tour__dot${idx === stepIndex ? ' nux-tour__dot--active' : ''}`}
              onClick={() => onJump(idx)}
            />
          ))}
        </div>
        <div className="nux-tour__actions">
          {!isFirst && (
            <button type="button" className="nux-tour__btn" data-testid="nux-tour-back" onClick={onPrev}>
              Back
            </button>
          )}
          <button
            type="button"
            className="nux-tour__btn nux-tour__btn--primary"
            data-testid="nux-tour-next"
            onClick={onNext}
          >
            {step.nextLabel}
          </button>
        </div>
      </footer>
    </aside>
  )
}
