import { useEffect, useRef, useState } from 'react'

/** The board the top bar's name stands for, or null when it is not one to rename. */
export function renamableBoard({ daily, project, onDesk }) {
  if (daily || onDesk) return null
  return { canvasId: project ? `project-${project}` : 'home' }
}

function notifyRenameError(message) {
  window.dispatchEvent(new CustomEvent('a6:toast', {
    detail: {
      title: 'Could not rename board.',
      ...(message ? { message } : {}),
      variant: 'error',
    },
  }))
}

async function postBoardRename(canvasId, title) {
  try {
    const res = await fetch('/api/canvas/rename', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId, title }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      notifyRenameError(body?.error)
    }
  } catch (err) {
    // Not saved: the refresh below puts the stored name back in the bar.
    notifyRenameError(err?.message)
  } finally {
    window.dispatchEvent(new Event('projects-refresh'))
  }
}

/**
 * The board's name in the top bar. Double-click it (or focus it and press
 * Enter or F2) to rename the board here, the same rename the sidebar row does.
 * A day's journal board and the Desk have no name of their own, so they stay
 * plain text. Enter or leaving the box saves; Escape keeps the old name.
 */
export function HeaderBoardTitle({ title, hint, board }) {
  const [draft, setDraft] = useState(null)
  const inputRef = useRef(null)
  const titleRef = useRef(null)
  const doneRef = useRef(false)
  const restoreFocusRef = useRef(false)
  const editing = draft !== null

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false
      titleRef.current?.focus()
    }
  }, [editing])

  if (!board) {
    return <span className="app-chrome__title" data-testid="canvas-place" title={hint}>{title}</span>
  }

  const start = () => {
    doneRef.current = false
    setDraft(title)
  }
  const finish = async (save, { restoreFocus = false } = {}) => {
    if (doneRef.current) return
    doneRef.current = true
    restoreFocusRef.current = restoreFocus
    const next = (draft ?? '').trim()
    setDraft(null)
    if (!save || !next || next === title) return
    await postBoardRename(board.canvasId, next)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        className="app-chrome__title app-chrome__title-input"
        data-testid="canvas-place-input"
        aria-label="Board name"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); finish(true, { restoreFocus: true }) }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false, { restoreFocus: true }) }
        }}
      />
    )
  }

  return (
    <span
      ref={titleRef}
      className="app-chrome__title app-chrome__title--renamable"
      data-testid="canvas-place"
      role="button"
      aria-label={`${title}, rename board`}
      title={`${hint} (double-click to rename)`}
      tabIndex={0}
      onDoubleClick={start}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); start() }
      }}
    >
      {title}
    </span>
  )
}
