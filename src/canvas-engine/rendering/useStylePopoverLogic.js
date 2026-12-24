import { useState, useCallback, useEffect, useMemo } from 'react'
import { useCanvasStore } from '../core/store'
import { history } from '../core/history'
import { useNativeColorPalette } from '../hooks/useNativeColorPalette'
import {
  readStoredNativeColorPalette,
  updateStoredNativeColorPaletteSlot,
} from '../utils/nativeColorPalette'
import { resolveNoteColor } from '../shapes/NoteShape'
import { LINE_STROKE_WEIGHTS } from '../tools/connectorInteraction'
import { CARD_PAPER } from '../utils/noteSizeDefaults'
import {
  applyMindnodeFillsWithHistory,
  commitStyleHistory,
  styleCoalesceKey,
} from './applyMindnodeFillsWithHistory'

export const FONT_FAMILIES = [
  { id: 'serif', label: 'Serif', css: 'Georgia, serif' },
  { id: 'sans', label: 'Sans', css: 'system-ui, sans-serif' },
  { id: 'mono', label: 'Mono', css: '"SF Mono", "Courier New", monospace' },
]

const STROKE_SIZES = [1, 1.5, 2.5, 4]

const TOOL_STYLE_MODES = new Set([
  'draw', 'highlight', 'note', 'sticky', 'text', 'document', 'arrow', 'line', 'frame', 'primitive',
])
const SIMPLE_TOOL_KEYS = new Set(['text', 'document', 'arrow', 'line', 'primitive', 'frame'])
const TEXT_TOOL_MODES = new Set(['note', 'sticky', 'text', 'document'])
const TEXT_SHAPE_TYPES = new Set(['note', 'text', 'document'])
const TEXT_PROPS = new Set(['fontSize', 'fontFamily', 'textAlign'])
const STROKE_TOOL_MODES = new Set(['draw', 'highlight', 'arrow', 'line', 'primitive'])
const STROKE_WIDTH_TYPES = new Set(['arrow', 'line', 'primitive'])
const SHADOW_TYPES = new Set(['note', 'document'])
const SHADOW_TOOL_MODES = new Set(['note', 'sticky', 'document'])

const TOOL_STYLE_DEFAULTS = {
  text: { color: 'rgba(0,0,0,0.85)', fontFamily: 'serif', fontSize: 32, textAlign: 'left' },
  sticky: { color: '#F5CA49', fontFamily: 'serif', fontSize: 24, textAlign: 'center', shadow: true },
  note: { color: CARD_PAPER, fontFamily: 'serif', fontSize: 18, textAlign: 'left', shadow: false },
  document: { background: '#FFFFFF', fontFamily: 'serif', fontSize: 18, textAlign: 'left', shadow: false },
  primitive: { fill: '#FAE4E0', stroke: 'none', strokeWidth: 1.5 },
  frame: { background: '#FFFFFF' },
  arrow: { color: '#2A2928', strokeWidth: 2 },
  line: { color: '#2A2928', strokeWidth: 1 },
  draw: { color: '#1A1A1A', size: 4, opacity: 0.88 },
  highlight: { color: '#FFD600', size: 20, opacity: 0.35 },
}

/** True when a colour value represents transparent / no fill. */
export function isNoneColor(value) {
  if (value == null) return false
  const v = String(value).trim().toLowerCase()
  return v === 'none' || v === 'transparent' || v === ''
}

function isTransparentCapablePrimitive(shape) {
  return shape?.type === 'primitive' && shape.props?.geo !== 'line' && shape.props?.geo !== 'icon'
}

function shapeIsTransparent(shape) {
  if (!shape) return false
  if (shape.type === 'frame') return isNoneColor(shape.props?.background)
  if (isTransparentCapablePrimitive(shape)) return !shape.props?.fill || isNoneColor(shape.props?.fill)
  if (shape.type === 'mindnode') return !shape.props?.fill || isNoneColor(shape.props?.fill)
  return false
}

function toolModeTransparentConfig(styleToolKey, toolStyle) {
  if (styleToolKey === 'frame') {
    return { allowTransparent: true, isTransparent: isNoneColor(toolStyle?.background), noneLabel: 'Transparent' }
  }
  if (styleToolKey === 'primitive') {
    return { allowTransparent: true, isTransparent: isNoneColor(toolStyle?.fill), noneLabel: 'Transparent' }
  }
  return { allowTransparent: false, isTransparent: false, noneLabel: 'Transparent' }
}

