import { useEffect, useRef, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'

const MAX_CHARS = 120_000
const DIALOG_RESET_STYLE = {
  width: '100%',
  height: '100%',
  maxWidth: 'none',
  maxHeight: 'none',
  margin: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  boxSizing: 'border-box',
}
const DISABLED_SUBMIT_STYLE = { opacity: 0.45, cursor: 'not-allowed' }
const ISOLATED_KEYS = new Set(['Escape', 'Tab', ' ', 'Delete', 'Backspace'])

function isIsolatedKey(e) {
  return ISOLATED_KEYS.has(e.key) || e.code === 'Space'
}

function focusableIn(panel) {
  if (!panel) return []
  return [...panel.querySelectorAll('textarea, button, input, select, a[href], [tabindex]')]
    .filter((el) => !el.disabled && el.tabIndex >= 0 && !el.hidden && el.getAttribute('aria-hidden') !== 'true')
}

function trapModalTab(e, panel) {
  const controls = focusableIn(panel)
  if (!controls.length) return
  const first = controls[0]
  const last = controls[controls.length - 1]
  const active = document.activeElement
  if (!panel.contains(active)) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  } else if (e.shiftKey && active === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

/**
 * Modal: paste a core idea seed, then add to canvas + Em (parent handles submit).
 * @param {{ open: boolean, onClose: () => void, onConfirm: (text: string) => void }} props
 */
export function CoreIdeaImportModal({ open, onClose, onConfirm }) {
  const dialogRef = useRef(null)
  const panelRef = useRef(null)
  const taRef = useRef(null)
  const [text, setText] = useState('')
  const canSubmit = text.trim().length > 0

  useEffect(() => {
    if (!open) return undefined
    const returnTo = typeof document !== 'undefined' ? document.activeElement : null
    // Reset draft when opening; parent may reopen the same session.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional dialog open reset
    setText('')
    const id = requestAnimationFrame(() => {
      taRef.current?.focus()
    })
    return () => {
      cancelAnimationFrame(id)
      if (returnTo?.isConnected && typeof returnTo.focus === 'function') {
        returnTo.focus({ preventScroll: true })
      }
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    const onCaptureKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation?.()
        onClose()
        return
      }
      if (e.key === 'Tab') {
        trapModalTab(e, panelRef.current)
        e.stopPropagation()
      }
    }
    document.addEventListener('keydown', onCaptureKey, true)
    return () => document.removeEventListener('keydown', onCaptureKey, true)
  }, [open, onClose])

  useEffect(() => {
    if (!open) return undefined
    const dialog = dialogRef.current
    if (!dialog) return undefined
    const onBubbleKey = (e) => {
      if (isIsolatedKey(e)) e.stopPropagation()
    }
    dialog.addEventListener('keydown', onBubbleKey)
    return () => dialog.removeEventListener('keydown', onBubbleKey)
  }, [open])

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      } else if (e.key === 'Tab') {
        trapModalTab(e, panelRef.current)
        e.stopPropagation()
      } else if (isIsolatedKey(e)) {
        e.stopPropagation()
      }
    },
    [onClose]
  )

  const submit = useCallback(() => {
    const trimmed = text.trim()
    if (!trimmed) return
    onConfirm(trimmed.slice(0, MAX_CHARS))
    setText('')
  }, [onConfirm, text])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <dialog
      ref={dialogRef}
      open
      className="nce-core-idea-modal"
      style={DIALOG_RESET_STYLE}
      role="dialog"
      aria-modal="true"
      aria-labelledby="nce-core-idea-modal-title"
      data-testid="native-core-idea-modal"
    >
      <div
        className="nce-core-idea-modal__backdrop"
        role="presentation"
        onClick={onClose}
      />
      <div ref={panelRef} className="nce-core-idea-modal__panel" onKeyDown={handleKeyDown}>
        <h2 id="nce-core-idea-modal-title" className="nce-core-idea-modal__title">
          Import core idea
        </h2>
        <p className="nce-core-idea-modal__hint">
          Paste the seed from another chat, notes, or an LLM. This becomes the anchor for this canvas; Em can save it to memory and suggest next steps.
        </p>
        <textarea
          ref={taRef}
          className="nce-core-idea-modal__textarea"
          data-testid="native-core-idea-textarea"
          rows={10}
          maxLength={MAX_CHARS}
          placeholder="Paste your core idea here…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="nce-core-idea-modal__actions">
          <button type="button" className="nce-core-idea-modal__btn nce-core-idea-modal__btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="nce-core-idea-modal__btn nce-core-idea-modal__btn--primary"
            data-testid="native-core-idea-submit"
            disabled={!canSubmit}
            aria-disabled={!canSubmit}
            style={!canSubmit ? DISABLED_SUBMIT_STYLE : undefined}
            onClick={submit}
          >
            Add to canvas and Em
          </button>
        </div>
      </div>
    </dialog>,
    document.body
  )
}
