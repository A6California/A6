/**
 * A6 Canvas Engine — Toolbar
 *
 * Bottom-center toolbar matching A6/Tldraw feature set:
 *   pointer (select, hand) | ink (draw, highlight, eraser) |
 *   marks (card, sticky, document, text) | image | comment | mind map |
 *   More (shapes + imports) | style popover | zoom controls
 *
 * Icons: lucide-react — exact same set as CustomToolbar.jsx (A6 production).
 */
import { useState, useCallback, useRef, useEffect, useMemo, useLayoutEffect } from 'react'
import {
  MousePointer2,
  Hand,
  Pencil,
  Highlighter,
  Eraser,
  ArrowRightLeft,
  Minus,
  Plus,
  Type,
  StickyNotes,
  SquareText,
  Frame,
  Network,
  ImageUp,
  FileStack,
  FileText,
  FileUp,
  LayoutGrid,
  ChevronDown,
  SlidersHorizontal,
  Square,
  Circle,
  Triangle,
  Diamond,
  Hexagon,
  Star,
  Squircle,
  SquareRoundCorner,
  Shapes,
} from 'lucide-react'
import { useCanvasStore } from '../core/store'
import { history } from '../core/history'
import { shiftLabel } from '../shortcuts'
import { ZOOM_PRESETS } from '../utils/zoomPresets'
import { useBoardBackground } from '../core/boardView'
import { readStoredNativeColorPalette } from '../utils/nativeColorPalette'
import { StylePopoverA } from './StylePopoverA'
import { InkQuickMenu } from './InkQuickMenu'
import { PointerToolMenu } from './PointerToolMenu'
import { Tooltip } from '../../components/ui/Tooltip'
import { applyMindnodeFillsWithHistory } from './applyMindnodeFillsWithHistory'
import { CANVAS_ICONS } from '../icons/canvasIconSet'
import { MessageCircleSpark } from '../icons/MessageCircleSpark'

const INK_HOLD_MS = 450

function PillShapeIcon({ size = 18 }) {
  const w = Number(size) || 18
  const h = w * 0.55
  const r = h / 2
  const x = 0
  const y = (w - h) / 2
  return (
    <svg width={w} height={w} viewBox={`0 0 ${w} ${w}`} aria-hidden>
      <rect
        x={x + 1}
        y={y}
        width={w - 2}
        height={h}
        rx={r}
        ry={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
    </svg>
  )
}

const SHAPE_LIBRARY = [
  { id: 'arrow',              label: 'Arrow',         icon: ArrowRightLeft },
  { id: 'line',               label: 'Line',          icon: Minus },
  { id: 'frame',              label: 'Frame',         icon: Frame },
  { geo: 'rectangle',        label: 'Rectangle',     icon: Square },
  { geo: 'rectangle-round',  label: 'Rounded Rect',  icon: SquareRoundCorner },
  { geo: 'pill',             label: 'Pill',          icon: PillShapeIcon },
  { geo: 'ellipse',          label: 'Ellipse',       icon: Circle },
  { geo: 'diamond',          label: 'Diamond',       icon: Diamond },
  { geo: 'triangle',         label: 'Triangle',      icon: Triangle },
  { geo: 'hexagon',          label: 'Hexagon',       icon: Hexagon },
  { geo: 'star',             label: 'Star',          icon: Star },
  { geo: 'squircle',         label: 'Squircle',      icon: Squircle },
]


const CORE_TOOLS = [
  { id: 'sticky',    icon: StickyNotes, label: 'Sticky',   shortcut: 'S' },
  { id: 'note',      icon: SquareText,  label: 'Card',     shortcut: 'N' },
  { id: 'document',  icon: FileText,    label: 'Document', shortcut: 'W' },
  { id: 'text',      icon: Type,        label: 'Text',     shortcut: 'T' },
  { id: 'image',     icon: ImageUp,     label: 'Image',    shortcut: null, action: 'upload-image' },
  { id: 'comment',   icon: MessageCircleSpark, label: 'Comment', shortcut: 'C' },
  { id: 'mindmap',   icon: Network,     label: 'Mind map', shortcut: 'M' },
]

// When the canvas is too narrow for one row, these move into the More menu,
// first entry first. Pointer, More and zoom always stay on the bar.
const COLLAPSE_ORDER = ['mindmap', 'image', 'comment', 'marks', 'ink', 'style']
// Matches the `max-width: calc(100% - 24px)` margin on `.nce-toolbar`.
const TOOLBAR_SIDE_MARGIN = 24

function px(value) {
  return Number.parseFloat(value) || 0
}

/** Width the bar needs to hold its current items on one row. */
function measureToolbarNaturalWidth(bar) {
  const cs = getComputedStyle(bar)
  let width = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth)
  let items = 0
  for (const el of bar.children) {
    const ecs = getComputedStyle(el)
    if (ecs.display === 'none' || ecs.position === 'absolute' || ecs.position === 'fixed') continue
    width += el.getBoundingClientRect().width + px(ecs.marginLeft) + px(ecs.marginRight)
    items += 1
  }
  return width + px(cs.columnGap) * Math.max(0, items - 1)
}

const POINTER_CYCLE = ['select', 'hand']
const INK_CYCLE = ['draw', 'highlight', 'eraser']
const MARK_CYCLE = ['note', 'sticky', 'document', 'text']
const VISIBLE_CORE_TOOLS = CORE_TOOLS.filter((tool) => !MARK_CYCLE.includes(tool.id))

