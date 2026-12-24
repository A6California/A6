import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Pipette, SlidersHorizontal } from 'lucide-react'
import { isLightHex } from '../../canvas-engine/utils/colorContrast.js'
import {
  OKLCH_PAPER_GRID,
  PICKER_MODE_CHANGED_EVENT,
  RECENT_COLORS_CHANGED_EVENT,
  hexToSafeOklch,
  nameForHex,
  normalizeHex,
  oklchGradient,
  pushRecentColor,
  readColorPickerMode,
  readRecentColors,
  safeOklchToHex,
} from './colorUtils.js'
import './color-picker.css'

const POPOVER_W = 252
const POPOVER_EST_H = 290
const VIEWPORT_PAD = 12

function useRecentColors() {
  const [recent, setRecent] = useState(readRecentColors)
  useEffect(() => {
    const onChange = () => setRecent(readRecentColors())
    window.addEventListener(RECENT_COLORS_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(RECENT_COLORS_CHANGED_EVENT, onChange)
  }, [])
  return recent
}

function usePreferredPickerMode() {
  const [preferred, setPreferred] = useState(readColorPickerMode)
  useEffect(() => {
    const onChange = () => setPreferred(readColorPickerMode())
    window.addEventListener(PICKER_MODE_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(PICKER_MODE_CHANGED_EVENT, onChange)
  }, [])
  return preferred
}

function PaperGrid({ activeHex, isNone, noneLabel = 'Transparent', swatchClassName = '', onPick }) {
  const activeName = isNone ? noneLabel : nameForHex(activeHex)
  const extraClass = swatchClassName ? ` ${swatchClassName}` : ''
  return (
    <div className="a6-cp__grid-section">
      <div className="a6-cp__grid-meta">
        <span className="a6-cp__grid-hint">Paper · Soft · Mid · Ink</span>
        <span className="a6-cp__grid-name">{activeName}</span>
      </div>
      <div className="a6-cp__matrix" role="radiogroup" aria-label="OKLCH paper grid">
        {OKLCH_PAPER_GRID.map(({ hex, name }) => {
          const active = !isNone && activeHex.toUpperCase() === hex.toUpperCase()
          return (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`${name} (${hex})`}
              title={`${name} · ${hex}`}
              data-color={hex}
              className={`a6-cp__cell${extraClass}${active ? ' a6-cp__cell--active' : ''}${isLightHex(hex) ? ' a6-cp__cell--light' : ''}`}
              style={{ background: hex }}
              onClick={() => onPick(hex)}
            />
          )
        })}
      </div>
    </div>
  )
}

function OklchSliders({ lch, palette, activeHex, isNone, swatchClassName = '', onPickSwatch, onChangeLch, onCommit }) {
  const extraClass = swatchClassName ? ` ${swatchClassName}` : ''
  const hueBg = useMemo(() => {
    const stops = [0, 45, 90, 135, 180, 225, 270, 315, 360].map((deg) =>
      safeOklchToHex({ l: 74, c: 125, h: deg })
    )
    return oklchGradient(stops)
  }, [])

  const chromaBg = useMemo(() => oklchGradient([
    safeOklchToHex({ l: lch.l, c: 0, h: lch.h }),
    safeOklchToHex({ l: lch.l, c: 140, h: lch.h }),
    safeOklchToHex({ l: lch.l, c: 280, h: lch.h }),
  ]), [lch.l, lch.h])

  const lightBg = useMemo(() => oklchGradient([
    safeOklchToHex({ l: 16, c: lch.c, h: lch.h }),
    safeOklchToHex({ l: 58, c: lch.c, h: lch.h }),
    safeOklchToHex({ l: 96, c: Math.min(lch.c, 40), h: lch.h }),
  ]), [lch.c, lch.h])

  const update = (patch) => {
    const next = { ...lch, ...patch }
    onChangeLch(next, safeOklchToHex(next))
  }

  return (
    <div className="a6-cp__sliders-section">
      {palette.length > 0 && (
        <div className="a6-cp__swatches" role="radiogroup" aria-label="Quick palette">
          {palette.map((raw, idx) => {
            const hex = normalizeHex(raw) || raw
            const active = !isNone && activeHex.toUpperCase() === hex.toUpperCase()
            return (
              <button
                key={`${hex}-${idx}`}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={hex}
                title={hex}
                data-color={hex}
                className={`a6-cp__swatch${extraClass}${active ? ' a6-cp__swatch--active' : ''}${isLightHex(hex) ? ' a6-cp__swatch--light' : ''}`}
                style={{ background: hex }}
                onClick={() => onPickSwatch(hex)}
              />
            )
          })}
        </div>
      )}
      <div className="a6-cp__sliders">
        <label className="a6-cp__slider-row">
          <span className="a6-cp__slider-lbl">Hue</span>
          <input
            type="range"
            className="a6-cp__range"
            aria-label="Hue"
            min={0}
            max={359}
            value={lch.h}
            style={{ backgroundImage: hueBg }}
            onChange={(e) => update({ h: Number(e.target.value) })}
            onPointerUp={() => onCommit(safeOklchToHex(lch))}
            onKeyUp={() => onCommit(safeOklchToHex(lch))}
          />
        </label>
        <label className="a6-cp__slider-row">
          <span className="a6-cp__slider-lbl">Vivid</span>
          <input
            type="range"
            className="a6-cp__range"
            aria-label="Chroma"
            min={0}
            max={280}
            value={lch.c}
            style={{ backgroundImage: chromaBg }}
            onChange={(e) => update({ c: Number(e.target.value) })}
            onPointerUp={() => onCommit(safeOklchToHex(lch))}
            onKeyUp={() => onCommit(safeOklchToHex(lch))}
          />
        </label>
        <label className="a6-cp__slider-row">
          <span className="a6-cp__slider-lbl">Light</span>
          <input
            type="range"
            className="a6-cp__range"
            aria-label="Lightness"
            min={14}
            max={98}
            value={lch.l}
            style={{ backgroundImage: lightBg }}
            onChange={(e) => update({ l: Number(e.target.value) })}
            onPointerUp={() => onCommit(safeOklchToHex(lch))}
            onKeyUp={() => onCommit(safeOklchToHex(lch))}
          />
        </label>
      </div>
    </div>
  )
}

function previewClass(isNone, activeHex) {
  if (isNone) return 'a6-cp__preview a6-cp__preview--none'
  return isLightHex(activeHex) ? 'a6-cp__preview a6-cp__preview--light' : 'a6-cp__preview'
}

function HexControls({ activeHex, allowNone, isNone, noneLabel = 'Transparent', hexDraft, setHexDraft, onCommitHex, onPickNone, onEyeDropper, picking }) {
  const canDropper = typeof window !== 'undefined' && 'EyeDropper' in window
  const cancelRef = useRef(false)
  return (
    <div className="a6-cp__hex-row">
      <span
        className={previewClass(isNone, activeHex)}
        style={isNone ? undefined : { backgroundColor: activeHex }}
      />
      <input
        type="text"
        className="a6-cp__hex-input"
        value={hexDraft}
        placeholder={isNone ? '—' : '#HEX'}
        aria-label="Hex color"
        spellCheck={false}
        onChange={(e) => setHexDraft(e.target.value)}
        onBlur={() => {
          if (cancelRef.current) {
            cancelRef.current = false
            return
          }
          onCommitHex(hexDraft)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            onCommitHex(hexDraft)
            return
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            cancelRef.current = true
            setHexDraft(isNone ? '' : activeHex)
            e.currentTarget.blur()
          }
        }}
      />
      {allowNone && (
        <button
          type="button"
          data-color="none"
          data-testid="a6-cp-none"
          title={noneLabel}
          aria-label={noneLabel}
          aria-pressed={Boolean(isNone)}
          className={`a6-cp__icon-btn${isNone ? ' a6-cp__icon-btn--active' : ''}`}
          onClick={() => onPickNone?.()}
        >
          <span className="a6-cp__none-glyph" aria-hidden="true" />
        </button>
      )}
      {canDropper && (
        <button
          type="button"
          className="a6-cp__icon-btn"
          title="Pick color from screen"
          aria-label="Pick color from screen"
          disabled={picking}
          onClick={onEyeDropper}
        >
          <Pipette size={13} />
        </button>
      )}
    </div>
  )
}

