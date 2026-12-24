/**
 * Shared editable numeric readout and stroke-weight preset bar used by both
 * StylePopoverA and InkQuickMenu so stroke controls stay identical across the
 * bottom toolbar. Pen renders a diagonal tapered ink stroke; Highlighter renders
 * an angled chisel-tip swipe; geometric strokes render a clean horizontal line.
 */
import { useState, useRef, useEffect, useCallback } from 'react'
import { clamp } from './useStylePopoverLogic'

const LINE_WEIGHTS = [1.6, 3, 4.8, 7.2]
const PEN_RADII = [1.05, 1.85, 2.85, 4.1]
const HIGHLIGHT_HALF_H = [1.6, 2.6, 3.8, 5.1]

function scaleForIndex(table, sizes, index) {
  if (sizes.length === table.length) return table[index]
  const ratio = sizes.length <= 1 ? 0.5 : index / (sizes.length - 1)
  return Number((table[0] + ratio * (table[table.length - 1] - table[0])).toFixed(2))
}

function StrokeGlyph({ variant, sizes, index }) {
  if (variant === 'pen') {
    const r = scaleForIndex(PEN_RADII, sizes, index)
    const nx = 0.59
    const ny = 0.81
    const c1xU = (7.8 - nx * r).toFixed(2)
    const c1yU = (13.4 - ny * r).toFixed(2)
    const c2xU = (13.4 - nx * r).toFixed(2)
    const c2yU = (7.6 - ny * r).toFixed(2)
    const c2xL = (13.8 + nx * r).toFixed(2)
    const c2yL = (8.3 + ny * r).toFixed(2)
    const c1xL = (8.2 + nx * r).toFixed(2)
    const c1yL = (14.1 + ny * r).toFixed(2)
    const d = `M 3.4 16.5 C ${c1xU} ${c1yU}, ${c2xU} ${c2yU}, 18.6 5.5 C ${c2xL} ${c2yL}, ${c1xL} ${c1yL}, 3.4 16.5 Z`
    return (
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <path d={d} fill="currentColor" />
      </svg>
    )
  }

  if (variant === 'highlight') {
    const h = scaleForIndex(HIGHLIGHT_HALF_H, sizes, index)
    // Angled chisel-tip marker ribbon from lower-left to upper-right.
    const x1 = 4.2
    const y1 = 14.4
    const x2 = 17.8
    const y2 = 7.6
    const slant = 0.9
    const d = [
      `M ${(x1 - slant).toFixed(2)} ${(y1 - h).toFixed(2)}`,
      `L ${(x2 - slant).toFixed(2)} ${(y2 - h).toFixed(2)}`,
      `L ${(x2 + slant).toFixed(2)} ${(y2 + h).toFixed(2)}`,
      `L ${(x1 + slant).toFixed(2)} ${(y1 + h).toFixed(2)}`,
      'Z',
    ].join(' ')
    return (
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <path d={d} fill="currentColor" opacity="0.72" />
      </svg>
    )
  }

  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <line
        x1="3"
        y1="10"
        x2="17"
        y2="10"
        stroke="currentColor"
        strokeWidth={scaleForIndex(LINE_WEIGHTS, sizes, index)}
        strokeLinecap="round"
      />
    </svg>
  )
}

function cleanNumericValue(n) {
  return Math.round(n * 100) / 100
}

export function parseEditableDraft(raw, { min = 0, max = 999 } = {}) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return null
  return cleanNumericValue(clamp(n, min, max))
}

export function EditableNumber({ value, min = 0, max = 999, step = 1, unit = '', onChange, width = 40, label }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(String(value))
  const ref = useRef(null)
  const draftRef = useRef(String(value))
  const cancelledRef = useRef(false)
  const committedRef = useRef(false)
  const nudgedRef = useRef(false)
  const initialValueRef = useRef(value)

  const updateDraft = useCallback((next) => {
    draftRef.current = next
    setDraft(next)
  }, [])

  useEffect(() => { if (!editing) updateDraft(String(value)) }, [value, editing, updateDraft])
  useEffect(() => { if (editing) ref.current?.select() }, [editing])

  const startEditing = useCallback(() => {
    cancelledRef.current = false
    committedRef.current = false
    nudgedRef.current = false
    initialValueRef.current = value
    updateDraft(String(value))
    setEditing(true)
  }, [value, updateDraft])

  const commit = useCallback(() => {
    if (cancelledRef.current) {
      cancelledRef.current = false
      setEditing(false)
      return
    }
    if (committedRef.current) return
    committedRef.current = true
    setEditing(false)
    const parsed = parseEditableDraft(draftRef.current, { min, max })
    if (parsed === null) {
      updateDraft(String(value))
      return
    }
    updateDraft(String(parsed))
    onChange(parsed)
  }, [min, max, onChange, updateDraft, value])

  const cancel = useCallback(() => {
    cancelledRef.current = true
    const original = initialValueRef.current
    const shouldRevert = nudgedRef.current || value !== original
    nudgedRef.current = false
    updateDraft(String(original))
    setEditing(false)
    if (shouldRevert) onChange(original)
  }, [onChange, updateDraft, value])

  const nudge = useCallback((delta) => {
    const trimmed = draftRef.current.trim()
    const parsed = trimmed === '' ? NaN : Number(trimmed)
    const base = Number.isFinite(parsed) ? parsed : value
    const next = cleanNumericValue(clamp(base + delta, min, max))
    nudgedRef.current = true
    updateDraft(String(next))
    onChange(next)
  }, [max, min, onChange, updateDraft, value])

  const handleKeyDown = useCallback((e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); return }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); nudge(step); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); nudge(-step) }
  }, [cancel, commit, nudge, step])

  if (!editing) {
    return (
      <button
        type="button"
        className="nce-spa__editable"
        style={{ width }}
        onClick={startEditing}
        onWheel={(e) => {
          e.preventDefault()
          const dir = e.deltaY < 0 ? step : -step
          onChange(cleanNumericValue(clamp(value + dir, min, max)))
        }}
        title={label || `${value}${unit}`}
        aria-label={label || `${value}${unit}`}
      >
        {value}{unit}
      </button>
    )
  }

  return (
    <input
      ref={ref}
      className="nce-spa__editable nce-spa__editable--editing"
      style={{ width }}
      aria-label={label || `${value}${unit}`}
      value={draft}
      onChange={(e) => updateDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
    />
  )
}

export function StrokeWidthControl({
  label = 'Stroke',
  variant = 'line',
  value,
  sizes,
  min = 1,
  max = 100,
  step = 1,
  onChange,
}) {
  return (
    <div className="nce-spa__prop-row">
      <span className="nce-spa__prop-label">{label}</span>
      <EditableNumber
        value={value}
        min={min}
        max={max}
        step={step}
        unit="px"
        width={48}
        label={`${label} width`}
        onChange={onChange}
      />
      <div className="nce-spa__stroke-row" role="group" aria-label={`${label} presets`}>
        {sizes.map((sz, index) => (
          <button
            key={sz}
            type="button"
            className={`nce-spa__stroke-btn${Number(value) === sz ? ' nce-spa__stroke-btn--active' : ''}`}
            title={`${sz}px`}
            aria-label={`${sz}px`}
            aria-pressed={Number(value) === sz}
            onClick={() => onChange(sz)}
          >
            <StrokeGlyph variant={variant} sizes={sizes} index={index} />
          </button>
        ))}
      </div>
    </div>
  )
}