const TOOL_BY_ID = {
  select: { id: 'select', icon: MousePointer2, label: 'Pointer', shortcut: 'V' },
  hand: { id: 'hand', icon: Hand, label: 'Hand', shortcut: 'H' },
  draw: { id: 'draw', icon: Pencil, label: 'Pen', shortcut: 'D' },
  highlight: { id: 'highlight', icon: Highlighter, label: 'Highlighter', shortcut: 'D' },
  eraser: { id: 'eraser', icon: Eraser, label: 'Eraser', shortcut: 'E' },
  note: { id: 'note', icon: SquareText, label: 'Card', shortcut: 'N' },
  sticky: { id: 'sticky', icon: StickyNotes, label: 'Sticky', shortcut: 'S' },
  document: { id: 'document', icon: FileText, label: 'Document', shortcut: 'W' },
  text: { id: 'text', icon: Type, label: 'Text', shortcut: 'T' },
}

const TEXT_FONTS = ['serif', 'sans', 'mono']
const TEXT_ALIGNS = ['left', 'center', 'right']
const TEXT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 40]
const STROKE_SIZES_CONTEXT_DRAW = [2, 4, 6, 8, 12, 20]
const STROKE_SIZES_CONTEXT_SHAPES = [1, 1.5, 2.5, 4, 6, 8]
const TEXT_STYLE_SHAPE_TYPES = new Set(['note', 'text', 'document'])
function isTypingTarget(el) {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'hidden', 'range', 'color', 'image'].includes(type)
  }
  return !!el.isContentEditable
}

function nextFromList(values, current, direction = 1) {
  const len = values.length
  if (!len) return current
  const idx = values.indexOf(current)
  const start = idx >= 0 ? idx : 0
  const next = (start + direction + len) % len
  return values[next]
}

/** Step monotonically to the nearest smaller or larger preset, clamped at bounds. */
export function stepNumericPreset(values, current, direction) {
  if (!values.length) return current
  const num = Number(current)
  if (!Number.isFinite(num)) return values[0]
  if (direction > 0) return values.find((v) => v > num) ?? values[values.length - 1]
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] < num) return values[i]
  }
  return values[0]
}

function getSelectionColor(shapes) {
  const palette = readStoredNativeColorPalette()
  const fallback = palette[0] ?? '#1F1F1F'
  const s = shapes[0]
  if (!s) return fallback
  if (s.type === 'document' && typeof s.props?.background === 'string') return s.props.background
  if (s.type === 'frame' && typeof s.props?.background === 'string') return s.props.background
  if (typeof s.props?.color === 'string') return s.props.color
  if (typeof s.props?.fill === 'string') return s.props.fill
  return fallback
}

function toolStyleKeyForShape(shape) {
  if (!shape) return null
  if (shape.type === 'note') return shape.props?.variant === 'sticky' ? 'sticky' : 'note'
  if (shape.type === 'text') return 'text'
  if (shape.type === 'document') return 'document'
  if (shape.type === 'draw') return shape.props?.tool === 'highlight' ? 'highlight' : 'draw'
  if (shape.type === 'arrow') return 'arrow'
  if (shape.type === 'line') return 'line'
  if (shape.type === 'primitive') return 'primitive'
  if (shape.type === 'frame') return 'frame'
  return null
}

const GRID_MODE_LABELS = {
  cells: 'Cells',
  off: 'Off',
  dots: 'Dots',
  page: 'A6 page',
  pages: 'A6 grid',
}

function gridModeLabel(mode) {
  return GRID_MODE_LABELS[mode] || 'Off'
}

