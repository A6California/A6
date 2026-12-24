/**
 * Unified Ink popover for the bottom toolbar: switch Pen / Highlighter / Eraser
 * and adjust color, eraser mode, and stroke width (matching StylePopoverA).
 */
import { useEffect, useRef } from 'react'
import { Pencil, Highlighter, Eraser } from 'lucide-react'
import { HIGHLIGHTER_COLORS } from '../utils/highlighterPalette'
import { useNativeColorPalette } from '../hooks/useNativeColorPalette'
import { useCanvasStore } from '../core/store'
import { StrokeWidthControl } from './StrokeWidthControl'

const INK_TOOLS = [
  { id: 'draw', label: 'Pen', icon: Pencil },
  { id: 'highlight', label: 'Highlight', icon: Highlighter },
  { id: 'eraser', label: 'Eraser', icon: Eraser },
]

const PEN_SIZES = [2, 4, 6, 8]
const HIGHLIGHT_SIZES = [12, 16, 20, 28]
const ERASER_SIZES = [8, 16, 24, 32]
const DEFAULT_PEN_COLOR = '#1a1a1a'

function normalizeHex(hex) {
  return typeof hex === 'string' ? hex.trim().toUpperCase() : ''
}

export function isInkSwatchActive(activeColor, swatchHex, palette = []) {
  const active = normalizeHex(activeColor)
  const swatch = normalizeHex(swatchHex)
  if (!active || !swatch) return false
  if (active === swatch) return true
  const normalizedPalette = palette.map(normalizeHex)
  if (active === '#1A1A1A' && swatch === '#1F1F1F' && !normalizedPalette.includes('#1A1A1A')) {
    return true
  }
  if (active === '#1F1F1F' && swatch === '#1A1A1A' && !normalizedPalette.includes('#1F1F1F')) {
    return true
  }
  return false
}

function focusAnchorControl(anchorRef) {
  const el = anchorRef?.current
  if (!el) return
  if (el.matches?.('button:not([disabled]), [tabindex]:not([tabindex="-1"])')) {
    el.focus?.({ preventScroll: true })
    return
  }
  el.querySelector?.('button:not([disabled])')?.focus?.({ preventScroll: true })
}

function InkColorSwatches({ toolId, activeColor, onPickColor }) {
  const paletteColors = useNativeColorPalette()

  if (toolId === 'highlight') {
    return (
      <div className="nce-ink-quick-menu__section">
        <span className="nce-ink-quick-menu__label">Color</span>
        <div className="nce-ink-quick-menu__swatches">
          {HIGHLIGHTER_COLORS.map((c) => {
            const active = isInkSwatchActive(activeColor, c.hex)
            return (
              <button
                key={c.id}
                type="button"
                className={`nce-ink-quick-menu__swatch${active ? ' nce-ink-quick-menu__swatch--active' : ''}`}
                style={{ backgroundColor: c.hex }}
                title={c.label}
                aria-label={c.label}
                aria-pressed={active}
                onClick={() => onPickColor(c.hex)}
              />
            )
          })}
        </div>
      </div>
    )
  }

  const penPalette = paletteColors.slice(1, 8)
  return (
    <div className="nce-ink-quick-menu__section">
      <span className="nce-ink-quick-menu__label">Color</span>
      <div className="nce-ink-quick-menu__swatches">
        {penPalette.map((hex, idx) => {
          const active = isInkSwatchActive(activeColor, hex, penPalette)
          return (
            <button
              key={`${idx}-${hex}`}
              type="button"
              className={`nce-ink-quick-menu__swatch${active ? ' nce-ink-quick-menu__swatch--active' : ''}`}
              style={{ backgroundColor: hex }}
              title={hex}
              aria-label={`Color ${hex}`}
              aria-pressed={active}
              onClick={() => onPickColor(hex)}
            />
          )
        })}
      </div>
    </div>
  )
}

export function InkQuickMenu({ toolId, anchorRef, onSelectTool, onClose }) {
  const popRef = useRef(null)
  const setToolStyle = useCanvasStore((s) => s.setToolStyle)
  const toolStyle = useCanvasStore((s) => s.toolStyles?.[toolId] ?? {})

  useEffect(() => {
    const handler = (e) => {
      if (popRef.current?.contains(e.target)) return
      if (anchorRef?.current?.contains(e.target)) return
      onClose()
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [onClose, anchorRef])

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation?.()
      focusAnchorControl(anchorRef)
      onClose?.()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, anchorRef])

  const sizes = toolId === 'eraser' ? ERASER_SIZES : toolId === 'highlight' ? HIGHLIGHT_SIZES : PEN_SIZES
  const defaultSize = toolId === 'eraser' ? 16 : toolId === 'highlight' ? 20 : 4
  const activeSize = Number(toolStyle.size) || defaultSize
  const activeColor = toolStyle.color ?? (toolId === 'highlight' ? HIGHLIGHTER_COLORS[0]?.hex : DEFAULT_PEN_COLOR)

  return (
    <div
      ref={popRef}
      className="nce-toolbar-popover nce-ink-quick-menu"
      data-testid="native-toolbar-ink-menu"
      role="menu"
      aria-label="Ink tools and options"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="nce-ink-quick-menu__tools" role="group" aria-label="Ink tool">
        {INK_TOOLS.map(({ id, label, icon: Icon }) => {
          const active = id === toolId
          return (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              data-testid={`native-toolbar-ink-menu-${id}`}
              className={`nce-ink-quick-menu__tool${active ? ' nce-ink-quick-menu__tool--active' : ''}`}
              onClick={() => onSelectTool?.(id)}
            >
              <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
        })}
      </div>

      {toolId === 'eraser' ? (
        <div className="nce-ink-quick-menu__section">
          <div className="nce-ink-quick-menu__row">
            <span className="nce-ink-quick-menu__label nce-ink-quick-menu__label--inline">Mode</span>
            <div className="nce-ink-quick-menu__segmented" role="group" aria-label="Eraser mode">
              <button
                type="button"
                className={`nce-ink-quick-menu__seg-btn${toolStyle.mode !== 'object' ? ' nce-ink-quick-menu__seg-btn--active' : ''}`}
                aria-pressed={toolStyle.mode !== 'object'}
                onClick={() => { onSelectTool?.('eraser'); setToolStyle('eraser', { mode: 'pixel' }) }}
              >
                Pixel
              </button>
              <button
                type="button"
                className={`nce-ink-quick-menu__seg-btn${toolStyle.mode === 'object' ? ' nce-ink-quick-menu__seg-btn--active' : ''}`}
                aria-pressed={toolStyle.mode === 'object'}
                onClick={() => { onSelectTool?.('eraser'); setToolStyle('eraser', { mode: 'object' }) }}
              >
                Object
              </button>
            </div>
          </div>
        </div>
      ) : (
        <InkColorSwatches
          toolId={toolId}
          activeColor={activeColor}
          onPickColor={(hex) => { onSelectTool?.(toolId); setToolStyle(toolId, { color: hex }) }}
        />
      )}

      <div className="nce-ink-quick-menu__section">
        <StrokeWidthControl
          label={toolId === 'eraser' ? 'Size' : 'Stroke'}
          variant={toolId === 'draw' ? 'pen' : toolId === 'highlight' ? 'highlight' : 'line'}
          value={activeSize}
          sizes={sizes}
          min={1}
          max={100}
          onChange={(sz) => { onSelectTool?.(toolId); setToolStyle(toolId, { size: sz }) }}
        />
      </div>
    </div>
  )
}
