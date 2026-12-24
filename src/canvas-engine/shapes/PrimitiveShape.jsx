/**
 * A6 Canvas Engine — Primitive Shape
 *
 * Clean SVG shape (rect, ellipse, triangle, diamond, hexagon, star, line)
 * using direct hex colors — no tldraw theme system needed.
 *
 * Optional centered label: double-click to edit (e.g. number inside a circle).
 * Enter, Escape and clicking away all keep what was typed, as one undo step.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { isSoleUnlocked, useToolbarCamera } from '../hooks/useToolbarCamera'
import { history, updateShapesCommand } from '../core/history'
import { NativeRichTextToolbar } from './NativeRichTextToolbar'
import { WritingToolbarPortal } from './WritingToolbarPortal'
import { primitiveLabelColor } from '../utils/colorContrast'
import { fitEditingLabelFontSize, fitLabelFontSize, labelBoxFor, shapeLabelCeiling } from '../utils/labelFit'
import { SQUIRCLE_SMOOTHING, squirclePath, squircleRadiusFor } from '../utils/squircle'
import { pillRadiusFor } from '../utils/primitiveGeo'
import { resolveCanvasIcon } from '../icons/canvasIconSet'
import { resolveGroupHit } from '../utils/groupResize'
import { SketchFilter, sketchFilterId } from './SketchFilter'
import { takeTypeAhead } from '../utils/typeAhead'

const DEFAULT_PRIMITIVE_PROPS = {
  geo: 'rectangle',
  fill: '#6E9AC9',
  stroke: 'none',
  strokeWidth: 1.5,
  opacity: 1,
  dash: 'solid',
  borderRadius: 0,
  cornerSmoothing: SQUIRCLE_SMOOTHING,
  taper: 0.5,
  sketch: false,
}

const PRIMITIVE_TOOLBAR_H = 44

const LABEL_FAMILIES = {
  serif: 'Georgia, var(--font-serif, serif)',
  sans: "'Inter', var(--font-sans, system-ui, sans-serif)",
  mono: "'SF Mono', 'Courier New', monospace",
}

const stopPointer = (e) => e.stopPropagation()

export function primitiveSvgBox(w, h, strokeWidth, borderRadius = 0) {
  const svgW = Math.max(0, Number(w) || 0)
  const svgH = Math.max(0, Number(h) || 0)
  const sw = Math.max(0, Number(strokeWidth) || 0)
  const innerW = Math.max(0, svgW - sw)
  const innerH = Math.max(0, svgH - sw)
  const rx = Math.max(0, Number(borderRadius) || 0)
  return { svgW, svgH, sw, innerW, innerH, rx, ry: rx }
}

function readPrimitiveProps(props) {
  const out = { ...DEFAULT_PRIMITIVE_PROPS }
  if (!props) return out
  for (const key of Object.keys(props)) {
    const val = props[key]
    if (val !== undefined) out[key] = val
  }
  return out
}

function isEmptyPaint(value) {
  return !value || value === 'none' || value === 'transparent'
}

function computeStrokeDasharray(dash, strokeWidth) {
  if (dash === 'dashed') return '8,6'
  if (dash === 'dotted') {
    return `${Math.max(2, strokeWidth * 0.35)},${Math.max(14, strokeWidth * 3.6)}`
  }
  return undefined
}

function resolvePrimitivePaint(props) {
  const noStroke = isEmptyPaint(props.stroke)
  const stroke = noStroke ? 'none' : props.stroke
  const strokeWidth = noStroke ? 0 : props.strokeWidth
  const noFill = isEmptyPaint(props.fill)
  return {
    noStroke,
    stroke,
    strokeWidth,
    strokeWidthProp: props.strokeWidth,
    noFill,
    fill: props.fill,
    fillAttr: noFill ? 'none' : props.fill,
    strokeDasharray: computeStrokeDasharray(props.dash, strokeWidth),
  }
}

function resolveIconColor(paint) {
  if (!paint.noFill) return paint.fill
  return paint.stroke !== 'none' ? paint.stroke : '#2A2928'
}

function resolveLineStroke(paint) {
  if (!paint.noStroke) return paint.stroke
  if (paint.noFill) return paint.fill || '#2A2928'
  return paint.fill
}

function renderEllipse({ box, paint }) {
  return (
    <ellipse
      cx={box.svgW / 2}
      cy={box.svgH / 2}
      rx={box.innerW / 2}
      ry={box.innerH / 2}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={box.sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderTriangle({ w, h, paint }) {
  const sw = paint.strokeWidth
  const points = `${w / 2},${sw / 2} ${w - sw / 2},${h - sw / 2} ${sw / 2},${h - sw / 2}`
  return (
    <polygon
      points={points}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderTrapezoid({ w, h, box, props, paint }) {
  // A pyramid tier: `taper` is the top edge as a share of the bottom.
  const t = Math.max(0, Math.min(1, Number(props.taper) || 0))
  const inset = (box.innerW * (1 - t)) / 2
  const sw = paint.strokeWidth
  const sw2 = sw / 2
  const points = `${sw2 + inset},${sw2} ${w - sw2 - inset},${sw2} ${w - sw2},${h - sw2} ${sw2},${h - sw2}`
  return (
    <polygon
      points={points}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={sw}
      strokeDasharray={paint.strokeDasharray}
      strokeLinejoin="round"
    />
  )
}

function renderDiamond({ w, h, paint }) {
  const sw = paint.strokeWidth
  const points = `${w / 2},${sw / 2} ${w - sw / 2},${h / 2} ${w / 2},${h - sw / 2} ${sw / 2},${h / 2}`
  return (
    <polygon
      points={points}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderHexagon({ w, h, paint }) {
  const sw = paint.strokeWidth
  return (
    <polygon
      points={hexPoints(w, h, sw)}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderStar({ w, h, paint }) {
  const sw = paint.strokeWidth
  return (
    <polygon
      points={starPoints(w, h, 5, sw)}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderLine({ w, h, selected, paint }) {
  const lineSw = Math.max(paint.strokeWidthProp, paint.noStroke ? 2 : paint.strokeWidth) * 1.5
  const pad = Math.max(1, lineSw / 2)
  return (
    <>
      {selected && (
        <line
          x1={pad}
          y1={h / 2}
          x2={w - pad}
          y2={h / 2}
          stroke="rgba(25, 113, 194, 0.45)"
          strokeWidth={Math.max(lineSw + 3, 4)}
          strokeLinecap="round"
          strokeDasharray="4 3"
        />
      )}
      <line
        x1={pad}
        y1={h / 2}
        x2={w - pad}
        y2={h / 2}
        stroke={resolveLineStroke(paint)}
        strokeWidth={lineSw}
        strokeLinecap="round"
        strokeDasharray={paint.strokeDasharray}
      />
    </>
  )
}

function renderRectOrSquircle({ geo, box, props, paint }) {
  if (geo === 'squircle') {
    const inner = { w: box.innerW, h: box.innerH }
    const radius = box.rx > 0 ? box.rx : squircleRadiusFor(inner.w, inner.h)
    return (
      <path
        d={squirclePath({ ...inner, x: box.sw / 2, y: box.sw / 2, radius, smoothing: props.cornerSmoothing })}
        fill={paint.fillAttr}
        stroke={paint.stroke}
        strokeWidth={box.sw}
        strokeDasharray={paint.strokeDasharray}
        strokeLinejoin="round"
      />
    )
  }
  const rx = geo === 'pill' ? pillRadiusFor(box.svgW, box.svgH, box.sw) : box.rx
  const ry = geo === 'pill' ? rx : box.ry
  return (
    <rect
      x={box.sw / 2}
      y={box.sw / 2}
      width={box.innerW}
      height={box.innerH}
      rx={rx}
      ry={ry}
      fill={paint.fillAttr}
      stroke={paint.stroke}
      strokeWidth={box.sw}
      strokeDasharray={paint.strokeDasharray}
    />
  )
}

function renderIconPrimitive({ w, h, props, paint }) {
  const { Icon } = resolveCanvasIcon(props.icon)
  const size = Math.max(12, Math.min(w, h) * 0.78)
  return (
    <div className="nce-primitive__icon" aria-hidden>
      <Icon size={size} color={resolveIconColor(paint)} strokeWidth={2} />
    </div>
  )
}

const GEO_SVG_RENDERERS = {
  ellipse: renderEllipse,
  circle: renderEllipse,
  triangle: renderTriangle,
  trapezoid: renderTrapezoid,
  diamond: renderDiamond,
  pill: renderRectOrSquircle,
  squircle: renderRectOrSquircle,
  hexagon: renderHexagon,
  star: renderStar,
  line: renderLine,
}

function renderPrimitiveGeometry(ctx) {
  if (ctx.geo === 'icon') return renderIconPrimitive(ctx)
  const renderShape = GEO_SVG_RENDERERS[ctx.geo] ?? renderRectOrSquircle
  const shapeEl = renderShape(ctx)
  const { box, sketchId, shapeId } = ctx
  return (
    <svg width={box.svgW} height={box.svgH} viewBox={`0 0 ${box.svgW} ${box.svgH}`} overflow="visible" aria-hidden>
      {sketchId && <SketchFilter id={sketchId} seed={shapeId} x={-12} y={-12} width={box.svgW + 24} height={box.svgH + 24} />}
      {sketchId ? <g filter={`url(#${sketchId})`}>{shapeEl}</g> : shapeEl}
    </svg>
  )
}

function buildLabelTypeStyle(fontFamily, fontWeight) {
  const style = {}
  if (fontFamily) style.fontFamily = LABEL_FAMILIES[fontFamily] ?? fontFamily
  if (fontWeight != null) style.fontWeight = fontWeight
  return style
}

const EMPTY_TAP = { time: -Infinity, x: 0, y: 0 }
const LABEL_TAP_MAX_DIST_SQ = 16
const badgeReserveHeight = (size) => Math.round(size * 1.5) + Math.round(size * 0.4)

function hasModifierKey(e) {
  return Boolean(e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)
}

function isGroupedOutsideActive(store, shapeId) {
  return resolveGroupHit(store.shapes, shapeId, store.activeGroupId ?? null).targetId !== shapeId
}

function isEditBlocked(store, shapeId) {
  return store.currentTool !== 'select' || store.readonly || Boolean(store.shapes[shapeId]?.locked)
}

function isWithinTapDeadzone(prev, x, y) {
  const dx = x - prev.x
  const dy = y - prev.y
  return dx * dx + dy * dy <= LABEL_TAP_MAX_DIST_SQ
}

function resolveBadgeIcon(props, geo) {
  return props.labelIcon && geo !== 'icon' ? resolveCanvasIcon(props.labelIcon).Icon : null
}

function badgeMetrics(fontSize, hasBadge) {
  return {
    badgeSize: hasBadge ? Math.round(fontSize * 1.5) : 0,
    badgeGap: hasBadge ? Math.round(fontSize * 0.4) : 0,
  }
}

function resolveLabelFontSize({ geo, w, h, props, label, draft, isEditing, hasBadge }) {
  // Explicit labelFontSize wins; `fontSize` is the same intent from Em/style
  // (A6-360). Otherwise fit the live draft while editing so type does not stay
  // at the empty-label ceiling and then jump on commit.
  const explicit = props.labelFontSize ?? props.fontSize
  if (explicit != null) return explicit
  // Fit ceiling; toolbar shapes cap labels at body size (SHAPE_LABEL_MAX_FONT_SIZE).
  const ceiling = shapeLabelCeiling(props.labelMaxFontSize, w, h)
  const fitOptions = hasBadge ? { reserveHeight: badgeReserveHeight } : undefined
  if (isEditing) return fitEditingLabelFontSize(draft, label, w, h, geo, ceiling, fitOptions)
  return fitLabelFontSize(label, w, h, geo, ceiling, fitOptions)
}

function resolveLabelLayout({ geo, w, h, props, paint, label, draft, isEditing }) {
  // A glyph above the label (styled diagram boxes) reserves its vertical slice
  // before fitting so multiline/badge labels never clip.
  const BadgeIcon = resolveBadgeIcon(props, geo)
  const hasBadge = Boolean(BadgeIcon)
  const labelFontSize = resolveLabelFontSize({ geo, w, h, props, label, draft, isEditing, hasBadge })
  const { badgeSize, badgeGap } = badgeMetrics(labelFontSize, hasBadge)
  const fitBox = labelBoxFor(geo, w, h)
  const labelBox = hasBadge
    ? { ...fitBox, h: Math.max(labelFontSize, fitBox.h - badgeSize - badgeGap) }
    : fitBox
  const labelColor = props.labelColor || primitiveLabelColor(paint.fill, paint.noFill, paint.stroke, {
    fontSize: labelFontSize,
    fontWeight: props.labelFontWeight ?? 500,
  })
  // Styled diagram nodes set their label type from a style card.
  const labelTypeStyle = buildLabelTypeStyle(props.labelFontFamily, props.labelFontWeight)
  return { labelFontSize, BadgeIcon, badgeSize, badgeGap, labelBox, labelColor, labelTypeStyle }
}

function useLabelTapToEdit(shapeId, isEditing) {
  const startLabelEdit = useCallback((e) => {
    const store = useCanvasStore.getState()
    // Let dblclick bubble when inside a collapsed group so ShapeWrapper can drill in.
    if (isGroupedOutsideActive(store, shapeId)) return
    if (hasModifierKey(e) || isEditBlocked(store, shapeId)) {
      if (e.type === 'dblclick') e.stopPropagation()
      return
    }
    e.stopPropagation()
    e.preventDefault()
    store.setSelection([shapeId])
    store.setEditingId(shapeId)
  }, [shapeId])

  // No tap yet. Not -0 or 0: an event's timeStamp counts from when the page started,
  // so with 0 the first press in the page's first half second read as a second tap.
  const lastLabelTapRef = useRef(EMPTY_TAP)
  const onHitPointerDown = useCallback((e) => {
    const store = useCanvasStore.getState()
    if (
      isEditing
      || e.button !== 0
      || hasModifierKey(e)
      || isEditBlocked(store, shapeId)
      || isGroupedOutsideActive(store, shapeId)
    ) {
      lastLabelTapRef.current = EMPTY_TAP
      return
    }
    const now = e.timeStamp || Date.now()
    const x = e.clientX ?? 0
    const y = e.clientY ?? 0
    const prev = lastLabelTapRef.current
    if (now - prev.time < 500 && isWithinTapDeadzone(prev, x, y)) {
      startLabelEdit(e)
      lastLabelTapRef.current = EMPTY_TAP
      return
    }
    lastLabelTapRef.current = { time: now, x, y }
  }, [isEditing, shapeId, startLabelEdit])

  return { startLabelEdit, onHitPointerDown }
}

function usePrimitiveLabelEdit({ shapeId, geo, w, h, label, isEditing, onStopEdit, labelBoxHRef }) {
  const inputRef = useRef(null)
  const [draft, setDraft] = useState(label)
  const draftRef = useRef(draft)
  const wasEditingRef = useRef(isEditing)

  useEffect(() => {
    setDraft(label)
    draftRef.current = label
  }, [label])

  useEffect(() => {
    if (!isEditing || !inputRef.current) return
    inputRef.current.focus()
    inputRef.current.select()
    // Letters typed while the shape was opening, before this field had focus.
    const held = takeTypeAhead(shapeId)
    if (held) {
      draftRef.current = held
      setDraft(held)
    }
  }, [isEditing, shapeId])

  // Keep the textarea as tall as the wrapped draft, capped to the label box
  // (after badge deduction), so flex centering matches the display span.
  const syncEditHeight = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    const fallbackH = labelBoxFor(geo || 'rectangle', w, h).h
    const capH = labelBoxHRef.current > 0 ? labelBoxHRef.current : fallbackH
    el.style.height = `${Math.min(el.scrollHeight, Math.max(1, capH))}px`
  }, [w, h, geo, labelBoxHRef])

  useEffect(() => {
    if (isEditing) syncEditHeight()
  }, [isEditing, draft, syncEditHeight])

  // Reads the live label, so a commit and the exit effect after it never
  // record the same change twice.
  const persistLabel = useCallback(() => {
    const trimmed = (draftRef.current ?? '').trim()
    const store = useCanvasStore.getState()
    const current = store.shapes[shapeId]?.props?.label ?? ''
    if (trimmed === current) return
    history.execute(updateShapesCommand(store, [{ id: shapeId, props: { label: trimmed } }]))
  }, [shapeId])

  const commitLabel = useCallback(() => {
    persistLabel()
    onStopEdit?.()
  }, [persistLabel, onStopEdit])

  useEffect(() => {
    if (wasEditingRef.current && !isEditing) persistLabel()
    wasEditingRef.current = isEditing
  }, [isEditing, persistLabel])

  const onInputChange = useCallback((e) => {
    draftRef.current = e.target.value
    setDraft(e.target.value)
    requestAnimationFrame(syncEditHeight)
  }, [syncEditHeight])

  return { inputRef, draft, onInputChange, commitLabel, syncEditHeight }
}

function buildLabelLayerStyle(geo, h, BadgeIcon, badgeGap) {
  const style = {}
  // A triangle is widest near its base, so its label sits low.
  if (geo === 'triangle') style.paddingTop = h * 0.36
  if (BadgeIcon) {
    style.flexDirection = 'column'
    style.gap = badgeGap
  }
  return style
}

function PrimitiveLabelInput({ draft, layout, inputRef, onInputChange, onCommit }) {
  const { labelColor, labelFontSize, labelTypeStyle, labelBox } = layout
  const handleKeyDown = (e) => {
    e.stopPropagation()
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
      e.preventDefault()
      onCommit()
    }
  }
  return (
    <textarea
      ref={inputRef}
      className="nce-primitive__label-input"
      data-testid="primitive-label-input"
      data-font-size={labelFontSize}
      value={draft}
      placeholder="Label"
      rows={1}
      wrap="soft"
      spellCheck={false}
      style={{
        color: labelColor,
        fontSize: labelFontSize,
        ...labelTypeStyle,
        width: labelBox.w,
        maxWidth: labelBox.w,
        maxHeight: labelBox.h,
      }}
      onChange={onInputChange}
      onBlur={onCommit}
      onKeyDown={handleKeyDown}
      onPointerDown={stopPointer}
    />
  )
}

function PrimitiveLabelOverlay({ geo, h, label, draft, isEditing, layout, inputRef, onInputChange, onCommit }) {
  const { BadgeIcon, badgeSize, badgeGap, labelColor, labelFontSize, labelTypeStyle, labelBox } = layout
  const layerClass = `nce-primitive__label-layer${isEditing ? ' nce-primitive__label-layer--editing' : ''}`
  const layerStyle = buildLabelLayerStyle(geo, h, BadgeIcon, badgeGap)

  let textNode = null
  if (isEditing) {
    textNode = (
      <PrimitiveLabelInput
        draft={draft}
        layout={layout}
        inputRef={inputRef}
        onInputChange={onInputChange}
        onCommit={onCommit}
      />
    )
  } else if (label) {
    textNode = (
      <span
        className="nce-primitive__label"
        data-font-size={labelFontSize}
        style={{
          color: labelColor,
          fontSize: labelFontSize,
          ...labelTypeStyle,
          maxWidth: labelBox.w,
          maxHeight: labelBox.h,
        }}
      >
        {label}
      </span>
    )
  }

  return (
    <div className={layerClass} style={layerStyle} onPointerDown={isEditing ? stopPointer : undefined}>
      {BadgeIcon && (
        <BadgeIcon className="nce-primitive__label-icon" size={badgeSize} color={labelColor} strokeWidth={1.75} aria-hidden />
      )}
      {textNode}
    </div>
  )
}

function PrimitiveToolbarPortal({ shape, camera, toolbarRoot }) {
  if (!toolbarRoot) return null
  const shapeScreenTop = (shape.y + camera.y) * camera.z
  const shapeScreenBottom = (shape.y + shape.h + camera.y) * camera.z
  const idealLeft = (shape.x + shape.w / 2 + camera.x) * camera.z
  const idealTop = shapeScreenTop - 10 * camera.z - PRIMITIVE_TOOLBAR_H
  return (
    <WritingToolbarPortal
      toolbarRoot={toolbarRoot}
      idealLeft={idealLeft}
      idealTop={idealTop}
      shapeScreenTop={shapeScreenTop}
      shapeScreenBottom={shapeScreenBottom}
    >
      <NativeRichTextToolbar variant="primitive" shapeId={shape.id} />
    </WritingToolbarPortal>
  )
}

export function PrimitiveShape({ shape, selected = false, isEditing = false, onStopEdit }) {
  // Gated on `selected`: these only place and show this shape's own floating
  // toolbar, so an unselected shape must not re-render on pan, selection or drag.
  const camera = useToolbarCamera(selected)
  const soleSelected = useCanvasStore(s => selected && isSoleUnlocked(s, shape))
  const isDragging = useCanvasStore(s => selected && s.isDragging)
  const [toolbarRoot, setToolbarRoot] = useState(null)

  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  const { w, h } = shape
  const props = readPrimitiveProps(shape.props)
  const { geo, opacity, borderRadius, sketch } = props
  const label = props.label ?? ''

  const labelBoxHRef = useRef(0)
  const { inputRef, draft, onInputChange, commitLabel, syncEditHeight } = usePrimitiveLabelEdit({
    shapeId: shape.id,
    geo,
    w,
    h,
    label,
    isEditing,
    onStopEdit,
    labelBoxHRef,
  })
  const { startLabelEdit, onHitPointerDown } = useLabelTapToEdit(shape.id, isEditing)

  const paint = resolvePrimitivePaint(props)
  const box = primitiveSvgBox(w, h, paint.strokeWidth, borderRadius)
  const sketchId = sketch ? sketchFilterId(shape.id) : null
  const layout = resolveLabelLayout({ geo, w, h, props, paint, label, draft, isEditing })
  labelBoxHRef.current = layout.labelBox.h

  useEffect(() => {
    if (isEditing) syncEditHeight()
  }, [isEditing, layout.labelBox.h, syncEditHeight])

  const showToolbar = selected && soleSelected && !isDragging && !isEditing

  return (
    <>
      <div
        className={`nce-primitive${geo === 'icon' ? ' nce-primitive--icon' : ''}`}
        style={{ opacity, width: '100%', height: '100%' }}
      >
        {renderPrimitiveGeometry({ geo, w, h, selected, box, props, paint, sketchId, shapeId: shape.id })}

        {/* Transparent hit target — SVG dblclick is unreliable; label layer is display-only when idle */}
        {!isEditing && (
          <div
            className="nce-primitive__hit-surface"
            onPointerDown={onHitPointerDown}
            onDoubleClick={startLabelEdit}
          />
        )}

        <PrimitiveLabelOverlay
          geo={geo}
          h={h}
          label={label}
          draft={draft}
          isEditing={isEditing}
          layout={layout}
          inputRef={inputRef}
          onInputChange={onInputChange}
          onCommit={commitLabel}
        />
      </div>

      {showToolbar && <PrimitiveToolbarPortal shape={shape} camera={camera} toolbarRoot={toolbarRoot} />}
    </>
  )
}

function hexPoints(w, h, pad = 2) {
  const cx = w / 2, cy = h / 2
  const rx = Math.max(0, w / 2 - pad), ry = Math.max(0, h / 2 - pad)
  const pts = []
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6
    pts.push(`${(cx + rx * Math.cos(a)).toFixed(2)},${(cy + ry * Math.sin(a)).toFixed(2)}`)
  }
  return pts.join(' ')
}

function starPoints(w, h, points = 5, pad = 2) {
  const cx = w / 2, cy = h / 2
  const outerR = Math.max(0, Math.min(w, h) / 2 - pad)
  const innerR = outerR * 0.4
  const step = Math.PI / points
  const path = []
  for (let i = 0; i < 2 * points; i++) {
    const angle = i * step - Math.PI / 2
    const r = i % 2 === 0 ? outerR : innerR
    path.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`)
  }
  return path.join(' ')
}