/**
 * Whether the current Style popover target supports a transparent / no-fill
 * colour, whether it is currently transparent, and the label to show.
 */
export function getTransparentColorConfig(selectedShapes, isToolStyleMode, styleToolKey, toolStyle) {
  if (isToolStyleMode) return toolModeTransparentConfig(styleToolKey, toolStyle)
  const hasFrameOrPrim = selectedShapes.some(s => s.type === 'frame' || isTransparentCapablePrimitive(s))
  const hasMind = selectedShapes.some(s => s.type === 'mindnode')
  if (!hasFrameOrPrim && !hasMind) {
    return { allowTransparent: false, isTransparent: false, noneLabel: 'Transparent' }
  }
  const primary = selectedShapes.find(s => s.type === 'frame' || isTransparentCapablePrimitive(s) || s.type === 'mindnode')
  return {
    allowTransparent: true,
    isTransparent: shapeIsTransparent(primary),
    noneLabel: hasMind && !hasFrameOrPrim ? 'Default (no fill)' : 'Transparent',
  }
}

function resolveDisplayColor(activeColor) {
  if (isNoneColor(activeColor)) return ''
  if (activeColor && !String(activeColor).startsWith('#') && !String(activeColor).startsWith('rgb')) {
    return resolveNoteColor(activeColor)
  }
  return activeColor
}

function solidColorForPrimitive(styleColor, stroke) {
  if (styleColor && !isNoneColor(styleColor)) return styleColor
  if (stroke && !isNoneColor(stroke)) return stroke
  return '#7BB3D6'
}

function transparentPatchForShape(s) {
  if (s.type === 'frame') {
    return {
      id: s.id,
      prev: { background: s.props?.background, colorTint: s.props?.colorTint },
      next: { background: 'transparent', colorTint: 'transparent' },
      toolKey: 'frame',
    }
  }
  if (isTransparentCapablePrimitive(s)) {
    return { id: s.id, prev: { fill: s.props?.fill }, next: { fill: 'none' }, toolKey: 'primitive' }
  }
  return null
}

function commitTransparentPatches(propPatches) {
  const writePatches = (useNext) => {
    const st = useCanvasStore.getState()
    for (const p of propPatches) {
      const cur = st.shapes[p.id]
      if (!cur) continue
      const patch = useNext ? p.next : p.prev
      st.updateShape(p.id, { props: { ...cur.props, ...patch } })
      if (useNext) st.setToolStyle?.(p.toolKey, p.next)
    }
  }
  history.execute({
    label: 'Set transparent',
    apply: () => writePatches(true),
    revert: () => writePatches(false),
  })
}

/** Apply transparent / no-fill to tool styles or the selected shapes (undoable). */
function applyTransparentTarget({ isToolStyleMode, styleToolKey, selectedIds }) {
  const store = useCanvasStore.getState()
  if (isToolStyleMode) {
    if (styleToolKey === 'frame') store.setToolStyle?.('frame', { background: 'transparent', colorTint: 'transparent' })
    else if (styleToolKey === 'primitive') store.setToolStyle?.('primitive', { fill: 'none' })
    return
  }
  const mindTargets = []
  const propPatches = []
  for (const id of selectedIds) {
    const s = store.shapes[id]
    if (!s) continue
    if (s.type === 'mindnode') mindTargets.push({ id, prev: s.props?.fill })
    else {
      const patch = transparentPatchForShape(s)
      if (patch) propPatches.push(patch)
    }
  }
  if (propPatches.length) commitTransparentPatches(propPatches)
  if (mindTargets.length) applyMindnodeFillsWithHistory(mindTargets, '', { coalesce: false })
}

/** Rendered typography defaults per shape type (matching NoteShape, TextShape, DocumentShape). */
export function defaultTextStyleForShape(s) {
  if (s?.type === 'note') {
    return s.props?.variant === 'sticky'
      ? { fontFamily: 'serif', fontSize: 36, textAlign: 'center' }
      : { fontFamily: 'sans', fontSize: 14, textAlign: 'left' }
  }
  if (s?.type === 'text') return { fontFamily: 'sans', fontSize: 18, textAlign: 'left' }
  if (s?.type === 'document') return { fontFamily: 'serif', fontSize: 18, textAlign: 'left' }
  return { fontFamily: 'sans', fontSize: 15, textAlign: 'left' }
}