function RecentFooter({ recent, activeHex, isNone, mode, onPick, onToggleMode }) {
  return (
    <div className="a6-cp__recent">
      <span className="a6-cp__recent-label">Recent</span>
      <div className="a6-cp__recent-list">
        {recent.map((hex) => {
          const active = !isNone && activeHex.toUpperCase() === hex.toUpperCase()
          return (
            <button
              key={hex}
              type="button"
              aria-label={`Recent color ${hex}`}
              title={hex}
              data-color={hex}
              className={`a6-cp__swatch a6-cp__swatch--sm${active ? ' a6-cp__swatch--active' : ''}${isLightHex(hex) ? ' a6-cp__swatch--light' : ''}`}
              style={{ backgroundColor: hex }}
              onClick={() => onPick(hex)}
            />
          )
        })}
        <button
          type="button"
          className={`a6-cp__custom-pill${mode === 'sliders' ? ' a6-cp__custom-pill--active' : ''}`}
          title={mode === 'sliders' ? 'Back to Paper grid' : 'Fine-tune with OKLCH sliders'}
          aria-label={mode === 'sliders' ? 'Switch to Paper grid' : 'Fine-tune with OKLCH sliders'}
          onClick={onToggleMode}
        >
          <SlidersHorizontal size={11} />
          <span>{mode === 'sliders' ? 'Grid' : 'Custom'}</span>
        </button>
      </div>
    </div>
  )
}

