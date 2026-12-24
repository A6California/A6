import { useState, useRef, useEffect } from 'react'
import {
  Check, ChevronDown, Minus, Circle, Square, SquareRoundCorner,
  Triangle, Diamond, Hexagon, Star, Squircle, RectangleHorizontal,
} from 'lucide-react'
import { ColorPickerPanel } from '../../../components/ui/ColorPicker.jsx'
import { isLightHex } from '../../utils/colorContrast'
import { NOTE_COLORS } from '../NoteShape'

export const FONT_SIZES = [12, 14, 18, 24, 36, 48, 64]

export const PRIMITIVE_OUTLINE_WEIGHTS = [1, 1.5, 2.5, 4, 6]
export const ARROW_STROKE_WEIGHTS = [2, 4, 6]

export const ARROW_HEAD_OPTS = [
  { id: 'none', label: 'None' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'dot', label: 'Circle' },
  { id: 'bar', label: 'Bar' },
  { id: 'triangle', label: 'Triangle' },
  { id: 'diamond', label: 'Diamond' },
]

export const ARROW_ROUTING_OPTS = [
  { id: 'direct', label: 'Straight' },
  { id: 'curved', label: 'Curved' },
  { id: 'elbow', label: 'Elbow' },
]

export const ARROW_DASH_OPTS = [
  { id: 'solid', label: 'Solid' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
]

/** Same geometry set as shapes palette (NativeToolbar) — primitives only */
export const PRIMITIVE_SHAPE_OPTIONS = [
  { menuKey: 'line',            label: 'Line',          icon: Minus },
  { menuKey: 'rectangle',       label: 'Rectangle',     icon: Square },
  { menuKey: 'rectangle-round', label: 'Rounded rect',  icon: SquareRoundCorner },
  { menuKey: 'pill',            label: 'Pill',          icon: RectangleHorizontal },
  { menuKey: 'ellipse',         label: 'Ellipse',       icon: Circle },
  { menuKey: 'diamond',         label: 'Diamond',       icon: Diamond },
  { menuKey: 'triangle',        label: 'Triangle',      icon: Triangle },
  { menuKey: 'hexagon',         label: 'Hexagon',       icon: Hexagon },
  { menuKey: 'star',            label: 'Star',          icon: Star },
  { menuKey: 'squircle',        label: 'Squircle',      icon: Squircle },
]

/**
 * Tracks a single open dropdown picker across a toolbar and closes it on
 * any click outside the active picker container.
 */
export function useExclusivePicker() {
  const [openKey, setOpenKey] = useState(null)
  const containersRef = useRef({})

  useEffect(() => {
    if (!openKey) return undefined
    const handleMouseDown = (e) => {
      const el = containersRef.current[openKey]
      if (el && !el.contains(e.target)) setOpenKey(null)
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [openKey])

  const bindRef = (key) => (node) => {
    if (node) containersRef.current[key] = node
    else delete containersRef.current[key]
  }
  const toggle = (key) => setOpenKey((prev) => (prev === key ? null : key))
  const close = () => setOpenKey(null)

  return { openKey, bindRef, toggle, close }
}

export function hexForPrimitiveFill(fill) {
  if (!fill || fill === 'none' || fill === 'transparent') return '#7BB3D6'
  if (fill.startsWith('#') || fill.startsWith('rgb')) return fill
  return NOTE_COLORS[fill] ?? fill
}

export function labelForDash(dash) {
  return ARROW_DASH_OPTS.find((d) => d.id === dash)?.label ?? 'Solid'
}

export function weightLabelFor(sw, includeHairline = false) {
  if (includeHairline && sw <= 1) return 'Hairline'
  if (sw <= 2) return 'Thin'
  if (sw <= 4) return 'Medium'
  return 'Thick'
}

export function ArrowWeightGlyph({ strokePx }) {
  const sw = Math.min(5.5, Math.max(1.5, strokePx / 1.15))
  return (
    <svg className="nce-rtb__glyph" width="22" height="16" viewBox="0 0 22 16" aria-hidden>
      <line x1="2" y1="8" x2="20" y2="8" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" />
    </svg>
  )
}

export function ArrowDashGlyph({ dash }) {
  const y = 8
  if (dash === 'dotted') {
    return (
      <svg className="nce-rtb__glyph" width="22" height="16" viewBox="0 0 22 16" aria-hidden>
        <circle cx="5" cy={y} r="1.65" fill="currentColor" />
        <circle cx="11" cy={y} r="1.65" fill="currentColor" />
        <circle cx="17" cy={y} r="1.65" fill="currentColor" />
      </svg>
    )
  }
  if (dash === 'dashed') {
    return (
      <svg className="nce-rtb__glyph" width="22" height="16" viewBox="0 0 22 16" aria-hidden>
        <line x1="2" y1={y} x2="8" y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <line x1="14" y1={y} x2="20" y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg className="nce-rtb__glyph" width="22" height="16" viewBox="0 0 22 16" aria-hidden>
      <line x1="2" y1={y} x2="20" y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function ArrowLineStyleMid({ dash, x0, x1, y = 8 }) {
  if (dash === 'dotted') {
    const a = x0 + (x1 - x0) * 0.22
    const b = x0 + (x1 - x0) * 0.5
    const c = x0 + (x1 - x0) * 0.78
    return (
      <>
        <circle cx={a} cy={y} r="1.35" fill="currentColor" />
        <circle cx={b} cy={y} r="1.35" fill="currentColor" />
        <circle cx={c} cy={y} r="1.35" fill="currentColor" />
      </>
    )
  }
  if (dash === 'dashed') {
    const mid = (x0 + x1) / 2
    return (
      <>
        <line x1={x0} y1={y} x2={mid - 1.2} y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <line x1={mid + 1.2} y1={y} x2={x1} y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </>
    )
  }
  return <line x1={x0} y1={y} x2={x1} y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
}

function StartCapGlyph({ cap, dash, y }) {
  if (cap === 'arrow') {
    return (
      <>
        <path d="M 8 4 L 3 8 L 8 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <ArrowLineStyleMid dash={dash} x0={10} x1={28} y={y} />
      </>
    )
  }
  if (cap === 'dot') {
    return (
      <>
        <circle cx="5.5" cy={y} r="4.25" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <ArrowLineStyleMid dash={dash} x0={12} x1={29} y={y} />
      </>
    )
  }
  if (cap === 'bar') {
    return (
      <>
        <line x1="4" y1="3" x2="4" y2="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <ArrowLineStyleMid dash={dash} x0={6} x1={28} y={y} />
      </>
    )
  }
  if (cap === 'triangle') {
    return (
      <>
        <path d="M 2 8 L 10 3.5 L 10 12.5 Z" fill="currentColor" stroke="none" />
        <ArrowLineStyleMid dash={dash} x0={11} x1={28} y={y} />
      </>
    )
  }
  if (cap === 'diamond') {
    return (
      <>
        <path d="M 2 8 L 6 4 L 10 8 L 6 12 Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <ArrowLineStyleMid dash={dash} x0={12} x1={29} y={y} />
      </>
    )
  }
  if (cap === 'none') {
    return (
      <>
        <line x1="2" y1={y} x2="5" y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <ArrowLineStyleMid dash={dash} x0={7} x1={28} y={y} />
      </>
    )
  }
  return null
}

function EndCapGlyph({ cap, dash, y }) {
  if (cap === 'arrow') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={3} x1={18} y={y} />
        <path d="M 20 4 L 27 8 L 20 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </>
    )
  }
  if (cap === 'dot') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={2} x1={15} y={y} />
        <circle cx="25.5" cy={y} r="4.25" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </>
    )
  }
  if (cap === 'bar') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={3} x1={26} y={y} />
        <line x1="28" y1="3" x2="28" y2="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </>
    )
  }
  if (cap === 'triangle') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={3} x1={21} y={y} />
        <path d="M 30 8 L 22 3.5 L 22 12.5 Z" fill="currentColor" stroke="none" />
      </>
    )
  }
  if (cap === 'diamond') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={3} x1={20} y={y} />
        <path d="M 30 8 L 26 4 L 22 8 L 26 12 Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      </>
    )
  }
  if (cap === 'none') {
    return (
      <>
        <ArrowLineStyleMid dash={dash} x0={3} x1={23} y={y} />
        <line x1="25" y1={y} x2="29" y2={y} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </>
    )
  }
  return null
}