const DEFAULT_COLOR_BY_TYPE = {
  text: 'rgba(0,0,0,0.85)',
  arrow: '#2A2928',
  line: '#2A2928',
}

/** The colour the popover shows for a shape: its background for documents and frames, else its colour or fill. */
function readShapeColor(s, backgroundColor) {
  if (s.type === 'document' || s.type === 'frame') return backgroundColor
  if (s.type === 'mindnode') return s.props?.fill ?? ''
  if (DEFAULT_COLOR_BY_TYPE[s.type]) return s.props?.color ?? DEFAULT_COLOR_BY_TYPE[s.type]
  return s.props?.color ?? s.props?.fill ?? '#FFD600'
}

/** The text settings of a shape, with that shape's real rendered defaults. */
function readShapeTextStyle(s) {
  const defaults = defaultTextStyleForShape(s)
  return {
    fontSize: s?.props?.fontSize ?? defaults.fontSize,
    fontFamily: s?.props?.fontFamily ?? defaults.fontFamily,
    textAlign: s?.props?.textAlign ?? defaults.textAlign,
  }
}

function readMixedProp(shapes, match, key, fallback) {
  const hit = shapes.find(match)
  if (hit?.props?.[key] != null) return hit.props[key]
  const firstVal = shapes[0]?.props?.[key]
  return firstVal != null ? firstVal : fallback
}

export function getShapeStyle(shapes) {
  if (!shapes.length) return {}
  const s = shapes[0]
  const backgroundColor = s.props?.background ?? '#FFFFFF'
  const textShape = shapes.find(sh => TEXT_SHAPE_TYPES.has(sh.type)) ?? s
  return {
    color: readShapeColor(s, backgroundColor),
    opacity: s.props?.opacity ?? 1,
    ...readShapeTextStyle(textShape),
    strokeWidth: readMixedProp(shapes, sh => STROKE_WIDTH_TYPES.has(sh.type), 'strokeWidth', 1.5),
    size: readMixedProp(shapes, sh => sh.type === 'draw', 'size', undefined),
    fill: readMixedProp(shapes, sh => sh.type === 'primitive', 'fill', null),
  }
}

/** Effective style displayed when no shapes are selected and a drawing/authoring tool is active. */
export function getToolModeStyle(styleToolKey, toolStyle) {
  const base = TOOL_STYLE_DEFAULTS[styleToolKey] || {}
  const merged = { ...base, ...(toolStyle || {}) }
  return {
    color: merged.background ?? merged.color ?? merged.fill ?? '#FFD600',
    opacity: merged.opacity ?? 1,
    fontFamily: merged.fontFamily ?? 'sans',
    fontSize: merged.fontSize ?? 18,
    textAlign: merged.textAlign ?? 'left',
    strokeWidth: merged.strokeWidth ?? 1.5,
    size: merged.size,
    fill: merged.fill ?? null,
    stroke: merged.stroke ?? 'none',
    shadow: merged.shadow !== false,
  }
}