function ColorPickerHeader({ label, showReset, defaultHex, onReset }) {
  if (!label && !showReset) return null
  return (
    <div className="a6-cp__header">
      <span className="a6-cp__title">{label || 'Color'}</span>
      {showReset && (
        <button type="button" className="a6-cp__reset" onClick={() => onReset(defaultHex)}>
          A6 default
        </button>
      )}
    </div>
  )
}

function isNoneKeyword(draft) {
  return /^(none|transparent)$/i.test(String(draft || '').trim())
}

/**
 * Shared A6 ColorPickerPanel:
 * OKLCH Paper Grid (8 hues × 4 lightness tiers) + perceptual OKLCH Sliders + #HEX + Eyedropper + Recent.
 * Respects the user's Settings → Canvas default picker view (`grid` or `sliders`).
 */
export function ColorPickerPanel({
  value,
  palette = [],
  onChange,
  onPickDone,
  label,
  defaultValue,
  allowNone = false,
  isNone = false,
  noneLabel = 'Transparent',
  onSelectNone,
  compact = false,
  swatchClassName = '',
  testId,
}) {
  const normalized = normalizeHex(value) || normalizeHex(defaultValue) || '#7BB3D6'
  const preferredMode = usePreferredPickerMode()
  const [mode, setMode] = useState(preferredMode)
  const [lch, setLch] = useState(() => hexToSafeOklch(normalized))
  const [hexDraft, setHexDraft] = useState(() => (isNone ? '' : normalized))
  const [picking, setPicking] = useState(false)
  const lastSyncedRef = useRef({ hex: normalized, isNone })
  const recent = useRecentColors()

  useEffect(() => { setMode(preferredMode) }, [preferredMode])

  useEffect(() => {
    if (normalized === lastSyncedRef.current.hex && isNone === lastSyncedRef.current.isNone) return
    lastSyncedRef.current = { hex: normalized, isNone }
    if (!isNone) setLch(hexToSafeOklch(normalized))
    setHexDraft(isNone ? '' : normalized)
  }, [normalized, isNone])

  const emit = useCallback((hex, { recordRecent = false, done = false } = {}) => {
    const norm = normalizeHex(hex)
    if (!norm) return
    lastSyncedRef.current = { hex: norm, isNone: false }
    setHexDraft(norm)
    onChange?.(norm)
    if (recordRecent) pushRecentColor(norm)
    if (done) onPickDone?.(norm)
  }, [onChange, onPickDone])

  const handleSelectNone = useCallback(() => {
    lastSyncedRef.current = { hex: normalized, isNone: true }
    setHexDraft('')
    onSelectNone?.()
    onPickDone?.('none')
  }, [normalized, onSelectNone, onPickDone])

  const handleLchChange = useCallback((nextLch, hex) => {
    setLch(nextLch)
    emit(hex)
  }, [emit])

  const handleTilePick = useCallback((hex) => {
    const norm = normalizeHex(hex)
    if (!norm) return
    setLch(hexToSafeOklch(norm))
    emit(norm, { recordRecent: true, done: true })
  }, [emit])

  const handleCommitHex = useCallback((draft) => {
    if (allowNone && isNoneKeyword(draft)) {
      handleSelectNone()
      return
    }
    const norm = normalizeHex(draft)
    if (!norm) {
      setHexDraft(isNone ? '' : normalized)
      return
    }
    setLch(hexToSafeOklch(norm))
    emit(norm, { recordRecent: true })
  }, [allowNone, emit, handleSelectNone, isNone, normalized])

  const handleEyeDropper = useCallback(async () => {
    if (typeof window === 'undefined' || !('EyeDropper' in window)) return
    setPicking(true)
    try {
      const res = await new window.EyeDropper().open()
      const norm = normalizeHex(res?.sRGBHex)
      if (norm) {
        setLch(hexToSafeOklch(norm))
        emit(norm, { recordRecent: true })
      }
    } catch { /* cancelled */ } finally {
      setPicking(false)
    }
  }, [emit])

  const defaultHex = normalizeHex(defaultValue)
  const showReset = Boolean(defaultHex && (isNone || defaultHex !== normalized))

  return (
    <div
      className={`a6-cp${compact ? ' a6-cp--compact' : ''}`}
      data-testid={testId}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <ColorPickerHeader
        label={label}
        showReset={showReset}
        defaultHex={defaultHex}
        onReset={handleTilePick}
      />
      {mode === 'grid' ? (
        <PaperGrid
          activeHex={normalized}
          isNone={isNone}
          noneLabel={noneLabel}
          swatchClassName={swatchClassName}
          onPick={handleTilePick}
        />
      ) : (
        <OklchSliders
          lch={lch}
          palette={palette}
          activeHex={normalized}
          isNone={isNone}
          swatchClassName={swatchClassName}
          onPickSwatch={handleTilePick}
          onChangeLch={handleLchChange}
          onCommit={(hex) => pushRecentColor(hex)}
        />
      )}
      <HexControls
        activeHex={normalized}
        allowNone={allowNone}
        isNone={isNone}
        noneLabel={noneLabel}
        hexDraft={hexDraft}
        setHexDraft={setHexDraft}
        onCommitHex={handleCommitHex}
        onPickNone={handleSelectNone}
        onEyeDropper={handleEyeDropper}
        picking={picking}
      />
      <RecentFooter
        recent={recent}
        activeHex={normalized}
        isNone={isNone}
        mode={mode}
        onPick={handleTilePick}
        onToggleMode={() => setMode((m) => (m === 'grid' ? 'sliders' : 'grid'))}
      />
    </div>
  )
}

