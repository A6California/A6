import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { Bug } from 'lucide-react'
import { Tooltip } from './ui/Tooltip.jsx'
import { useToast } from '../contexts/ToastContext.jsx'
import { surfaceIdFromPath } from '../services/emBoardActivity.js'
import {
  SEVERITY_CHIPS,
  bugReportOpenedNotice,
  fetchAppVersion,
  githubBugIssueUrl,
} from '../services/bugReport.js'
import './bug-report.css'

/**
 * "Report a bug" in the top bar: one text box and three chips. Submitting opens
 * a prefilled GitHub issue draft with the user's words, optional severity,
 * board kind, and A6 version (never board content). A native modal <dialog>,
 * so Esc closes it and the canvas keeps its shortcuts quiet underneath.
 */
function BugReportDialog({ onClose }) {
  const dialogRef = useRef(null)
  const { pathname } = useLocation()
  const { showToast } = useToast()
  const [text, setText] = useState('')
  const [severity, setSeverity] = useState(null)
  const [version, setVersion] = useState('')
  const ready = text.trim().length >= 3

  useEffect(() => {
    let cancelled = false
    fetchAppVersion().then((v) => {
      if (!cancelled && v) setVersion(v)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return undefined
    const returnTo = document.activeElement
    dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
      if (returnTo?.isConnected) returnTo.focus?.({ preventScroll: true })
    }
  }, [])

  const submit = (event) => {
    event?.preventDefault()
    if (!ready) return
    const url = githubBugIssueUrl({
      text: text.trim(),
      severity,
      surfaceId: surfaceIdFromPath(pathname),
      version,
    })
    try {
      window.open(url, '_blank', 'noopener,noreferrer')
    } catch { /* fallback action in toast still opens it */ }
    showToast({
      ...bugReportOpenedNotice(),
      action: {
        label: 'Open on GitHub',
        testId: 'bug-report-open-github',
        onClick: () => window.open(url, '_blank', 'noopener,noreferrer'),
      },
    })
    onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      className="bug-report"
      data-testid="bug-report"
      aria-labelledby="bug-report-title"
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose() }}
      onClick={(e) => { if (e.target === dialogRef.current) onClose() }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <form className="bug-report__form" onSubmit={submit}>
        <h2 id="bug-report-title" className="bug-report__title">Report a bug</h2>
        <textarea
          className="bug-report__text"
          data-testid="bug-report-text"
          aria-label="What went wrong?"
          placeholder="What went wrong?"
          rows={4}
          maxLength={6000}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e) }}
        />
        <div className="bug-report__chips" role="group" aria-label="How bad is it?">
          {SEVERITY_CHIPS.map((chip) => (
            <button key={chip.id} type="button" className="bug-report__chip" aria-pressed={severity === chip.id}
              data-testid={`bug-report-${chip.id}`}
              onClick={() => setSeverity((current) => (current === chip.id ? null : chip.id))}>
              {chip.label}
            </button>
          ))}
        </div>
        <div className="bug-report__foot">
          <p className="bug-report__note">Opens a prefilled GitHub issue with your words, board kind and A6 version. Never board content.</p>
          <button type="submit" className="bug-report__send" data-testid="bug-report-send" disabled={!ready}>
            Open on GitHub
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function BugReportButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tooltip content="Report a bug" side="bottom">
        <button type="button" className="app-chrome__icon" aria-label="Report a bug" data-testid="bug-report-toggle"
          aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <Bug size={16} strokeWidth={1.65} />
        </button>
      </Tooltip>
      {/* Outside the header, so the window's drag region never covers the panel. */}
      {open && createPortal(<BugReportDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}