export function ArrowEndpointGlyph({ cap, dash, side }) {
  const y = 8
  return (
    <svg className="nce-rtb__glyph" width="30" height="16" viewBox="0 0 32 16" aria-hidden>
      {side === 'start' ? <StartCapGlyph cap={cap} dash={dash} y={y} /> : <EndCapGlyph cap={cap} dash={dash} y={y} />}
    </svg>
  )
}

export function PaletteColorGrid({
  paletteColors,
  activeHex,
  onSelect,
  onDone,
  allowNone = false,
  isNone = false,
  noneLabel = 'Transparent',
  onSelectNone,
}) {
  return (
    <ColorPickerPanel
      compact
      value={activeHex}
      palette={paletteColors}
      onChange={onSelect}
      onPickDone={onDone}
      allowNone={allowNone}
      isNone={isNone}
      noneLabel={noneLabel}
      onSelectNone={onSelectNone}
    />
  )
}

export function ToolbarButton({ icon, label, isActive, onClick, disabled }) {
  return (
    <button
      type="button"
      className={`nce-rtb__btn${isActive ? ' nce-rtb__btn--active' : ''}${disabled ? ' nce-rtb__btn--disabled' : ''}`}
      aria-label={label}
      title={label}
      onMouseDown={disabled ? undefined : (e) => e.preventDefault()}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
    >
      {icon}
    </button>
  )
}