function computePopoverPosition(triggerEl, popEl) {
  const rect = triggerEl.getBoundingClientRect()
  const w = popEl?.offsetWidth || POPOVER_W
  const h = popEl?.offsetHeight || POPOVER_EST_H
  const left = Math.min(
    Math.max(VIEWPORT_PAD, rect.right - w),
    window.innerWidth - w - VIEWPORT_PAD
  )
  const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_PAD
  const openAbove = spaceBelow < h + 6 && rect.top > spaceBelow
  const top = openAbove
    ? Math.max(VIEWPORT_PAD, rect.top - h - 6)
    : Math.max(VIEWPORT_PAD, Math.min(window.innerHeight - h - VIEWPORT_PAD, rect.bottom + 6))
  return { left, top }
}

function isScrollableOverflow(val) {
  return val === 'auto' || val === 'scroll' || val === 'clip' || val === 'hidden'
}

function isClippedByAncestor(rect, parent) {
  const cs = window.getComputedStyle(parent)
  const pr = parent.getBoundingClientRect()
  const clippedY = pr.height > 0 && isScrollableOverflow(cs.overflowY) && (rect.bottom <= pr.top || rect.top >= pr.bottom)
  const clippedX = pr.width > 0 && isScrollableOverflow(cs.overflowX) && (rect.right <= pr.left || rect.left >= pr.right)
  return clippedY || clippedX
}