function GridModeIcon({ mode }) {
  if (mode === 'page') {
    // Single A6 page silhouette
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <rect x="4" y="1.5" width="6" height="11" rx="1" fill="currentColor" opacity="0.18" stroke="currentColor" strokeWidth="1" />
      </svg>
    )
  }
  if (mode === 'pages') {
    // 2×3 grid of A6 pages
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        {[1, 5.5, 10].map((x) => [1.5, 7.5].map((y) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="3" height="5" rx="0.5" fill="currentColor" opacity="0.18" stroke="currentColor" strokeWidth="0.85" />
        )))}
      </svg>
    )
  }
  if (mode === 'dots') {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        {[2, 7, 12].map((x) => [2, 7, 12].map((y) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="1.05" fill="currentColor" />
        )))}
      </svg>
    )
  }
  if (mode === 'off') {
    return (
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <rect x="1.5" y="1.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
        <line x1="2.2" y1="11.8" x2="11.8" y2="2.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      <rect x="1.5" y="1.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <line x1="5" y1="1.8" x2="5" y2="12.2" stroke="currentColor" strokeWidth="1.1" />
      <line x1="9" y1="1.8" x2="9" y2="12.2" stroke="currentColor" strokeWidth="1.1" />
      <line x1="1.8" y1="5" x2="12.2" y2="5" stroke="currentColor" strokeWidth="1.1" />
      <line x1="1.8" y1="9" x2="12.2" y2="9" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

function ShapesPalettePopover({ onSelect, onClose, anchorRef, currentTool, onPdfImport, onTranscriptImport, onPickIcon, overflowTools = [] }) {
  const popRef = useRef(null)
  const [showIconPicker, setShowIconPicker] = useState(false)
  const setToolStyle = useCanvasStore(s => s.setToolStyle)

  useEffect(() => {
    const handler = (e) => {
      if (popRef.current && !popRef.current.contains(e.target) &&
          anchorRef.current && !anchorRef.current.contains(e.target)) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [onClose, anchorRef])

  return (
    <div ref={popRef} className="nce-toolbar-popover nce-shapes-palette nce-shapes-palette--wide" aria-label="More tools">
      <p className="nce-shapes-palette__title">More tools</p>
      {overflowTools.map((tool) => {
        const Icon = tool.icon
        return (
          <button
            key={tool.id}
            type="button"
            data-testid={`native-toolbar-overflow-${tool.id}`}
            className={`nce-shapes-palette__btn${tool.active ? ' nce-shapes-palette__btn--active' : ''}`}
            title={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
            aria-pressed={tool.active}
            onClick={() => {
              onClose()
              tool.onSelect()
            }}
          >
            <Icon size={18} strokeWidth={1.8} />
            <span className="nce-shapes-palette__label">{tool.label}</span>
          </button>
        )
      })}
      {overflowTools.length > 0 && <div className="nce-shapes-palette__sep" />}
      {SHAPE_LIBRARY.map((s) => {
        const Icon = s.icon
        const key = s.id || s.geo
        const toolId = s.id || `primitive-${s.geo}`
        const active = currentTool === toolId
        return (
          <button
            key={key}
            type="button"
            className={`nce-shapes-palette__btn${active ? ' nce-shapes-palette__btn--active' : ''}`}
            title={s.label}
            aria-pressed={active}
            onClick={() => {
              onSelect(toolId)
              onClose()
            }}
          >
            <Icon size={18} strokeWidth={1.8} />
            <span className="nce-shapes-palette__label">{s.label}</span>
          </button>
        )
      })}
      <div className="nce-shapes-palette__imports">
        <button
          type="button"
          className="nce-shapes-palette__btn nce-shapes-palette__btn--import"
          title="Import PDF (up to 30 pages)"
          onClick={() => {
            onPdfImport?.()
            onClose()
          }}
        >
          <FileStack size={15} strokeWidth={1.8} />
          <span className="nce-shapes-palette__label">PDFs</span>
        </button>
        <button
          type="button"
          className="nce-shapes-palette__btn nce-shapes-palette__btn--import"
          title="Import meeting transcript (.txt, .vtt, .json, .srt, .md)"
          onClick={() => {
            onTranscriptImport?.()
            onClose()
          }}
        >
          <FileUp size={15} strokeWidth={1.8} />
          <span className="nce-shapes-palette__label">Docs</span>
        </button>
        <button
          className={`nce-shapes-palette__btn nce-shapes-palette__btn--import${showIconPicker ? ' nce-shapes-palette__btn--active' : ''}`}
          type="button"
          data-testid="native-icon-picker-btn"
          title="Place a Lucide icon on the canvas"
          aria-expanded={showIconPicker}
          onClick={() => setShowIconPicker((open) => !open)}
        >
          <LayoutGrid size={15} strokeWidth={1.8} />
          <span className="nce-shapes-palette__label">Icons</span>
        </button>
      </div>
      {showIconPicker ? (
        <div className="nce-icon-picker" role="listbox" aria-label="Canvas icons" data-testid="native-icon-picker">
          {CANVAS_ICONS.map((entry) => {
            const Icon = entry.Icon
            return (
              <button
                key={entry.id}
                type="button"
                role="option"
                className="nce-icon-picker__btn"
                title={entry.label}
                aria-label={entry.label}
                data-testid={`native-icon-${entry.id}`}
                onClick={() => {
                  setToolStyle?.('primitive', { icon: entry.id })
                  onPickIcon?.(entry.id)
                  onSelect('primitive-icon')
                  onClose()
                }}
              >
                <Icon size={17} strokeWidth={1.85} />
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function ZoomMenuPopover({ anchorRef, onClose, viewportW, viewportH }) {
  const popRef = useRef(null)
  const zoomToFit = useCanvasStore(s => s.zoomToFit)
  const zoomToShapes = useCanvasStore(s => s.zoomToShapes)
  const zoomToPreset = useCanvasStore(s => s.zoomToPreset)
  const animatedZoomStep = useCanvasStore(s => s.animatedZoomStep)
  const cameraZ = useCanvasStore(s => s.camera.z)
  const gridMode = useBoardBackground(s => s.mode)
  const cycleGridMode = useBoardBackground(s => s.cycle)

  const hk = useMemo(() => {
    const shift = shiftLabel()
    return {
      fitLine: `${shift}1`,
      selLine: `${shift}2`,
      preset100: `${shift}3`,
      gridLine: `${shift}G`,
    }
  }, [])

  useLayoutEffect(() => {
    const root = popRef.current
    if (!root) return
    const first = root.querySelector('button')
    first?.focus()
  }, [])

  useEffect(() => {
    const root = popRef.current
    if (!root) return
    const focusables = () => [...root.querySelectorAll('button')]
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        anchorRef.current?.focus?.()
        return
      }
      const items = focusables()
      if (items.length === 0) return
      const pos = items.indexOf(document.activeElement)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const next = pos < 0 ? 0 : Math.min(pos + 1, items.length - 1)
        items[next]?.focus()
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        const prev = pos < 0 ? items.length - 1 : Math.max(pos - 1, 0)
        items[prev]?.focus()
      }
    }
    root.addEventListener('keydown', onKeyDown)
    return () => root.removeEventListener('keydown', onKeyDown)
  }, [anchorRef, onClose])

  useEffect(() => {
    const handler = (e) => {
      if (popRef.current && !popRef.current.contains(e.target) &&
          anchorRef.current && !anchorRef.current.contains(e.target)) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [onClose, anchorRef])

  const pct = (z) => Math.round(z * 100)
  const isActive = (z) => Math.abs(cameraZ - z) < 0.009

  return (
    <div ref={popRef} className="nce-toolbar-popover nce-zoom-popover" role="menu" aria-label="Zoom">
      <div className="nce-zoom-popover__stepper" role="group" aria-label="Zoom in or out">
        <button
          type="button"
          className="nce-zoom-popover__stepper-btn"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => animatedZoomStep(1, null, null, viewportW, viewportH)}
        >
          <Minus size={14} strokeWidth={1.9} aria-hidden />
        </button>
        <button
          type="button"
          className="nce-zoom-popover__readout"
          title={`Reset zoom to 100% (${hk.preset100})`}
          onClick={() => { zoomToPreset(1, viewportW, viewportH); onClose() }}
        >
          {pct(cameraZ)}%
        </button>
        <button
          type="button"
          className="nce-zoom-popover__stepper-btn"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => animatedZoomStep(-1, null, null, viewportW, viewportH)}
        >
          <Plus size={14} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      <div className="nce-zoom-popover__presets" role="group" aria-label="Zoom presets">
        {ZOOM_PRESETS.map((z) => (
          <button
            key={z}
            type="button"
            role="menuitem"
            className={`nce-zoom-popover__preset${isActive(z) ? ' nce-zoom-popover__preset--active' : ''}`}
            title={Math.abs(z - 1) < 1e-9 ? `100% (${hk.preset100})` : `${pct(z)}%`}
            onClick={() => { zoomToPreset(z, viewportW, viewportH); onClose() }}
          >
            {pct(z)}%
          </button>
        ))}
      </div>
      <div className="nce-zoom-popover__sep" />
      <button
        type="button"
        className="nce-zoom-popover__action"
        onClick={() => { zoomToFit(viewportW, viewportH); onClose() }}
      >
        <span className="nce-zoom-popover__action-label">Fit all</span>
        <span className="nce-zoom-popover__opt-kbd">{hk.fitLine}</span>
      </button>
      <button
        type="button"
        className="nce-zoom-popover__action"
        onClick={() => {
          const ids = [...useCanvasStore.getState().selectedIds]
          if (ids.length) zoomToShapes(ids, viewportW, viewportH)
          else zoomToFit(viewportW, viewportH)
          onClose()
        }}
      >
        <span className="nce-zoom-popover__action-label">Fit selection</span>
        <span className="nce-zoom-popover__opt-kbd">{hk.selLine}</span>
      </button>
      <button
        type="button"
        className="nce-zoom-popover__action"
        onClick={() => cycleGridMode()}
      >
        <span className="nce-zoom-popover__action-label nce-zoom-popover__action-label--icon">
          <GridModeIcon mode={gridMode} />
          <span>Grid: {gridModeLabel(gridMode)}</span>
        </span>
        <span className="nce-zoom-popover__opt-kbd">{hk.gridLine}</span>
      </button>
    </div>
  )
}

const SPLIT_COLLAPSE_IDS = new Set(['ink', 'marks'])

function collapsedWidthEstimate(count, singleStep, splitStep) {
  let sum = 0
  for (let i = 0; i < count; i += 1) {
    sum += SPLIT_COLLAPSE_IDS.has(COLLAPSE_ORDER[i]) ? splitStep : singleStep
  }
  return sum
}

function SplitToolGroup({
  testId,
  label,
  tooltip,
  shortcut,
  chevronLabel,
  icon: Icon,
  active,
  menuOpen,
  btnRef,
  onActivate,
  onToggleMenu,
  onOpenMenu,
  menu,
}) {
  const anchorRef = useRef(null)
  const holdTimer = useRef(null)
  const holdOpened = useRef(false)

  const cancelHold = useCallback(() => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
  }, [])

  const startHold = useCallback(() => {
    cancelHold()
    holdOpened.current = false
    holdTimer.current = setTimeout(() => {
      holdOpened.current = true
      onOpenMenu()
    }, INK_HOLD_MS)
  }, [cancelHold, onOpenMenu])

  useEffect(() => () => cancelHold(), [cancelHold])

  return (
    <div ref={anchorRef} className="nce-toolbar__menu-anchor">
      <div className={`nce-toolbar__split${active ? ' nce-toolbar__split--active' : ''}${menuOpen ? ' nce-toolbar__split--open' : ''}`}>
        <Tooltip content={tooltip} shortcut={shortcut}>
          <button
            ref={btnRef}
            type="button"
            data-testid={testId}
            className={`nce-toolbar__btn nce-toolbar__split-main${active ? ' nce-toolbar__btn--active' : ''}`}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              startHold()
            }}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onClick={() => {
              if (holdOpened.current) {
                holdOpened.current = false
                return
              }
              if (!active) {
                onActivate()
                return
              }
              onToggleMenu()
            }}
            aria-pressed={active}
            aria-label={label}
          >
            <Icon size={18} strokeWidth={1.8} />
          </button>
        </Tooltip>
        <button
          type="button"
          data-testid={`${testId}-chevron`}
          className={`nce-toolbar__split-chevron${menuOpen ? ' nce-toolbar__split-chevron--open' : ''}`}
          aria-label={chevronLabel}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          onClick={onToggleMenu}
        >
          <ChevronDown size={11} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      {menuOpen ? menu(anchorRef) : null}
    </div>
  )
}

const COLOR_PROP_TYPES = new Set(['note', 'text', 'arrow', 'line', 'draw'])
const STROKE_SHAPE_TYPES = new Set(['primitive', 'arrow', 'line'])

function colorPatchForToolbarShape(s, hex) {
  const toolKey = toolStyleKeyForShape(s)
  if (COLOR_PROP_TYPES.has(s.type)) return { id: s.id, patch: { color: hex }, toolKey }
  if (s.type === 'document') return { id: s.id, patch: { background: hex }, toolKey: 'document' }
  if (s.type === 'primitive') return { id: s.id, patch: { fill: hex }, toolKey: 'primitive' }
  if (s.type === 'frame') return { id: s.id, patch: { background: hex, colorTint: `${hex}22` }, toolKey: 'frame' }
  return null
}

function capturePrevProps(props, patch) {
  const prev = {}
  for (const key of Object.keys(patch)) prev[key] = props?.[key]
  return prev
}

function patchChangesProps(props, patch) {
  return Object.keys(patch).some((key) => props?.[key] !== patch[key])
}

function applyToolbarPropEntries(entries, useNext, setToolStyle) {
  const st = useCanvasStore.getState()
  const updates = []
  for (const entry of entries) {
    const shape = st.shapes[entry.id]
    if (!shape || shape.locked) continue
    const vals = useNext ? entry.patch : entry.prev
    updates.push({ id: entry.id, props: vals })
    if (useNext && entry.toolKey) setToolStyle?.(entry.toolKey, entry.patch)
  }
  if (updates.length) st.updateShapes(updates)
}

function commitToolbarPropPatches(patches, label, setToolStyle) {
  const { shapes } = useCanvasStore.getState()
  const entries = []
  for (const item of patches) {
    const shape = shapes[item.id]
    if (!shape || shape.locked || !patchChangesProps(shape.props, item.patch)) continue
    entries.push({ ...item, prev: capturePrevProps(shape.props, item.patch) })
  }
  if (!entries.length) return false
  history.execute({
    label,
    apply: () => applyToolbarPropEntries(entries, true, setToolStyle),
    revert: () => applyToolbarPropEntries(entries, false, setToolStyle),
  })
  return true
}

function applyColorToSelected(hex, setToolStyle) {
  const { selectedIds, shapes } = useCanvasStore.getState()
  const patches = []
  const mindTargets = []
  for (const id of selectedIds) {
    const s = shapes[id]
    if (!s || s.locked) continue
    if (s.type === 'mindnode') {
      mindTargets.push({ id: s.id, prev: s.props?.fill })
      continue
    }
    const spec = colorPatchForToolbarShape(s, hex)
    if (spec) patches.push(spec)
  }
  if (patches.length && mindTargets.length) {
    history.transact('Color shapes', () => {
      commitToolbarPropPatches(patches, 'Color shapes', setToolStyle)
      applyMindnodeFillsWithHistory(mindTargets, hex)
    })
    return
  }
  if (patches.length) commitToolbarPropPatches(patches, 'Color shapes', setToolStyle)
  if (mindTargets.length) applyMindnodeFillsWithHistory(mindTargets, hex)
}

function unlockedSelectedShapes(state = useCanvasStore.getState()) {
  return Array.from(state.selectedIds)
    .map((id) => state.shapes[id])
    .filter((s) => Boolean(s && !s.locked))
}

function cycleSelectedTextProp(prop, list, fallback, direction, setToolStyle, { step = false } = {}) {
  const state = useCanvasStore.getState()
  if (state.editingId) return
  const targets = unlockedSelectedShapes(state).filter((s) => TEXT_STYLE_SHAPE_TYPES.has(s.type))
  if (!targets.length) return
  const current = targets[0].props?.[prop] ?? fallback
  const next = step ? stepNumericPreset(list, current, direction) : nextFromList(list, current, direction)
  const patches = targets.map((s) => ({
    id: s.id,
    patch: { [prop]: next },
    toolKey: toolStyleKeyForShape(s),
  }))
  commitToolbarPropPatches(patches, 'Change text style', setToolStyle)
}

function strokePatchForShape(s, next) {
  if (s.type === 'draw') {
    return {
      id: s.id,
      patch: { size: next },
      toolKey: s.props?.tool === 'highlight' ? 'highlight' : 'draw',
    }
  }
  if (STROKE_SHAPE_TYPES.has(s.type)) {
    return { id: s.id, patch: { strokeWidth: next }, toolKey: toolStyleKeyForShape(s) }
  }
  return null
}

function cycleSelectedStrokeWidth(direction, setToolStyle) {
  const targets = unlockedSelectedShapes().filter((s) => s.type === 'draw' || STROKE_SHAPE_TYPES.has(s.type))
  if (!targets.length) return
  const strokeShape = targets[0]
  const hasDraw = targets.some((s) => s.type === 'draw')
  const cur = strokeShape.type === 'draw' ? (strokeShape.props?.size ?? 4) : (strokeShape.props?.strokeWidth ?? 2)
  const next = stepNumericPreset(hasDraw ? STROKE_SIZES_CONTEXT_DRAW : STROKE_SIZES_CONTEXT_SHAPES, cur, direction)
  const patches = targets.map((s) => strokePatchForShape(s, next)).filter(Boolean)
  commitToolbarPropPatches(patches, 'Change stroke width', setToolStyle)
}

const STYLE_SHORTCUT_BY_CODE = {
  Comma: { kind: 'color', dir: -1 },
  Period: { kind: 'color', dir: 1 },
  BracketLeft: { kind: 'size', dir: -1 },
  BracketRight: { kind: 'size', dir: 1 },
  Slash: { kind: 'align', dir: 1 },
  KeyF: { kind: 'font', dir: 1 },
}

const STYLE_SHORTCUT_BY_KEY = {
  ',': { kind: 'color', dir: -1 },
  '.': { kind: 'color', dir: 1 },
  '[': { kind: 'size', dir: -1 },
  ']': { kind: 'size', dir: 1 },
  '/': { kind: 'align', dir: 1 },
  f: { kind: 'font', dir: 1 },
}

function resolveStyleShortcutAction(e) {
  if (e.code && STYLE_SHORTCUT_BY_CODE[e.code]) return STYLE_SHORTCUT_BY_CODE[e.code]
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : ''
  return STYLE_SHORTCUT_BY_KEY[key] ?? null
}

function shouldIgnoreStyleShortcut(e, state) {
  if (!state.selectedIds.size || state.editingId) return true
  if (!e.altKey || e.metaKey || e.ctrlKey) return true
  return Boolean(document.querySelector('dialog[open]') || e.target?.closest?.('[role="separator"]') || isTypingTarget(document.activeElement))
}

export function handleToolbarStyleShortcut(e, setToolStyle) {
  const state = useCanvasStore.getState()
  if (shouldIgnoreStyleShortcut(e, state)) return
  const action = resolveStyleShortcutAction(e)
  if (!action) return

  e.preventDefault()
  const targets = unlockedSelectedShapes(state)
  if (!targets.length) return
  if (action.kind === 'color') {
    const next = nextFromList(readStoredNativeColorPalette(), getSelectionColor(targets), action.dir)
    applyColorToSelected(next, setToolStyle)
  } else if (action.kind === 'size') {
    const hasText = targets.some((s) => TEXT_STYLE_SHAPE_TYPES.has(s.type))
    if (hasText) cycleSelectedTextProp('fontSize', TEXT_SIZES, 18, action.dir, setToolStyle, { step: true })
    else cycleSelectedStrokeWidth(action.dir, setToolStyle)
  } else if (action.kind === 'align') {
    cycleSelectedTextProp('textAlign', TEXT_ALIGNS, 'left', 1, setToolStyle)
  } else if (action.kind === 'font') {
    cycleSelectedTextProp('fontFamily', TEXT_FONTS, 'sans', 1, setToolStyle)
  }
}

function buildOverflowTools({ collapsed, currentTool, showStyle, activateToolId, handleTool, setOpenMenu }) {
  const items = []
  if (collapsed.has('ink')) {
    for (const id of INK_CYCLE) {
      items.push({ ...TOOL_BY_ID[id], active: currentTool === id, onSelect: () => activateToolId(id) })
    }
  }
  if (collapsed.has('marks')) {
    for (const id of MARK_CYCLE) {
      items.push({ ...TOOL_BY_ID[id], active: currentTool === id, onSelect: () => activateToolId(id) })
    }
  }
  for (const tool of VISIBLE_CORE_TOOLS) {
    if (!collapsed.has(tool.id)) continue
    const isActionOnly = tool.action === 'upload-image' || tool.action === 'import-pdf'
    items.push({ ...tool, active: !isActionOnly && currentTool === tool.id, onSelect: () => handleTool(tool) })
  }
  if (collapsed.has('style')) {
    items.push({ id: 'style', icon: SlidersHorizontal, label: 'Style', active: showStyle, onSelect: () => setOpenMenu('style') })
  }
  return items
}

function resolveMenuAnchor(menuName, collapsed, refs) {
  if (menuName === 'shapes') return refs.shapesBtnRef
  if (menuName === 'style') return collapsed.has('style') ? refs.shapesBtnRef : refs.styleBtnRef
  if (menuName === 'zoom') return refs.zoomChipRef
  if (menuName === 'pointer') return refs.pointerBtnRef
  if (menuName === 'marks') return refs.marksBtnRef
  return refs.inkBtnRef
}

function isShapesTool(tool) {
  return Boolean(tool?.startsWith('primitive') || tool === 'arrow' || tool === 'line' || tool === 'frame')
}

function splitToolMeta(id, fallbackLabel, fallbackShortcut, groupSuffix) {
  const entry = TOOL_BY_ID[id]
  const label = entry?.label ?? fallbackLabel
  return {
    label,
    tooltip: `${label} · ${groupSuffix}`,
    shortcut: entry?.shortcut ?? fallbackShortcut,
    Icon: entry.icon,
  }
}

export function NativeToolbar({ onImageUpload, onPdfImport, onTranscriptImport, onPickIcon }) {
  const currentTool = useCanvasStore(s => s.currentTool)
  const setTool = useCanvasStore(s => s.setCurrentTool)
  const zoomPct = useCanvasStore(s => Math.round(s.camera.z * 100))
  const setToolStyle = useCanvasStore(s => s.setToolStyle)

  const [openMenu, setOpenMenu] = useState(null)
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1200,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }))
  const [collapsedCount, setCollapsedCount] = useState(0)
  const collapsedCountRef = useRef(0)
  collapsedCountRef.current = collapsedCount
  const toolbarRef = useRef(null)
  const shapesBtnRef = useRef(null)
  const styleBtnRef = useRef(null)
  const zoomChipRef = useRef(null)
  const inkBtnRef = useRef(null)
  const pointerBtnRef = useRef(null)
  const marksBtnRef = useRef(null)
  const showPalette = openMenu === 'shapes'
  const showStyle = openMenu === 'style'
  const showZoomMenu = openMenu === 'zoom'
  const toggleMenu = useCallback((name) => {
    setOpenMenu((prev) => (prev === name ? null : name))
  }, [])

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useLayoutEffect(() => {
    const bar = toolbarRef.current
    const host = bar?.parentElement
    if (!bar || !host || typeof ResizeObserver === 'undefined') return undefined
    const fit = () => {
      const gap = px(getComputedStyle(bar).columnGap)
      const singleW = shapesBtnRef.current?.getBoundingClientRect().width || 32
      const splitW = pointerBtnRef.current?.parentElement?.getBoundingClientRect().width || 44
      const singleStep = singleW + gap
      const splitStep = splitW + gap
      if (singleStep <= 0) return
      const available = host.clientWidth - TOOLBAR_SIDE_MARGIN
      const fullWidth = measureToolbarNaturalWidth(bar) + collapsedWidthEstimate(collapsedCountRef.current, singleStep, splitStep)
      let next = COLLAPSE_ORDER.length
      for (let k = 0; k <= COLLAPSE_ORDER.length; k += 1) {
        if (fullWidth - collapsedWidthEstimate(k, singleStep, splitStep) <= available + 0.5) {
          next = k
          break
        }
      }
      if (next !== collapsedCountRef.current) setCollapsedCount(next)
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(host)
    ro.observe(bar)
    if (zoomChipRef.current) ro.observe(zoomChipRef.current)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const onKeyDown = (e) => handleToolbarStyleShortcut(e, setToolStyle)
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [setToolStyle])

  const activateToolId = useCallback((toolId) => {
    setOpenMenu(null)
    setTool(toolId)
  }, [setTool])

  const handleTool = useCallback((tool) => {
    if (tool.action === 'upload-image') {
      onImageUpload?.()
      return
    }
    if (tool.action === 'import-pdf') {
      onPdfImport?.()
      return
    }
    activateToolId(tool.id)
  }, [activateToolId, onImageUpload, onPdfImport])

  const zoomShortcut = useMemo(() => {
    const s = shiftLabel()
    return `${s}1 / ${s}2 / ${s}3`
  }, [])
  const isShapesActive = isShapesTool(currentTool)
  const [lastInkTool, setLastInkTool] = useState('draw')
  const [lastPointerTool, setLastPointerTool] = useState('select')
  const [lastMarkTool, setLastMarkTool] = useState('note')
  useEffect(() => {
    if (INK_CYCLE.includes(currentTool)) setLastInkTool(currentTool)
    if (POINTER_CYCLE.includes(currentTool)) setLastPointerTool(currentTool)
    if (MARK_CYCLE.includes(currentTool)) setLastMarkTool(currentTool)
  }, [currentTool])
  // A pointer tool picked another way (V / H, Esc) leaves its menu from hanging open.
  // Only the pointer menu: the pen menu stays open while you switch pen, highlighter and eraser.
  useEffect(() => { setOpenMenu((prev) => (prev === 'pointer' ? null : prev)) }, [currentTool])
  const inkActive = INK_CYCLE.includes(currentTool) ? currentTool : lastInkTool
  const pointerActive = POINTER_CYCLE.includes(currentTool) ? currentTool : lastPointerTool
  const markActive = MARK_CYCLE.includes(currentTool) ? currentTool : lastMarkTool
  const pointerMeta = splitToolMeta(pointerActive, 'Pointer', 'V', 'Pointer, Hand')
  const inkMeta = splitToolMeta(inkActive, 'Pen', 'D', 'Pen, Highlighter, Eraser')
  const markMeta = splitToolMeta(markActive, 'Card', 'N', 'Card, Sticky, Document, Text')

  const collapsed = useMemo(() => new Set(COLLAPSE_ORDER.slice(0, collapsedCount)), [collapsedCount])
  useEffect(() => {
    setOpenMenu((prev) => {
      if (prev === 'ink' && collapsed.has('ink')) return null
      if (prev === 'marks' && collapsed.has('marks')) return null
      return prev
    })
  }, [collapsed])
  const overflowTools = useMemo(
    () => buildOverflowTools({ collapsed, currentTool, showStyle, activateToolId, handleTool, setOpenMenu }),
    [collapsed, currentTool, showStyle, activateToolId, handleTool],
  )
  const hasActiveOverflowTool = overflowTools.some((tool) => tool.active)

  const openMenuRef = useRef(null)
  openMenuRef.current = openMenu
  const collapsedRef = useRef(collapsed)
  collapsedRef.current = collapsed
  const anchorRefs = useRef({ shapesBtnRef, styleBtnRef, zoomChipRef, pointerBtnRef, marksBtnRef, inkBtnRef })

  // Registered once on mount (before CanvasRoot's parent effect) so Escape closes an open
  // toolbar popover without resetting the active drawing/placement tool back to Pointer.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || !openMenuRef.current) return
      if (document.querySelector('dialog[open]')) return
      const active = document.activeElement
      if (isTypingTarget(active)) return
      const menuName = openMenuRef.current
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setOpenMenu(null)
      resolveMenuAnchor(menuName, collapsedRef.current, anchorRefs.current)?.current?.focus?.()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    <div ref={toolbarRef} className="nce-toolbar" role="toolbar" aria-label="Canvas tools">
      <SplitToolGroup
        testId="native-toolbar-pointer"
        label={pointerMeta.label}
        tooltip={pointerMeta.tooltip}
        shortcut={pointerMeta.shortcut}
        chevronLabel="More pointer tools"
        icon={pointerMeta.Icon}
        active={POINTER_CYCLE.includes(currentTool)}
        menuOpen={openMenu === 'pointer'}
        btnRef={pointerBtnRef}
        onActivate={() => activateToolId(lastPointerTool)}
        onToggleMenu={() => toggleMenu('pointer')}
        onOpenMenu={() => setOpenMenu('pointer')}
        menu={(anchorRef) => (
          <PointerToolMenu
            tools={POINTER_CYCLE.map((id) => TOOL_BY_ID[id])}
            activeId={POINTER_CYCLE.includes(currentTool) ? currentTool : null}
            anchorRef={anchorRef}
            ariaLabel="Cursor tools"
            testIdPrefix="native-toolbar-pointer-menu"
            onPick={(id) => activateToolId(id)}
            onClose={() => setOpenMenu(null)}
          />
        )}
      />

      {!collapsed.has('ink') && (
        <SplitToolGroup
          testId="native-toolbar-ink"
          label={inkMeta.label}
          tooltip={inkMeta.tooltip}
          shortcut={inkMeta.shortcut}
          chevronLabel="Pen, highlighter, and eraser options"
          icon={inkMeta.Icon}
          active={INK_CYCLE.includes(currentTool)}
          menuOpen={openMenu === 'ink'}
          btnRef={inkBtnRef}
          onActivate={() => activateToolId(lastInkTool)}
          onToggleMenu={() => toggleMenu('ink')}
          onOpenMenu={() => {
            if (!INK_CYCLE.includes(currentTool)) setTool(inkActive)
            setOpenMenu('ink')
          }}
          menu={(anchorRef) => (
            <InkQuickMenu
              toolId={inkActive}
              anchorRef={anchorRef}
              onSelectTool={(id) => setTool(id)}
              onClose={() => setOpenMenu(null)}
            />
          )}
        />
      )}

      {!collapsed.has('marks') && (
        <SplitToolGroup
          testId="native-toolbar-marks"
          label={markMeta.label}
          tooltip={markMeta.tooltip}
          shortcut={markMeta.shortcut}
          chevronLabel="Card, sticky, document, and text options"
          icon={markMeta.Icon}
          active={MARK_CYCLE.includes(currentTool)}
          menuOpen={openMenu === 'marks'}
          btnRef={marksBtnRef}
          onActivate={() => activateToolId(lastMarkTool)}
          onToggleMenu={() => toggleMenu('marks')}
          onOpenMenu={() => setOpenMenu('marks')}
          menu={(anchorRef) => (
            <PointerToolMenu
              tools={MARK_CYCLE.map((id) => TOOL_BY_ID[id])}
              activeId={MARK_CYCLE.includes(currentTool) ? currentTool : null}
              anchorRef={anchorRef}
              ariaLabel="Notes and cards"
              testIdPrefix="native-toolbar-marks-menu"
              onPick={(id) => activateToolId(id)}
              onClose={() => setOpenMenu(null)}
            />
          )}
        />
      )}

      {VISIBLE_CORE_TOOLS.filter((tool) => !collapsed.has(tool.id)).map((tool) => {
        const Icon = tool.icon
        const isActive = currentTool === tool.id
        const isActionOnly = tool.action === 'upload-image' || tool.action === 'import-pdf'
        const pdfTitle = tool.action === 'import-pdf' ? 'Import PDF (up to 30 pages)' : undefined
        return (
          <Tooltip key={tool.id} content={pdfTitle || tool.label} shortcut={tool.shortcut || undefined}>
            <button
              type="button"
              className={`nce-toolbar__btn${isActive && !isActionOnly ? ' nce-toolbar__btn--active' : ''}`}
              onClick={() => handleTool(tool)}
              aria-pressed={isActive && !isActionOnly}
              aria-label={tool.label}
            >
              <Icon size={18} strokeWidth={1.8} />
            </button>
          </Tooltip>
        )
      })}

      <div className="nce-toolbar__divider" />

      <div className="nce-toolbar__menu-anchor">
        <Tooltip content="More">
          <button
            ref={shapesBtnRef}
            type="button"
            data-testid="native-toolbar-shapes-menu"
            className={`nce-toolbar__btn${isShapesActive || hasActiveOverflowTool ? ' nce-toolbar__btn--active' : showPalette ? ' nce-toolbar__btn--open' : ''}`}
            onClick={() => toggleMenu('shapes')}
            aria-label="More"
            aria-expanded={showPalette}
          >
            <Shapes size={18} strokeWidth={1.8} />
          </button>
        </Tooltip>

        {showPalette && (
          <ShapesPalettePopover
            anchorRef={shapesBtnRef}
            currentTool={currentTool}
            onClose={() => setOpenMenu(null)}
            onSelect={(toolId) => activateToolId(toolId)}
            onPdfImport={onPdfImport}
            onTranscriptImport={onTranscriptImport}
            onPickIcon={onPickIcon}
            overflowTools={overflowTools}
          />
        )}
        {showStyle && collapsed.has('style') && (
          <StylePopoverA anchorRef={shapesBtnRef} onClose={() => setOpenMenu(null)} />
        )}
      </div>

      {!collapsed.has('style') && (
      <div className="nce-toolbar__menu-anchor">
        <Tooltip content="Style">
          <button
            ref={styleBtnRef}
            data-testid="native-toolbar-style"
            className={`nce-toolbar__btn${showStyle ? ' nce-toolbar__btn--open' : ''}`}
            onClick={() => toggleMenu('style')}
            aria-label="Style"
            aria-expanded={showStyle}
          >
            <SlidersHorizontal size={18} strokeWidth={1.8} />
          </button>
        </Tooltip>

        {showStyle && (
          <StylePopoverA anchorRef={styleBtnRef} onClose={() => setOpenMenu(null)} />
        )}
      </div>
      )}

      <div className="nce-toolbar__divider" />

      {/* Right slot: zoom controls (grid toggle lives inside zoom popover + Shift+G shortcut) */}
      <div className="nce-toolbar__right-slot">
        <div className="nce-toolbar-zoom">
          <Tooltip content="Zoom controls" shortcut={zoomShortcut}>
            <button
              ref={zoomChipRef}
              type="button"
              className={`nce-toolbar__zoom-chip${showZoomMenu ? ' nce-toolbar__zoom-chip--open' : ''}`}
              onClick={() => toggleMenu('zoom')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && !showZoomMenu) {
                  e.preventDefault()
                  setOpenMenu('zoom')
                }
              }}
              aria-expanded={showZoomMenu}
              aria-haspopup="menu"
            >
              <span className="nce-toolbar__zoom-chip-label">{zoomPct}%</span>
              <ChevronDown size={12} strokeWidth={2.2} className={`nce-toolbar__zoom-chip-chevron${showZoomMenu ? ' nce-toolbar__zoom-chip-chevron--open' : ''}`} aria-hidden />
            </button>
          </Tooltip>
          {showZoomMenu && (
            <ZoomMenuPopover
              anchorRef={zoomChipRef}
              onClose={() => setOpenMenu(null)}
              viewportW={viewport.w}
              viewportH={viewport.h}
            />
          )}
        </div>
      </div>
    </div>
  )
}