export function CompactChevron() {
  return <ChevronDown size={10} strokeWidth={2.25} className="nce-rtb__chevron--subtle" aria-hidden />
}

export function SwatchColorPicker({ picker, pickerKey, color, paletteColors, title, ariaLabel, compact = false, onSelect }) {
  const isOpen = picker.openKey === pickerKey
  const btnCls = `nce-rtb__color-swatch-btn${compact ? ' nce-rtb__picker-btn--compact' : ''}${isOpen ? ' nce-rtb__picker-btn--open' : ''}`
  const swatchCls = `nce-rtb__color-swatch${isLightHex(color) ? ' nce-rtb__color-swatch--light' : ''}`
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef(pickerKey)}>
      <button type="button" className={btnCls} onClick={() => picker.toggle(pickerKey)} title={title} aria-label={ariaLabel}>
        <span className={swatchCls} style={{ background: color }} />
        {compact ? <CompactChevron /> : <ChevronDown size={12} />}
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown nce-rtb__dropdown--colors" role="menu">
          <PaletteColorGrid paletteColors={paletteColors} activeHex={color} onSelect={onSelect} onDone={picker.close} />
        </div>
      )}
    </div>
  )
}

export function StrokeWeightPicker({ picker, pickerKey, strokeWidth, weights, weightLabel, onSelect }) {
  const isOpen = picker.openKey === pickerKey
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef(pickerKey)}>
      <button
        type="button"
        className={`nce-rtb__picker-btn nce-rtb__picker-btn--compact${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle(pickerKey)}
        title={`Stroke weight: ${weightLabel} (${strokeWidth}px)`}
        aria-label={`Stroke weight, ${weightLabel}`}
      >
        <ArrowWeightGlyph strokePx={strokeWidth} />
        <CompactChevron />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {weights.map((w) => (
            <button key={w} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(w)}>
              <span>{w}px</span>
              {strokeWidth === w && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function StrokeDashPicker({ picker, pickerKey, dash, onSelect }) {
  const isOpen = picker.openKey === pickerKey
  const dashLabel = labelForDash(dash)
  return (
    <div className="nce-rtb__picker" ref={picker.bindRef(pickerKey)}>
      <button
        type="button"
        className={`nce-rtb__picker-btn nce-rtb__picker-btn--compact${isOpen ? ' nce-rtb__picker-btn--open' : ''}`}
        onClick={() => picker.toggle(pickerKey)}
        title={`Line style: ${dashLabel}`}
        aria-label={`Line style, ${dashLabel}`}
      >
        <ArrowDashGlyph dash={dash} />
        <CompactChevron />
      </button>
      {isOpen && (
        <div className="nce-rtb__dropdown" role="menu">
          {ARROW_DASH_OPTS.map((d) => (
            <button key={d.id} type="button" className="nce-rtb__dropdown-item nce-rtb__dropdown-item--row" onClick={() => onSelect(d.id)}>
              <ArrowDashGlyph dash={d.id} />
              <span>{d.label}</span>
              {dash === d.id && <Check size={14} className="nce-rtb__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
