import { useCallback, useEffect, useRef, useState } from 'react'

// How long the panel must stay idle (no turn, nothing typed, window in front) before Em speaks.
export const LANDING_QUIET_MS = 4000

/** Research results Em started that landed (placed or failed) on this board. */
export function landedJobIds(arrivals, surface) {
  return (arrivals || [])
    .filter((item) => item && item.surfaceId === surface)
    .filter((item) => item.state === 'placed' || item.state === 'failed')
    .filter((item) => !item.jobType || item.jobType === 'research')
    .map((item) => item.jobId)
    .filter(Boolean)
}

function documentShown() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

/**
 * When background work Em started lands on the open board, give her one turn
 * to close it (src/runtime/landing-turn.js decides whether she may, and holds
 * a quiet reply). She waits while a turn runs, while the person is typing, or
 * while the window is in the background. If the person writes first, their
 * message carries the landing instead (`takeFold`).
 */
export function useLandingTurn({ arrivals, surface, idle, ready, composerEmpty, launch }) {
  const given = useRef(new Set())
  const [shownTick, setShownTick] = useState(0)
  const pending = landedJobIds(arrivals, surface).filter((jobId) => !given.current.has(jobId))
  const next = pending[0] || null

  useEffect(() => {
    const onShow = () => setShownTick((tick) => tick + 1)
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])

  useEffect(() => {
    if (!next || !idle || !ready || !documentShown()) return undefined
    const timer = setTimeout(() => {
      if (given.current.has(next) || !composerEmpty() || !documentShown()) return
      given.current.add(next)
      launch({ jobId: next, mode: 'own' })
    }, LANDING_QUIET_MS)
    return () => clearTimeout(timer)
  }, [next, idle, ready, shownTick, composerEmpty, launch])

  /** The landing the person's own message should carry, if one is waiting. */
  const takeFold = useCallback(() => {
    if (!next || given.current.has(next)) return null
    given.current.add(next)
    return { jobId: next, mode: 'fold' }
  }, [next])

  return { takeFold }
}
