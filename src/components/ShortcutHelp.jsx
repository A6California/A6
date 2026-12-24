import { useEffect, useRef } from 'react'
import { shortcutGroups } from '../canvas-engine/shortcuts.js'
import './shortcut-help.css'

/**
 * The keyboard shortcut list, opened with `?`. A native modal <dialog>, so Esc
 * closes it, focus stays inside while it is open, and the canvas keeps its own
 * shortcuts quiet underneath (CanvasRoot ignores keys while a dialog is open).
 * The rows come from the real keymap in canvas-engine/shortcuts.js.
 */
export function ShortcutHelp({ onClose }) {
  const dialogRef = useRef(null)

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

  return (
    <dialog
      ref={dialogRef}
      className="shortcut-help"
      data-testid="shortcut-help"
      aria-labelledby="shortcut-help-title"
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose() }}
      onClick={(e) => { if (e.target === dialogRef.current) onClose() }}
      onKeyDown={(e) => {
        if (e.key === '?' || e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="shortcut-help__head">
        <h2 id="shortcut-help-title" className="shortcut-help__title">Keyboard shortcuts</h2>
        <button type="button" className="shortcut-help__close" onClick={onClose} aria-label="Close shortcuts">Esc</button>
      </div>
      <div className="shortcut-help__body">
        {shortcutGroups().map((group) => (
          <section key={group.title} className="shortcut-help__group">
            <h3 className="shortcut-help__group-title">{group.title}</h3>
            <dl className="shortcut-help__rows">
              {group.rows.map((row) => (
                <div key={`${row.keys}-${row.label}`} className="shortcut-help__row">
                  <dt><kbd>{row.keys}</kbd></dt>
                  <dd>{row.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  )
}
