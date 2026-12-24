/**
 * Variant A — "Figma Inspector"
 * Compact panel with inline editable fields, Figma-style density.
 * Click any number to edit; arrow keys / scroll to nudge.
 */
import { useState, useRef, useEffect } from 'react'
import { AlignLeft, AlignCenter, AlignRight } from 'lucide-react'
import {
  useStylePopoverLogic,
  FONT_FAMILIES,
} from './useStylePopoverLogic'
import { EditableNumber, StrokeWidthControl } from './StrokeWidthControl'
import { ColorPickerPanel } from '../../components/ui/ColorPicker.jsx'
import { useCanvasStore } from '../core/store'
import { history } from '../core/history'
import { normalizeLayout } from '../layout/flowLayout'

function FontChip({ currentFont, onSelect }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [open])

  const current = FONT_FAMILIES.find(f => f.id === currentFont || f.css === currentFont) || FONT_FAMILIES[1]

  return (
    <div ref={ref} className="nce-spa__font-chip-wrap">
      <button
        className={`nce-spa__font-chip${open ? ' nce-spa__font-chip--open' : ''}`}
        style={{ fontFamily: current.css }}
        onClick={() => setOpen(o => !o)}
      >
        {current.label}
      </button>
      {open && (
        <div className="nce-spa__font-dropdown">
          {FONT_FAMILIES.map(f => (
            <button
              key={f.id}
              className={`nce-spa__font-option${f.id === current.id ? ' nce-spa__font-option--active' : ''}`}
              style={{ fontFamily: f.css }}
              onClick={() => { onSelect(f.id); setOpen(false) }}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const LAYOUT_MODES = [
  { id: 'none', label: 'Free', title: 'Free: children stay where you put them' },
  { id: 'column', label: 'Stack', title: 'Stack: top to bottom' },
  { id: 'row', label: 'Row', title: 'Row: left to right' },
  { id: 'grid', label: 'Grid', title: 'Grid of equal columns' },
]

/** One undoable props change on a set of shapes. */
function commitProps(updates, label) {
  const store = useCanvasStore.getState()
  const before = updates.map(({ id }) => ({ id, props: store.shapes[id]?.props })).filter(u => u.props)
  history.execute({
    label,
    apply: () => useCanvasStore.getState().updateShapes(updates.map(({ id, props }) => ({ id, props: { ...useCanvasStore.getState().shapes[id]?.props, ...props } }))),
    // Props merge on update, so keys the change added are cleared explicitly.
    revert: () => useCanvasStore.getState().updateShapes(before.map(({ id, props }) => {
      const now = useCanvasStore.getState().shapes[id]?.props || {}
      const cleared = Object.fromEntries(Object.keys(now).filter(k => !(k in props)).map(k => [k, undefined]))
      return { id, props: { ...cleared, ...props } }
    })),
  })
}

let cachedLayoutTarget = null

function sameLayoutTarget(a, b) {
  return Boolean(
    a && b
    && a.id === b.id
    && a.type === b.type
    && a.parentId === b.parentId
    && a.rawLayout === b.rawLayout
    && a.rawParentLayout === b.rawParentLayout
    && a.rawLayoutItem === b.rawLayoutItem
  )
}

function resolveParentLayout(shapes, parentId) {
  const parent = parentId ? shapes[parentId] : null
  const rawParentLayout = parent?.props?.layout ?? null
  return {
    rawParentLayout,
    parentLayout: rawParentLayout ? normalizeLayout(rawParentLayout) : null,
  }
}

export function selectLayoutTarget(state) {
  if (state.selectedIds.size !== 1) {
    cachedLayoutTarget = null
    return null
  }
  const [id] = state.selectedIds
  const shape = state.shapes[id]
  if (!shape) {
    cachedLayoutTarget = null
    return null
  }
  const { rawParentLayout, parentLayout } = resolveParentLayout(state.shapes, shape.parentId)
  if (shape.type !== 'frame' && parentLayout?.mode !== 'grid') {
    cachedLayoutTarget = null
    return null
  }
  const rawLayout = shape.type === 'frame' ? (shape.props?.layout ?? null) : null
  const rawLayoutItem = shape.props?.layoutItem ?? null
  const next = {
    id: shape.id,
    type: shape.type,
    parentId: shape.parentId ?? null,
    rawLayout,
    rawParentLayout,
    rawLayoutItem,
    layout: shape.type === 'frame' ? normalizeLayout(rawLayout) : null,
    parentLayout,
  }
  if (sameLayoutTarget(cachedLayoutTarget, next)) return cachedLayoutTarget
  cachedLayoutTarget = next
  return next
}

function layoutModeFor(layout) {
  if (!layout) return 'none'
  if (layout.mode === 'grid' || layout.mode === 'multiples') return 'grid'
  return layout.direction
}

/**
 * Layout for a frame (stack or grid, gap, padding, columns) and, for a shape
 * inside a grid, how many columns it spans. The canvas keeps it laid out
 * (layout/layoutController.js).
 */
function LayoutSection({ EditableNumber }) {
  const target = useCanvasStore(selectLayoutTarget)
  if (!target) return null
  const { id, type, rawLayout, rawLayoutItem, layout, parentLayout } = target
  // A set (multiples) shows as a grid: its columns are the most per row.
  const gridLike = layout?.mode === 'grid' || layout?.mode === 'multiples'
  const modeId = layoutModeFor(layout)
  const setLayout = (patch) => {
    const base = rawLayout && typeof rawLayout === 'object' ? rawLayout : {}
    commitProps([{ id, props: { layout: { ...base, ...patch } } }], 'Change layout')
  }
  const setMode = (mode) => {
    // A set shows as Grid. Clicking the highlighted Grid keeps it a set
    // (shared size, slot rows, filling columns); only Free, Stack or Row leave it.
    if (mode === 'grid' && layout?.mode === 'multiples') return
    if (mode === 'none') return commitProps([{ id, props: { layout: null } }], 'Remove layout')
    const base = rawLayout && typeof rawLayout === 'object' ? rawLayout : { gap: 16, padding: 24 }
    const next = mode === 'grid'
      ? { ...base, mode: 'grid', columns: base.columns || 2 }
      : { ...base, mode: 'stack', direction: mode }
    // A new layout follows the frame's size; stacks and grids hug in height.
    commitProps([{ id, props: { layout: { hug: true, ...next } } }], 'Add layout')
  }
  const span = rawLayoutItem?.span || 1

  return (
    <>
      <div className="nce-spa__divider" />
      <div className="nce-spa__section" data-testid="layout-section">
        {type === 'frame' && (
          <>
            <div className="nce-spa__prop-row">
              <span className="nce-spa__prop-label">Layout</span>
              <div className="nce-spa__shadow-toggle">
                {LAYOUT_MODES.map(m => (
                  <button
                    key={m.id}
                    className={`nce-spa__shadow-btn${modeId === m.id ? ' nce-spa__shadow-btn--active' : ''}`}
                    title={m.id === 'grid' && layout?.mode === 'multiples' ? 'Set: members share one size and line up row by row' : m.title}
                    data-layout-mode={m.id}
                    onClick={() => setMode(m.id)}
                  >{m.label}</button>
                ))}
              </div>
            </div>
            {layout && (
              <div className="nce-spa__prop-row nce-spa__prop-row--mt nce-spa__layout-row">
                {gridLike && (
                  <>
                    <span className="nce-spa__prop-label">Cols</span>
                    <EditableNumber value={layout.columns} min={1} max={12} width={32} label="Columns" onChange={(v) => setLayout({ columns: v })} />
                  </>
                )}
                <span className="nce-spa__prop-label">Gap</span>
                <EditableNumber value={layout.gap} min={0} max={400} width={36} label="Gap" onChange={(v) => setLayout({ gap: v, rowGap: v, columnGap: v })} />
                <span className="nce-spa__prop-label">Pad</span>
                <EditableNumber value={layout.padding[0]} min={0} max={400} width={36} label="Padding" onChange={(v) => setLayout({ padding: v })} />
              </div>
            )}
          </>
        )}
        {parentLayout?.mode === 'grid' && (
          <div className={`nce-spa__prop-row${type === 'frame' ? ' nce-spa__prop-row--mt' : ''}`}>
            <span className="nce-spa__prop-label">Span</span>
            <EditableNumber
              value={span}
              min={1}
              max={parentLayout.columns}
              width={32}
              label="Column span"
              onChange={(v) => commitProps([{ id, props: { layoutItem: { ...(rawLayoutItem || {}), span: v } } }], 'Change span')}
            />
            <span className="nce-spa__prop-label">of {parentLayout.columns}</span>
          </div>
        )}
      </div>
    </>
  )
}

function strokeVariantFor(currentTool, selectedShapes) {
  if (currentTool === 'draw') return 'pen'
  if (currentTool === 'highlight') return 'highlight'
  const drawShape = selectedShapes?.find(s => s.type === 'draw')
  if (drawShape) return drawShape.props?.tool === 'highlight' ? 'highlight' : 'pen'
  return 'line'
}

export function StylePopoverA({ anchorRef, onClose }) {
  const logic = useStylePopoverLogic()
  const popRef = useRef(null)

  useEffect(() => {
    const handler = (e) => {
      if (popRef.current?.contains(e.target)) return
      if (anchorRef?.current?.contains(e.target)) return
      onClose()
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [onClose, anchorRef])

  const {
    style, resolvedActiveColor, paletteColors,
    allowTransparent, isTransparent, noneLabel,
    applyProp, applyColor, applyTransparent,
    applyStroke, toggleFillMode,
    hasText, showStrokeControls, hasColorizable, showPrimitiveFill,
    strokeSizes, activeStroke, opacityPct, noFill,
    hasShadowable, hasShadow,
  } = logic

  const ALIGN_ICONS = { left: AlignLeft, center: AlignCenter, right: AlignRight }

  return (
    <div
      ref={popRef}
      className="nce-toolbar-popover nce-spa"
      onPointerDown={e => e.stopPropagation()}
    >
      {/* Color */}
      <div className="nce-spa__section">
        <ColorPickerPanel
          compact
          swatchClassName="nce-spa__swatch"
          value={resolvedActiveColor}
          palette={paletteColors}
          allowNone={allowTransparent}
          isNone={isTransparent}
          noneLabel={noneLabel}
          onSelectNone={applyTransparent}
          onChange={applyColor}
        />
      </div>

      {/* Opacity + Shadow row */}
      {(hasColorizable || hasShadowable) && (
        <>
          <div className="nce-spa__divider" />
          <div className="nce-spa__section">
            {hasColorizable && (
              <div className="nce-spa__prop-row">
                <span className="nce-spa__prop-label">Opacity</span>
                <EditableNumber
                  value={opacityPct}
                  min={0}
                  max={100}
                  step={5}
                  unit="%"
                  width={44}
                  label="Opacity"
                  onChange={(v) => applyProp('opacity', v / 100)}
                />
              </div>
            )}
            {hasShadowable && (
              <div className="nce-spa__prop-row nce-spa__prop-row--mt">
                <span className="nce-spa__prop-label">Shadow</span>
                <div className="nce-spa__shadow-toggle">
                  <button
                    className={`nce-spa__shadow-btn${hasShadow ? ' nce-spa__shadow-btn--active' : ''}`}
                    onClick={() => applyProp('shadow', true)}
                    title="Shadow on"
                  >On</button>
                  <button
                    className={`nce-spa__shadow-btn${!hasShadow ? ' nce-spa__shadow-btn--active' : ''}`}
                    onClick={() => applyProp('shadow', false)}
                    title="Shadow off"
                  >Off</button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Type — font chip + editable size + align */}
      {hasText && (
        <>
          <div className="nce-spa__divider" />
          <div className="nce-spa__section">
            <div className="nce-spa__prop-row">
              <FontChip
                currentFont={style.fontFamily ?? 'serif'}
                onSelect={(id) => applyProp('fontFamily', id)}
              />
              <EditableNumber
                value={style.fontSize ?? 18}
                min={8}
                max={200}
                step={1}
                width={36}
                label="Font size"
                onChange={(v) => applyProp('fontSize', v)}
              />
              <div className="nce-spa__align-group">
                {['left', 'center', 'right'].map(a => {
                  const Icon = ALIGN_ICONS[a]
                  return (
                    <button
                      key={a}
                      className={`nce-spa__align-btn${style.textAlign === a ? ' nce-spa__align-btn--active' : ''}`}
                      title={a}
                      onClick={() => applyProp('textAlign', a)}
                    >
                      <Icon size={14} />
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Stroke */}
      {showStrokeControls && (
        <>
          <div className="nce-spa__divider" />
          <div className="nce-spa__section">
            <StrokeWidthControl
              label="Stroke"
              variant={strokeVariantFor(logic.currentTool, logic.selectedShapes)}
              value={activeStroke}
              sizes={strokeSizes}
              min={0}
              max={100}
              onChange={applyStroke}
            />
          </div>
        </>
      )}

      <LayoutSection EditableNumber={EditableNumber} />

      {/* Fill mode */}
      {showPrimitiveFill && (
        <>
          <div className="nce-spa__divider" />
          <div className="nce-spa__section">
            <div className="nce-spa__prop-row">
              <span className="nce-spa__prop-label">Fill</span>
              <div className="nce-spa__fill-toggle">
                <button
                  className={`nce-spa__fill-btn${!noFill ? ' nce-spa__fill-btn--active' : ''}`}
                  onClick={() => toggleFillMode('solid')}
                  title="Solid"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2" fill="currentColor" /></svg>
                </button>
                <button
                  className={`nce-spa__fill-btn${noFill ? ' nce-spa__fill-btn--active' : ''}`}
                  onClick={() => toggleFillMode('none')}
                  title="Outline"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
