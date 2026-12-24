import { useEffect, useRef, useState } from 'react'
import { secretFromForm } from '../../pages/settingsKeys.js'

export function Switch({ checked, onChange, disabled, label, testId }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      className="settings-switch"
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(!checked)}
    >
      <span className="settings-switch__knob" />
    </button>
  )
}

export function SelectControl({ value, options, onChange, disabled, label, testId }) {
  return (
    <select
      className="settings-control settings-control--select"
      aria-label={label}
      value={value}
      disabled={disabled}
      data-testid={testId}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value || 'default'} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}

/** Saves on Enter or blur; Escape puts the saved value back. */
export function TextField({ value, onSave, label, placeholder, type = 'text', name, testId, disabled }) {
  const [draft, setDraft] = useState(value || '')
  const [savedFlash, setSavedFlash] = useState(false)
  const focused = useRef(false)

  useEffect(() => {
    if (!focused.current) setDraft(value || '')
  }, [value])

  useEffect(() => {
    if (!savedFlash) return undefined
    const timer = setTimeout(() => setSavedFlash(false), 2000)
    return () => clearTimeout(timer)
  }, [savedFlash])

  async function commit() {
    if (draft === (value || '')) return
    const ok = await onSave(draft)
    if (ok !== false) setSavedFlash(true)
  }

  return (
    <span className="settings-field">
      {savedFlash && <span className="settings-field__saved" role="status">Saved</span>}
      <input
        className="settings-control"
        aria-label={label}
        name={name}
        type={type}
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        data-testid={testId}
        onFocus={() => { focused.current = true }}
        onBlur={() => { focused.current = false; commit() }}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          } else if (event.key === 'Escape' && draft !== (value || '')) {
            event.preventDefault()
            event.stopPropagation()
            setDraft(value || '')
          }
        }}
      />
    </span>
  )
}

/**
 * A key you paste once. At rest: "Saved" + Replace (+ Remove). While editing:
 * a password field + Save (+ Cancel when a key is already saved).
 * `onSave(key)` resolves true when the key was accepted.
 */
export function SecretField({
  saved,
  onSave,
  onRemove,
  label,
  placeholder,
  name = 'secret',
  busy,
  testId,
  formTestId,
  saveTestId,
  removeTestId,
}) {
  const [replacing, setReplacing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef(null)
  const replaceRef = useRef(null)

  const cancelReplace = () => {
    if (busy) return
    setDraft('')
    setReplacing(false)
    requestAnimationFrame(() => replaceRef.current?.focus())
  }

  if (saved && !replacing) {
    return (
      <span className="settings-secret" data-testid={formTestId}>
        <span className="settings-status"><span className="settings-dot settings-dot--ok" />Saved</span>
        <button ref={replaceRef} type="button" className="settings-btn" disabled={busy} onClick={() => {
          setReplacing(true)
          requestAnimationFrame(() => inputRef.current?.focus())
        }}>Replace</button>
        {onRemove && (
          <button type="button" className="settings-btn settings-btn--quiet" disabled={busy} data-testid={removeTestId} onClick={onRemove}>
            Remove
          </button>
        )}
      </span>
    )
  }

  return (
    <form
      className="settings-secret"
      data-testid={formTestId}
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const value = secretFromForm(event.currentTarget, name, draft)
        if (!value) {
          inputRef.current?.focus()
          return
        }
        if (await onSave(value)) {
          setDraft('')
          setReplacing(false)
        }
      }}
    >
      <input
        ref={inputRef}
        className="settings-control settings-control--secret"
        aria-label={label}
        name={name}
        type="password"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        data-1p-ignore="true"
        data-lpignore="true"
        value={draft}
        placeholder={placeholder}
        disabled={busy}
        data-testid={testId}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && saved) {
            event.preventDefault()
            event.stopPropagation()
            cancelReplace()
          }
        }}
      />
      {saved && (
        <button type="button" className="settings-btn settings-btn--quiet" disabled={busy} onClick={cancelReplace}>
          Cancel
        </button>
      )}
      <button type="submit" className="settings-btn settings-btn--primary" disabled={busy} data-testid={saveTestId}>
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  )
}

export function Disclosure({ items, testId }) {
  return (
    <div className="settings-disclosure" data-testid={testId}>
      {items.map((item) => (
        <div key={item.title}>
          <div className="settings-disclosure__title">{item.title}</div>
          {item.body}
        </div>
      ))}
    </div>
  )
}

export function StatusLine({ tone, children, testId }) {
  return (
    <p className="settings-status" role="status" data-testid={testId}>
      {tone && <span className={`settings-dot settings-dot--${tone}`} />}
      {children}
    </p>
  )
}

export function ErrorLine({ children, testId }) {
  if (!children) return null
  return <p className="settings-error" role="alert" data-testid={testId}>{children}</p>
}

/**
 * A row of colour swatches; one is picked. `colors` are #RRGGBB.
 * Arrow keys move between swatches, like a radio group.
 */
export function SwatchPicker({ value, colors, onChange, label, testId, disabled }) {
  const picked = String(value || '').toUpperCase()
  const hasMatch = colors.some((c) => c.toUpperCase() === picked)
  return (
    <div className="settings-swatches" role="radiogroup" aria-label={label} data-testid={testId}
      onKeyDown={(event) => {
        if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
        const items = [...event.currentTarget.querySelectorAll('.settings-swatch')]
        const at = items.indexOf(document.activeElement)
        if (at < 0) return
        event.preventDefault()
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
        const next = items[(at + step + items.length) % items.length]
        next.focus()
        next.click()
      }}>
      {colors.map((color) => {
        const on = color.toUpperCase() === picked
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={color}
            title={color}
            tabIndex={on || (!hasMatch && color === colors[0]) ? 0 : -1}
            disabled={disabled}
            className={`settings-swatch${on ? ' settings-swatch--on' : ''}`}
            style={{ '--swatch': color }}
            data-color={color.toUpperCase()}
            onClick={() => onChange(color.toUpperCase())}
          />
        )
      })}
    </div>
  )
}
