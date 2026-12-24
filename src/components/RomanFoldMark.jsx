import { useCallback, useEffect, useRef, useState } from 'react'
import {
  OPENING_FADE_MS,
  OPENING_FOLD_MS,
  OPENING_HOLD_MS,
  PLAY_OPENING_EVENT,
  ROMAN_A,
  ROMAN_VIEWBOX,
  SIDEBAR_FOLD_MS,
  readOpeningPlayed,
  romanFoldFrame,
  shouldPlayOpeningSplash,
  writeOpeningPlayed,
} from '../lib/roman-fold.js'
import './roman-fold.css'

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function CropHalf({ rect, children }) {
  return (
    <svg
      x={rect.x}
      y={rect.y}
      width={rect.width}
      height={rect.height}
      viewBox={`${rect.x} ${rect.y} ${rect.width} ${rect.height}`}
      overflow="hidden"
    >
      {children}
    </svg>
  )
}

/**
 * Pure vector Roman A6 mark with A4 → A5 → A6 paper fold at `progress ∈ [0, 1]`.
 * `paperFill` should match the surrounding surface so the folding leaf blends seamlessly.
 */
export function RomanFoldMark({
  progress = 1,
  paperFill = 'var(--surface-canvas)',
  className = '',
  decorative = true,
}) {
  const frame = romanFoldFrame(progress)
  return (
    <svg
      viewBox={ROMAN_VIEWBOX}
      fill="currentColor"
      className={`a6-fold-mark${className ? ` ${className}` : ''}`}
      aria-hidden={decorative ? 'true' : undefined}
      aria-label={decorative ? undefined : 'A6'}
    >
      <path fillRule="evenodd" d={ROMAN_A} />
      {frame.kind === 'static' ? (
        <path fillRule="evenodd" d={frame.digit} />
      ) : (
        <>
          <CropHalf rect={frame.firstRect}>
            <path fillRule="evenodd" d={frame.firstDigit} />
          </CropHalf>
          <CropHalf rect={frame.secondRect}>
            <path fillRule="evenodd" d={frame.secondDigit} />
          </CropHalf>
          <g transform={frame.axisTransform}>
            <CropHalf rect={frame.leafRect}>
              <rect x="89" y="-4" width="89" height="108" fill={paperFill} />
              <g opacity={frame.leafOpacity}>
                <path fillRule="evenodd" d={frame.leafDigit} />
              </g>
            </CropHalf>
          </g>
        </>
      )}
    </svg>
  )
}

/** Drive a single 0 → 1 fold animation via requestAnimationFrame. */
function useFoldPlayback(durationMs) {
  const [progress, setProgress] = useState(1)
  const rafRef = useRef(0)

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
  }, [])

  const play = useCallback((onComplete) => {
    stop()
    if (prefersReducedMotion()) {
      setProgress(1)
      onComplete?.()
      return
    }
    const started = performance.now()
    setProgress(0)
    const tick = (now) => {
      const next = Math.min(1, (now - started) / durationMs)
      setProgress(next)
      if (next < 1) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        rafRef.current = 0
        onComplete?.()
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [durationMs, stop])

  useEffect(() => stop, [stop])
  return { progress, play, stop }
}

/**
 * Full-screen Roman Fold opening reveal played once per app session.
 * Click or press any key to skip immediately.
 */
export function OpeningSplash({ pathname }) {
  const [phaseState, setPhaseState] = useState('idle')
  const { progress, play, stop } = useFoldPlayback(OPENING_FOLD_MS)
  const timersRef = useRef([])
  const checkedRef = useRef(false)

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id))
    timersRef.current = []
  }, [])

  const dismiss = useCallback(() => {
    clearTimers()
    stop()
    setPhaseState('idle')
  }, [clearTimers, stop])

  const startOpening = useCallback(() => {
    clearTimers()
    setPhaseState('playing')
    play(() => {
      writeOpeningPlayed()
      const holdId = setTimeout(() => {
        setPhaseState('leaving')
        const doneId = setTimeout(() => setPhaseState('idle'), OPENING_FADE_MS)
        timersRef.current.push(doneId)
      }, OPENING_HOLD_MS)
      timersRef.current.push(holdId)
    })
  }, [clearTimers, play])

  useEffect(() => {
    if (checkedRef.current) return undefined
    const automated = typeof navigator !== 'undefined' && Boolean(navigator.webdriver)
    const allowAutomated = typeof window !== 'undefined' && Boolean(window.__a6AllowOpeningSplash)
    if (!shouldPlayOpeningSplash({
      played: readOpeningPlayed(),
      pathname,
      reducedMotion: prefersReducedMotion(),
      automated,
      allowAutomated,
    })) {
      checkedRef.current = true
      return undefined
    }
    let cancelled = false
    const kickoff = requestAnimationFrame(() => {
      if (cancelled) return
      checkedRef.current = true
      startOpening()
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(kickoff)
    }
  }, [pathname, startOpening])

  useEffect(() => {
    const onPlayEvent = () => startOpening()
    window.addEventListener(PLAY_OPENING_EVENT, onPlayEvent)
    return () => window.removeEventListener(PLAY_OPENING_EVENT, onPlayEvent)
  }, [startOpening])

  useEffect(() => clearTimers, [clearTimers])

  useEffect(() => {
    if (phaseState === 'idle') return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        dismiss()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dismiss, phaseState])

  if (phaseState === 'idle') return null

  return (
    <div
      className={`a6-opening${phaseState === 'leaving' ? ' a6-opening--leaving' : ''}`}
      data-testid="a6-opening-splash"
      role="presentation"
      onClick={dismiss}
    >
      <RomanFoldMark
        progress={progress}
        paperFill="var(--surface-canvas)"
        className="a6-opening__mark"
        decorative={false}
      />
    </div>
  )
}

/**
 * Quiet Roman Fold wordmark anchored in the lower-left of the sidebar.
 * Gently folds A4 → A5 → A6 when the sidebar is shown, and replays on click.
 */
export function SidebarBrandMark() {
  const { progress, play } = useFoldPlayback(SIDEBAR_FOLD_MS)

  useEffect(() => {
    if (prefersReducedMotion()) return undefined
    const automated = typeof navigator !== 'undefined' && Boolean(navigator.webdriver)
    const allowAutomated = typeof window !== 'undefined' && Boolean(window.__a6AllowOpeningSplash)
    if (automated && !allowAutomated) return undefined
    const timer = setTimeout(() => play(), 120)
    return () => clearTimeout(timer)
  }, [play])

  return (
    <button
      type="button"
      className="sidebar-brand-mark"
      data-testid="sidebar-brand-mark"
      aria-label="A6"
      title="A6 — click to fold"
      onClick={() => play()}
    >
      <RomanFoldMark
        progress={progress}
        paperFill="var(--surface-chrome)"
        className="sidebar-brand-mark__svg"
      />
    </button>
  )
}
