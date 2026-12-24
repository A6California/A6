import { createContext, useContext, useEffect, useRef } from 'react'
import { getSetting } from '../../settings/registry.js'

/** The setting id the shell was asked to open; that row scrolls into view and flashes. */
export const SettingsTargetContext = createContext(null)

export function SettingsPageHeader({ title, children }) {
  return (
    <header className="settings-page__header">
      <h2 className="settings-page__title">{title}</h2>
      {children && <div className="settings-page__lead">{children}</div>}
    </header>
  )
}

export function SettingsSection({ title, children, testId }) {
  return (
    <section className="settings-section" data-testid={testId}>
      {title && <h3 className="settings-section__title">{title}</h3>}
      <div className="settings-section__rows">{children}</div>
    </section>
  )
}

/**
 * Label and description on the left (from the registry, unless given), one
 * control on the right. `below` holds anything that needs the full width:
 * an error, a progress bar, a custom-model field.
 */
export function SettingsRow({ id, label, description, children, below, testId }) {
  const setting = id ? getSetting(id) : null
  const target = useContext(SettingsTargetContext)
  const ref = useRef(null)
  const targeted = Boolean(id) && target?.id === id

  useEffect(() => {
    if (!targeted || !ref.current) return undefined
    const row = ref.current
    // After the dialog has opened and placed its own focus.
    const frame = requestAnimationFrame(() => {
      row.scrollIntoView({ block: 'center' })
      row.classList.add('settings-row--flash')
      if (target.focus) row.querySelector('input, select, button')?.focus({ preventScroll: true })
    })
    const timer = setTimeout(() => row.classList.remove('settings-row--flash'), 1600)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [targeted, target])

  const text = label ?? setting?.label
  const help = description ?? setting?.description
  return (
    <div ref={ref} className="settings-row" data-setting-id={id} data-testid={testId}>
      <div className="settings-row__main">
        <div className="settings-row__text">
          <div className="settings-row__label">{text}</div>
          {help && <div className="settings-row__desc">{help}</div>}
        </div>
        {children && <div className="settings-row__control">{children}</div>}
      </div>
      {below && <div className="settings-row__below">{below}</div>}
    </div>
  )
}

export function SettingsNote({ children }) {
  return <p className="settings-note">{children}</p>
}
