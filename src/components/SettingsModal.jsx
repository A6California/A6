import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { SettingsPage } from '../pages/SettingsPage.jsx'
import { restoreFocusWithoutTooltip } from './ui/Tooltip.jsx'

/** `target` is a page or setting id (src/settings/registry.js) to open at. */
export function SettingsModal({ onClose, target }) {
  const dialogRef = useRef(null)
  // The backdrop belongs to the dialog, so a click there targets the dialog
  // but lands outside its box. A drag that starts inside must not close it.
  const pressedOnScrim = useRef(false)
  const onScrim = (event) => {
    const box = dialogRef.current.getBoundingClientRect()
    return event.target === dialogRef.current && (event.clientX < box.left || event.clientX > box.right
      || event.clientY < box.top || event.clientY > box.bottom)
  }

  useEffect(() => {
    const previousFocus = document.activeElement
    const dialog = dialogRef.current
    dialog.showModal()
    return () => {
      dialog.close()
      restoreFocusWithoutTooltip(previousFocus)
    }
  }, [])

  return (
    <dialog ref={dialogRef} className="settings-modal" aria-labelledby="settings-title" data-testid="settings-modal"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onPointerDown={(event) => { pressedOnScrim.current = onScrim(event) }}
      onClick={(event) => {
        if (pressedOnScrim.current && onScrim(event)) onClose()
        pressedOnScrim.current = false
      }}
      onKeyDown={(event) => {
        // Keep canvas and pane shortcuts underneath the modal inactive.
        event.stopPropagation()
        if ((event.metaKey || event.ctrlKey) && event.key === ',') event.preventDefault()
        if (event.key === 'Tab') {
          const controls = [...dialogRef.current.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
            .filter((element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length)
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last?.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first?.focus()
          }
        }
      }}>
      <button type="button" className="settings-modal__close app-chrome__icon" aria-label="Close Settings" onClick={onClose} autoFocus>
        <X size={16} />
      </button>
      <SettingsPage target={target} />
    </dialog>
  )
}