function isTriggerOutOfView(triggerEl) {
  const rect = triggerEl.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) {
    return true
  }
  let parent = triggerEl.parentElement
  while (parent && parent !== document.body && parent !== document.documentElement) {
    if (isClippedByAncestor(rect, parent)) return true
    parent = parent.parentElement
  }
  return false
}

/**
 * Settings / toolbar trigger pill showing the active color + hex, opening ColorPickerPanel in a top-layer-safe portal.
 */
export function ColorPickerButton({
  value,
  palette = [],
  onChange,
  label,
  defaultValue,
  testId,
  disabled = false,
  showHex = true,
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 0, top: 0 })
  const triggerRef = useRef(null)
  const popRef = useRef(null)
  const activeHex = normalizeHex(value) || normalizeHex(defaultValue) || '#7BB3D6'

  const reposition = useCallback(() => {
    if (!triggerRef.current) return
    const next = computePopoverPosition(triggerRef.current, popRef.current)
    setPos((prev) => (prev.left === next.left && prev.top === next.top ? prev : next))
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    reposition()
  }, [open, reposition])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e) => {
      if (popRef.current?.contains(e.target) || triggerRef.current?.contains(e.target)) return
      setOpen(false)
    }
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return
      if (e.target instanceof HTMLElement && e.target.classList.contains('a6-cp__hex-input')) return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    const dialog = triggerRef.current?.closest?.('dialog')
    const onDialogCancel = (e) => {
      e.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    const onScroll = () => {
      if (triggerRef.current && isTriggerOutOfView(triggerRef.current)) {
        setOpen(false)
        return
      }
      reposition()
    }
    const onResize = () => reposition()
    let ro = null
    if (typeof ResizeObserver !== 'undefined' && popRef.current) {
      ro = new ResizeObserver(reposition)
      ro.observe(popRef.current)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    dialog?.addEventListener('cancel', onDialogCancel)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      ro?.disconnect()
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      dialog?.removeEventListener('cancel', onDialogCancel)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, reposition])

  const portalHost = triggerRef.current?.closest?.('dialog') || document.body

  return (
    <div className="a6-cp-trigger-wrap" data-testid={testId}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-color={activeHex}
        className={`a6-cp-trigger${open ? ' a6-cp-trigger--open' : ''}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className={`a6-cp-trigger__dot${isLightHex(activeHex) ? ' a6-cp-trigger__dot--light' : ''}`}
          style={{ backgroundColor: activeHex }}
        />
        {showHex && <span className="a6-cp-trigger__hex">{activeHex}</span>}
        <ChevronDown size={13} className="a6-cp-trigger__chev" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          className="a6-cp-popover"
          role="dialog"
          aria-label={label}
          style={{ left: pos.left, top: pos.top }}
        >
          <ColorPickerPanel
            value={activeHex}
            palette={palette}
            onChange={onChange}
            label={label}
            defaultValue={defaultValue}
          />
        </div>,
        portalHost
      )}
    </div>
  )
}