export function normalizeHexInput(value) {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (!/^#?[0-9a-fA-F]{6}$/.test(v)) return null
  return v.startsWith('#') ? v.toUpperCase() : `#${v.toUpperCase()}`
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

let nextShapeRefId = 1
const shapeRefIds = new WeakMap()

function shapeRefKey(shape) {
  if (!shape) return 0
  let id = shapeRefIds.get(shape)
  if (!id) {
    id = nextShapeRefId
    nextShapeRefId += 1
    shapeRefIds.set(shape, id)
  }
  return id
}

function selectSelectedShapesSig(state) {
  if (!state.selectedIds.size) return ''
  let sig = ''
  for (const id of state.selectedIds) {
    const s = state.shapes[id]
    sig += `${id}:${s?.type ?? ''}:${shapeRefKey(s?.props)};`
  }
  return sig
}

function toolStyleKeyForShape(s) {
  if (s.type === 'note') return s.props?.variant === 'sticky' ? 'sticky' : 'note'
  if (s.type === 'draw') return s.props?.tool === 'highlight' ? 'highlight' : 'draw'
  return SIMPLE_TOOL_KEYS.has(s.type) ? s.type : null
}

function shapeAcceptsProp(s, prop) {
  if (TEXT_PROPS.has(prop)) return TEXT_SHAPE_TYPES.has(s.type)
  if (prop === 'shadow') return SHADOW_TYPES.has(s.type)
  if (prop === 'strokeWidth') return STROKE_WIDTH_TYPES.has(s.type)
  return true
}

export function applyPropToShapes(selectedIds, prop, value) {
  if (!selectedIds.length) return
  const st = useCanvasStore.getState()
  const changes = []
  for (const id of selectedIds) {
    const s = st.shapes[id]
    if (!s || !shapeAcceptsProp(s, prop)) continue
    changes.push({
      id,
      props: { [prop]: value },
      toolKey: toolStyleKeyForShape(s),
      toolPatch: { [prop]: value },
    })
  }
  if (!changes.length) return
  const ids = changes.map(c => c.id)
  commitStyleHistory(changes, {
    label: `Change ${prop}`,
    coalesceKey: styleCoalesceKey(ids, `prop:${prop}`),
  })
}

function colorPatchForTool(styleToolKey, hex) {
  if (styleToolKey === 'document') return { background: hex }
  if (styleToolKey === 'primitive') return { fill: hex }
  if (styleToolKey === 'frame') return { background: hex, colorTint: `${hex}22` }
  return { color: hex }
}

function colorPatchForShape(s, hex) {
  if (s.type === 'document') return { patch: { background: hex }, toolKey: 'document' }
  if (s.type === 'frame') return { patch: { background: hex, colorTint: `${hex}22` }, toolKey: 'frame' }
  if (s.type === 'primitive') return { patch: { fill: hex }, toolKey: 'primitive' }
  const toolKey = toolStyleKeyForShape(s)
  return toolKey ? { patch: { color: hex }, toolKey } : null
}

export function applyColorToShapes(selectedIds, hex) {
  const st = useCanvasStore.getState()
  const changes = []
  for (const id of selectedIds) {
    const s = st.shapes[id]
    if (!s) continue
    if (s.type === 'mindnode') {
      // Background fill only — no tool-style persistence (new nodes come
      // from the graph API with the default white).
      changes.push({ id, props: { fill: hex }, prevProps: { fill: s.props?.fill } })
      continue
    }
    const spec = colorPatchForShape(s, hex)
    if (!spec) continue
    changes.push({ id, props: spec.patch, toolKey: spec.toolKey, toolPatch: spec.patch })
  }
  if (!changes.length) return
  commitStyleHistory(changes, {
    label: 'Color shapes',
    coalesceKey: styleCoalesceKey(changes.map(c => c.id), 'color'),
  })
}

function strokeChangeForShape(s, sz) {
  if (s.type === 'draw') {
    return {
      id: s.id,
      props: { size: sz },
      toolKey: s.props?.tool === 'highlight' ? 'highlight' : 'draw',
      toolPatch: { size: sz },
    }
  }
  if (STROKE_WIDTH_TYPES.has(s.type)) {
    return {
      id: s.id,
      props: { strokeWidth: sz },
      toolKey: toolStyleKeyForShape(s),
      toolPatch: { strokeWidth: sz },
    }
  }
  return null
}

export function applyStrokeToShapes(selectedIds, isToolStyleMode, styleToolKey, _hasDraw, sz) {
  const st = useCanvasStore.getState()
  if (isToolStyleMode) {
    const prop = STROKE_WIDTH_TYPES.has(styleToolKey) ? 'strokeWidth' : 'size'
    st.setToolStyle?.(styleToolKey, { [prop]: sz })
    return
  }
  const changes = []
  for (const id of selectedIds) {
    const s = st.shapes[id]
    if (!s) continue
    const change = strokeChangeForShape(s, sz)
    if (change) changes.push(change)
  }
  if (!changes.length) return
  commitStyleHistory(changes, {
    label: 'Change stroke',
    coalesceKey: styleCoalesceKey(changes.map(c => c.id), 'stroke'),
  })
}

function fillPatchForMode(fillMode, styleColor, fallbackStroke) {
  const strokeColor = styleColor && !isNoneColor(styleColor) ? styleColor : 'rgba(0,0,0,0.6)'
  const solidColor = solidColorForPrimitive(styleColor, fallbackStroke)
  return {
    fill: fillMode === 'none' ? 'none' : solidColor,
    stroke: fillMode === 'none' ? strokeColor : 'rgba(0,0,0,0.12)',
  }
}

function togglePrimitiveToolFillMode(fillMode, toolStyle) {
  const base = { ...TOOL_STYLE_DEFAULTS.primitive, ...(toolStyle || {}) }
  const patch = fillPatchForMode(fillMode, base.fill, base.stroke)
  useCanvasStore.getState().setToolStyle?.('primitive', patch)
}

function togglePrimitiveFillMode(selectedIds, fillMode, styleColor) {
  const st = useCanvasStore.getState()
  const changes = []
  for (const id of selectedIds) {
    const s = st.shapes[id]
    if (!s || s.type !== 'primitive') continue
    const patch = fillPatchForMode(fillMode, styleColor, s.props?.stroke)
    changes.push({ id, props: patch, toolKey: 'primitive', toolPatch: patch })
  }
  if (!changes.length) return
  commitStyleHistory(changes, {
    label: fillMode === 'none' ? 'Outline fill' : 'Solid fill',
    coalesceKey: null,
  })
}

function hasShapeType(shapes, type) {
  return shapes.some(s => s.type === type)
}

function computeStrokeSizes(isToolStyleMode, currentTool, hasDraw) {
  if (!isToolStyleMode) return hasDraw ? [2, 4, 6, 8, 12, 20] : STROKE_SIZES
  if (currentTool === 'highlight') return [12, 20, 28]
  if (currentTool === 'line') return LINE_STROKE_WEIGHTS
  return [2, 4, 6, 8]
}

function computeSelectionStroke(selectedShapes, hasDraw, style) {
  if (hasDraw) {
    const drawShape = selectedShapes.find(s => s.type === 'draw')
    const fallback = drawShape?.props?.tool === 'highlight' ? 20 : 4
    return drawShape?.props?.size ?? style.size ?? fallback
  }
  const strokeShape = selectedShapes.find(s => STROKE_WIDTH_TYPES.has(s.type))
  return strokeShape?.props?.strokeWidth ?? style.strokeWidth ?? 1.5
}

export function computeActiveStroke(isToolStyleMode, currentTool, toolStyle, hasDraw, style, selectedShapes = []) {
  if (!isToolStyleMode) return computeSelectionStroke(selectedShapes, hasDraw, style)
  if (toolStyle?.size != null) return toolStyle.size
  if (toolStyle?.strokeWidth != null) return toolStyle.strokeWidth
  if (currentTool === 'highlight') return 20
  return currentTool === 'line' ? 1 : 4
}

function hasKind(shapes, type, isToolStyleMode, styleToolKey) {
  return hasShapeType(shapes, type) || (isToolStyleMode && styleToolKey === type)
}

function hasModeMatch(shapes, match, isToolStyleMode, modes, styleToolKey) {
  return shapes.some(match) || (isToolStyleMode && modes.has(styleToolKey))
}

export function computePopoverCapabilities(selectedShapes, isToolStyleMode, styleToolKey) {
  const hasPrimitive = hasKind(selectedShapes, 'primitive', isToolStyleMode, styleToolKey)
  const hasArrow = hasKind(selectedShapes, 'arrow', isToolStyleMode, styleToolKey)
  const hasLine = hasKind(selectedShapes, 'line', isToolStyleMode, styleToolKey)
  const hasDraw = hasShapeType(selectedShapes, 'draw')
  const hasText = hasModeMatch(selectedShapes, s => TEXT_SHAPE_TYPES.has(s.type), isToolStyleMode, TEXT_TOOL_MODES, styleToolKey)
  const hasColorizable = selectedShapes.length > 0 || isToolStyleMode
  const showStrokeControls = hasPrimitive || hasArrow || hasLine || hasDraw || (isToolStyleMode && STROKE_TOOL_MODES.has(styleToolKey))
  const hasLegacyLinePrimitive = selectedShapes.some(s => s.type === 'primitive' && s.props?.geo === 'line')
  const showPrimitiveFill = hasPrimitive && (!isToolStyleMode || styleToolKey !== 'line') && !hasLegacyLinePrimitive
  const hasShadowable = hasModeMatch(selectedShapes, s => SHADOW_TYPES.has(s.type), isToolStyleMode, SHADOW_TOOL_MODES, styleToolKey)
  return {
    hasText, hasPrimitive, hasArrow, hasLine, hasDraw,
    hasColorizable, showStrokeControls, showPrimitiveFill, hasShadowable,
  }
}

function resolvePopoverActiveColor(isToolStyleMode, toolStyle, style, styleToolKey) {
  if (!isToolStyleMode) return style.color
  const base = TOOL_STYLE_DEFAULTS[styleToolKey] || {}
  const merged = { ...base, ...(toolStyle || {}) }
  return merged.background ?? merged.color ?? merged.fill ?? '#FFD600'
}

function computeOpacityPct(isToolStyleMode, toolStyle, style) {
  const raw = isToolStyleMode ? (toolStyle?.opacity ?? style.opacity ?? 1) : (style.opacity ?? 1)
  return clamp(Math.round(raw * 100), 0, 100)
}

function computePopoverDisplay(selectedShapes, isToolStyleMode, styleToolKey, currentTool, toolStyle) {
  const style = isToolStyleMode
    ? getToolModeStyle(styleToolKey, toolStyle)
    : getShapeStyle(selectedShapes)
  const caps = computePopoverCapabilities(selectedShapes, isToolStyleMode, styleToolKey)
  const activeColor = resolvePopoverActiveColor(isToolStyleMode, toolStyle, style, styleToolKey)
  const primShape = selectedShapes.find(s => s.type === 'primitive')
  const fillProp = isToolStyleMode ? style.fill : primShape?.props?.fill
  const shadowShape = selectedShapes.find(s => SHADOW_TYPES.has(s.type)) ?? selectedShapes[0]
  return {
    ...caps,
    style,
    activeColor,
    resolvedActiveColor: resolveDisplayColor(activeColor),
    strokeSizes: computeStrokeSizes(isToolStyleMode, currentTool, caps.hasDraw),
    activeStroke: computeActiveStroke(isToolStyleMode, currentTool, toolStyle, caps.hasDraw, style, selectedShapes),
    opacityPct: computeOpacityPct(isToolStyleMode, toolStyle, style),
    noFill: !fillProp || isNoneColor(fillProp),
    hasShadow: isToolStyleMode ? style.shadow : (shadowShape ? shadowShape.props?.shadow !== false : true),
    transparentConfig: getTransparentColorConfig(selectedShapes, isToolStyleMode, styleToolKey, toolStyle),
  }
}

export function useStylePopoverLogic() {
  const currentTool = useCanvasStore(s => s.currentTool)
  const selectedIdsSet = useCanvasStore(s => s.selectedIds)
  const selectedSig = useCanvasStore(selectSelectedShapesSig)
  const styleToolKey = currentTool?.startsWith('primitive-') ? 'primitive' : currentTool
  const rawToolStyle = useCanvasStore(s => s.toolStyles?.[styleToolKey] ?? null)
  const toolStyle = useMemo(() => (rawToolStyle ? { ...rawToolStyle } : null), [rawToolStyle])
  const selectedIds = useMemo(() => [...selectedIdsSet], [selectedIdsSet])
  const selectedShapes = useMemo(() => {
    const shapes = useCanvasStore.getState().shapes
    return selectedIds.map(id => shapes[id]).filter(Boolean)
  }, [selectedIds, selectedSig])
  const isToolStyleMode = selectedShapes.length === 0 && TOOL_STYLE_MODES.has(styleToolKey)

  const display = computePopoverDisplay(selectedShapes, isToolStyleMode, styleToolKey, currentTool, toolStyle)
  const { style, activeColor, resolvedActiveColor, hasDraw, transparentConfig } = display

  const paletteColors = useNativeColorPalette()
  const [activeSlot, setActiveSlot] = useState(0)
  const [hexDraft, setHexDraft] = useState(() => readStoredNativeColorPalette()[0] ?? '#FFFFFF')
  const [isPicking, setIsPicking] = useState(false)

  useEffect(() => {
    const normalizedActive = resolveDisplayColor(activeColor)
    const idx = paletteColors.findIndex(c => c.toLowerCase() === String(normalizedActive || '').toLowerCase())
    if (idx >= 0) {
      setActiveSlot(idx)
      setHexDraft(paletteColors[idx])
      return
    }
    setHexDraft(paletteColors[activeSlot] ?? '#FFFFFF')
  }, [activeColor, paletteColors, activeSlot])

  const applyProp = useCallback((prop, value) => {
    if (isToolStyleMode) {
      useCanvasStore.getState().setToolStyle?.(styleToolKey, { [prop]: value })
      return
    }
    applyPropToShapes(selectedIds, prop, value)
  }, [selectedIds, isToolStyleMode, styleToolKey])

  const applyColor = useCallback((hex) => {
    if (isToolStyleMode) {
      useCanvasStore.getState().setToolStyle?.(styleToolKey, colorPatchForTool(styleToolKey, hex))
      return
    }
    applyColorToShapes(selectedIds, hex)
  }, [isToolStyleMode, selectedIds, styleToolKey])

  const commitSlotHex = useCallback((candidate) => {
    const normalized = normalizeHexInput(candidate)
    if (!normalized) {
      setHexDraft(paletteColors[activeSlot] ?? '#1F1F1F')
      return
    }
    const next = updateStoredNativeColorPaletteSlot(activeSlot, normalized)
    setHexDraft(next[activeSlot] ?? normalized)
    applyColor(normalized)
  }, [activeSlot, paletteColors, applyColor])

  const handleEyeDropper = useCallback(async () => {
    if (typeof window === 'undefined' || !('EyeDropper' in window)) return
    try {
      setIsPicking(true)
      const eyeDropper = new window.EyeDropper()
      const result = await eyeDropper.open()
      if (!result?.sRGBHex) return
      const normalized = normalizeHexInput(result.sRGBHex)
      if (!normalized) return
      const next = updateStoredNativeColorPaletteSlot(activeSlot, normalized)
      setHexDraft(next[activeSlot] ?? normalized)
      applyColor(normalized)
    } catch {
      // User cancellation — no-op
    } finally {
      setIsPicking(false)
    }
  }, [activeSlot, applyColor])

  const selectSwatch = useCallback((idx, hex) => {
    setActiveSlot(idx)
    setHexDraft(hex)
    applyColor(hex)
  }, [applyColor])

  const applyStroke = useCallback((sz) => {
    applyStrokeToShapes(selectedIds, isToolStyleMode, styleToolKey, hasDraw, sz)
  }, [isToolStyleMode, styleToolKey, hasDraw, selectedIds])

  const applyTransparent = useCallback(() => {
    applyTransparentTarget({ isToolStyleMode, styleToolKey, selectedIds })
  }, [isToolStyleMode, styleToolKey, selectedIds])

  const toggleFillMode = useCallback((fillMode) => {
    if (isToolStyleMode && styleToolKey === 'primitive') {
      togglePrimitiveToolFillMode(fillMode, toolStyle)
      return
    }
    togglePrimitiveFillMode(selectedIds, fillMode, style.color)
  }, [isToolStyleMode, styleToolKey, toolStyle, selectedIds, style.color])

  return {
    store: useCanvasStore.getState(),
    style,
    activeColor,
    resolvedActiveColor,
    allowTransparent: transparentConfig.allowTransparent,
    isTransparent: transparentConfig.isTransparent,
    noneLabel: transparentConfig.noneLabel,
    paletteColors,
    activeSlot,
    hexDraft,
    setHexDraft,
    isPicking,
    applyProp,
    applyColor,
    applyTransparent,
    commitSlotHex,
    handleEyeDropper,
    selectSwatch,
    applyStroke,
    toggleFillMode,
    hasText: display.hasText,
    hasPrimitive: display.hasPrimitive,
    hasArrow: display.hasArrow,
    hasLine: display.hasLine,
    hasDraw,
    hasColorizable: display.hasColorizable,
    showStrokeControls: display.showStrokeControls,
    showPrimitiveFill: display.showPrimitiveFill,
    strokeSizes: display.strokeSizes,
    activeStroke: display.activeStroke,
    opacityPct: display.opacityPct,
    noFill: display.noFill,
    hasShadowable: display.hasShadowable,
    hasShadow: display.hasShadow,
    selectedShapes,
    selectedIds,
    isToolStyleMode,
    currentTool,
    colorInputRef: null,
  }
}
