import { useEffect, useRef, useState } from 'react'
import { SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, SelectControl } from '../components/settings/controls.jsx'
import { getOpenBoard } from '../services/emTurnBoard.js'

const BOARD_ASK_PATH = '/api/muse/board-ask'

export const BOARD_ASK_OPTIONS = [
  { value: 'several', label: 'Before deleting several' },
  { value: 'undo', label: 'Only what undo can’t fix' },
  { value: 'never', label: 'Never on this board' },
]

async function askJson(url, init, fallback = 'Could not save.') {
  const res = await fetch(url, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || fallback)
  return body
}

/**
 * Settings → Em → Asking first: the open board's choice (A6-611). The
 * runtime reads it at the start of each of Em's turns on that board.
 */
export function EmBoardAsk() {
  const [canvasId] = useState(() => getOpenBoard())
  const [choice, setChoice] = useState(null)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const latest = useRef(0)
  const confirmedRef = useRef(null)

  useEffect(() => () => { latest.current += 1 }, [])

  useEffect(() => {
    if (!canvasId) return undefined
    let cancelled = false
    setLoading(true)
    setError('')
    askJson(`${BOARD_ASK_PATH}?canvasId=${encodeURIComponent(canvasId)}`, undefined, 'Could not load.')
      .then((body) => {
        if (cancelled) return
        confirmedRef.current = body.choice
        setChoice(body.choice)
        setError('')
      })
      .catch((err) => {
        if (cancelled) return
        setError(err.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [canvasId, attempt])

  const pick = (next) => {
    const ticket = ++latest.current
    const before = confirmedRef.current ?? choice
    setChoice(next)
    setError('')
    askJson(BOARD_ASK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId, choice: next }),
    }, 'Could not save.')
      .then((body) => {
        if (ticket === latest.current) confirmedRef.current = body?.choice || next
      })
      .catch((err) => {
        if (ticket !== latest.current) return
        setChoice(before)
        setError(err.message)
      })
  }

  const below = error && (
    <div className="settings-row__main">
      <ErrorLine testId="em-board-ask-error">{error}</ErrorLine>
      {!choice && (
        <button
          type="button"
          className="settings-btn"
          data-testid="em-board-ask-retry"
          disabled={loading}
          onClick={() => setAttempt((n) => n + 1)}
        >
          {loading ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  )

  return (
    <SettingsSection title="Asking first">
      <SettingsRow id="em.boardAsk" below={below}>
        {canvasId
          ? <SelectControl label="When Em asks on this board" testId="em-board-ask" value={choice || 'several'}
              disabled={!choice} options={BOARD_ASK_OPTIONS} onChange={pick} />
          : <span className="settings-row__desc" data-testid="em-board-ask-none">Open a board to choose.</span>}
      </SettingsRow>
    </SettingsSection>
  )
}
