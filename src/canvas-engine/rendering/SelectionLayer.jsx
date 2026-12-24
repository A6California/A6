/**
 * A6 Canvas Engine — Selection Layer
 *
 * Best-practice selection UX (Figma/Excalidraw approach):
 *  - Thin outline only while dragging — no handles to avoid visual noise
 *  - Corner handles only (4) on hover-over/release — not 8 midpoints
 *  - Rotation handle only when hovering the selection bounding box
 *  - Snap/alignment guides as thin dashed lines
 *  - W×H dimensions label below selection
 *
 * Why corner-only handles:
 *  - 8 handles is overwhelming for small shapes
 *  - Corner handles are sufficient for most resize operations
 *  - Midpoint handles appear on larger shapes when the user needs them
 */
import { memo } from 'react'
import { useCanvasStore } from '../core/store'
import { LockIcon } from './contextMenuIcons'

const CORNER_RADIUS = 4       // handle circle radius (px)
const MIN_MIDPOINT_SIZE = 80  // show midpoint handles only when shape screen-size > this

function pageToScreen(box, camera) {
  const { x: cx, y: cy, z } = camera
  return {
    x: (box.x + cx) * z,
    y: (box.y + cy) * z,
    w: box.w * z,
    h: box.h * z,
  }
}

// Corners only — clean, uncluttered
const CORNER_HANDLES = ['nw', 'ne', 'se', 'sw']
// Midpoint handles — only shown on larger shapes
const MID_HANDLES = ['n', 'e', 's', 'w']

function handlePosition(anchor, sx, sy, sw, sh) {
  switch (anchor) {
    case 'nw': return { x: sx,          y: sy }
    case 'n':  return { x: sx + sw / 2, y: sy }
    case 'ne': return { x: sx + sw,     y: sy }
    case 'e':  return { x: sx + sw,     y: sy + sh / 2 }
    case 'se': return { x: sx + sw,     y: sy + sh }
    case 's':  return { x: sx + sw / 2, y: sy + sh }
    case 'sw': return { x: sx,          y: sy + sh }
    case 'w':  return { x: sx,          y: sy + sh / 2 }
    default:   return { x: sx, y: sy }
  }
}

const CANVAS_SELECTED = '#1971C2'
const CANVAS_SELECTED_WASH = 'rgba(25, 113, 194, 0.08)'
const CANVAS_SELECTED_DIM = 'rgba(25, 113, 194, 0.85)'
const SIZE_MATCH_COLOR = CANVAS_SELECTED
const SIZE_MATCH_OFFSET = 10
const SIZE_MATCH_TICK = 4

/**
 * Equal-size indicator (Figma / tldraw): a dimension bar on every box that
 * shares the matched width (above) or height (right), labelled with the value.
 */
function SizeMatchIndicator({ guide, camera }) {
  const label = String(Math.round(guide.value))
  const labelW = label.length * 5.6 + 10
  return (
    <g data-snap-guide="size" data-snap-axis={guide.axis} style={{ pointerEvents: 'none' }}>
      {guide.boxes.map((box, i) => {
        const sb = pageToScreen(box, camera)
        if (guide.axis === 'w') {
          const y = sb.y - SIZE_MATCH_OFFSET
          const x2 = sb.x + sb.w
          const mid = sb.x + sb.w / 2
          return (
            <g key={i}>
              <line x1={sb.x} y1={y} x2={x2} y2={y} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
              <line x1={sb.x} y1={y - SIZE_MATCH_TICK} x2={sb.x} y2={y + SIZE_MATCH_TICK} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
              <line x1={x2} y1={y - SIZE_MATCH_TICK} x2={x2} y2={y + SIZE_MATCH_TICK} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
              <rect x={mid - labelW / 2} y={y - 7} width={labelW} height={14} rx={3} fill={SIZE_MATCH_COLOR} />
              <text x={mid} y={y + 3.5} textAnchor="middle" fill="#fff" fontSize="9"
                fontFamily="'Inter', system-ui, sans-serif" fontWeight="600">{label}</text>
            </g>
          )
        }
        const x = sb.x + sb.w + SIZE_MATCH_OFFSET
        const y2 = sb.y + sb.h
        const mid = sb.y + sb.h / 2
        return (
          <g key={i}>
            <line x1={x} y1={sb.y} x2={x} y2={y2} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
            <line x1={x - SIZE_MATCH_TICK} y1={sb.y} x2={x + SIZE_MATCH_TICK} y2={sb.y} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
            <line x1={x - SIZE_MATCH_TICK} y1={y2} x2={x + SIZE_MATCH_TICK} y2={y2} stroke={SIZE_MATCH_COLOR} strokeWidth="1" />
            <rect x={x - labelW / 2} y={mid - 7} width={labelW} height={14} rx={3} fill={SIZE_MATCH_COLOR} />
            <text x={x} y={mid + 3.5} textAnchor="middle" fill="#fff" fontSize="9"
              fontFamily="'Inter', system-ui, sans-serif" fontWeight="600">{label}</text>
          </g>
        )
      })}
    </g>
  )
}

/** Shapes that draw their own selected state (endpoint handles, stroke) instead of a box. */
function hasOwnSelectionChrome(shape) {
  return shape.type === 'arrow' || shape.type === 'line'
    || (shape.type === 'primitive' && shape.props?.geo === 'line')
}

function hasUnlockedSelection(selectedShapes) {
  return selectedShapes.some((s) => !s?.locked)
}

function isBoxResizableShape(singleShape, isEditingSelection) {
  if (!singleShape || isEditingSelection) return false
  return !hasOwnSelectionChrome(singleShape)
}

function computeHandleVisibility({
  showSelectionChrome,
  screenBox,
  isDragging,
  selectedShapes,
  singleShape,
  isLinePrimitive,
  isEditingSelection,
  inImageFramingMode,
}) {
  const anyUnlocked = hasUnlockedSelection(selectedShapes)
  const allLocked = selectedShapes.length > 0 && !anyUnlocked
  if (!showSelectionChrome || !screenBox || isDragging || !anyUnlocked) {
    return {
      showCornerHandles: false,
      showLineEdgeHandles: false,
      showMidpoints: false,
      showMultiHandles: false,
      allLocked,
    }
  }
  if (selectedShapes.length > 1) {
    return {
      showCornerHandles: false,
      showLineEdgeHandles: false,
      showMidpoints: false,
      showMultiHandles: true,
      allLocked: false,
    }
  }
  const boxResizable = isBoxResizableShape(singleShape, isEditingSelection)
  return {
    showCornerHandles: boxResizable,
    showLineEdgeHandles: Boolean(isLinePrimitive && !isEditingSelection),
    showMidpoints: boxResizable && (inImageFramingMode || (screenBox.w > MIN_MIDPOINT_SIZE && screenBox.h > MIN_MIDPOINT_SIZE)),
    showMultiHandles: false,
    allLocked: false,
  }
}

function selectionOutlineCursor(selectionOutlinePassthrough, inImageFramingMode, allLocked) {
  if (selectionOutlinePassthrough || inImageFramingMode || allLocked) return 'default'
  return 'move'
}

/**
 * Multi-selection: a thin outline on each selected shape (Figma pattern).
 * The group box alone can sit off-screen after ⌘A on a board larger than the
 * view, which left a full selection with nothing visible. Only shapes that
 * touch the viewport are drawn, so ⌘A on a big board stays cheap.
 */
export function memberOutlines(shapes, camera, viewportW, viewportH) {
  const out = []
  for (const shape of shapes) {
    if (hasOwnSelectionChrome(shape)) continue
    const box = pageToScreen(shape, camera)
    if (!(box.w > 0 && box.h > 0)) continue
    if (box.x > viewportW || box.y > viewportH || box.x + box.w < 0 || box.y + box.h < 0) continue
    out.push({ id: shape.id, box, rotation: shape.rotation || 0 })
  }
  return out
}

const LOCK_BADGE = 18
const LOCK_BADGE_ICON = 11
const LOCK_BADGE_INSET = 5

/**
 * The locked members of a selection that also has unlocked ones, each with the
 * middle of its badge: just inside the top-right corner, so it never sits under
 * the resize handle. A box too small to hold the badge gets none.
 */
export function lockBadges(members, selectedShapes) {
  if (!hasUnlockedSelection(selectedShapes)) return []
  const lockedIds = new Set(selectedShapes.filter((s) => s.locked).map((s) => s.id))
  const reach = LOCK_BADGE_INSET + LOCK_BADGE / 2
  return members
    .filter(({ id, box }) => lockedIds.has(id) && Math.min(box.w, box.h) >= reach * 2)
    .map(({ id, box, rotation }) => {
      const turn = (rotation * Math.PI) / 180
      const dx = box.w / 2 - reach
      const dy = reach - box.h / 2
      return {
        id,
        x: box.x + box.w / 2 + dx * Math.cos(turn) - dy * Math.sin(turn),
        y: box.y + box.h / 2 + dx * Math.sin(turn) + dy * Math.cos(turn),
      }
    })
}

function LockBadge({ id, x, y }) {
  return (
    <g data-lock-badge={id} color={CANVAS_SELECTED}>
      <circle cx={x} cy={y} r={LOCK_BADGE / 2} fill="var(--color-canvas-bg, #F5F5F5)" />
      <LockIcon size={LOCK_BADGE_ICON} x={x - LOCK_BADGE_ICON / 2} y={y - LOCK_BADGE_ICON / 2} />
    </g>
  )
}

function Handle({ anchor, pos, onResizeStart }) {
  return (
    <g>
      {/* White fill background */}
      <circle
        cx={pos.x} cy={pos.y}
        r={CORNER_RADIUS + 1.5}
        fill="white"
        style={{ pointerEvents: 'none' }}
      />
      {/* Colored border, interactive */}
      <circle
        cx={pos.x} cy={pos.y}
        r={CORNER_RADIUS}
        fill="white"
        stroke={CANVAS_SELECTED}
        strokeWidth="1.5"
        data-resize-anchor={anchor}
        style={{ pointerEvents: 'all', cursor: `${anchor}-resize` }}
        onPointerDown={(e) => {
          e.stopPropagation()
          onResizeStart?.(anchor, e)
        }}
      />
    </g>
  )
}

const FILL_SCALE_INSET = 14
const FILL_HANDLE_R = 3.5

/** Zoom image inside frame — inset from outer resize handles */
function ImageFillScaleHandle({ anchor, pos, shapeId, onImageFillScaleStart }) {
  const cursor =
    anchor === 'nw' || anchor === 'se' ? 'nwse-resize'
      : anchor === 'ne' || anchor === 'sw' ? 'nesw-resize'
      : 'nwse-resize'
  return (
    <g>
      <circle
        cx={pos.x} cy={pos.y}
        r={FILL_HANDLE_R + 1.5}
        fill="white"
        style={{ pointerEvents: 'none' }}
      />
      <circle
        cx={pos.x} cy={pos.y}
        r={FILL_HANDLE_R}
        fill="white"
        stroke={CANVAS_SELECTED}
        strokeWidth="1.5"
        style={{ pointerEvents: 'all', cursor }}
        onPointerDown={(e) => {
          e.stopPropagation()
          onImageFillScaleStart?.(shapeId, e)
        }}
      />
    </g>
  )
}

function SelectionLayerActive({
  camera,
  viewportW,
  viewportH,
  selectedShapes,
  marquee,
  snapGuides = [],
  isDragging = false,
  onResizeStart,
  onImageFillScaleStart,
  _onRotateStart,
}) {
  const currentTool = useCanvasStore(s => s.currentTool)
  const editingId = useCanvasStore(s => s.editingId)
  const imageFramingShapeId = useCanvasStore(s => s.imageFramingShapeId)
  // While drawing, hide the blue box/handles so ink mode does not read as "select mode"
  const showSelectionChrome = currentTool !== 'draw' && currentTool !== 'highlight'

  // Compute combined bounding box of all selected shapes
  let selBox = null
  if (selectedShapes.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const s of selectedShapes) {
      minX = Math.min(minX, s.x)
      minY = Math.min(minY, s.y)
      maxX = Math.max(maxX, s.x + s.w)
      maxY = Math.max(maxY, s.y + s.h)
    }
    selBox = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
  }

  const screenBox = selBox ? pageToScreen(selBox, camera) : null

  // For a single rotated shape, the selection box and handles must rotate
  // around the shape's screen-space centre to match the CSS transform on the div.
  const singleShape   = selectedShapes.length === 1 ? selectedShapes[0] : null
  // Single selected shape in inline text edit — selection SVG must not use pointer-events:all
  // on the outline or handles, or it blocks ProseMirror (caret, drag-select).
  const isEditingSelection = Boolean(singleShape && editingId === singleShape.id)
  const shapeRotation = singleShape?.rotation ?? 0
  const selCenterX    = screenBox ? screenBox.x + screenBox.w / 2 : 0
  const selCenterY    = screenBox ? screenBox.y + screenBox.h / 2 : 0
  const rotateAttr    = shapeRotation
    ? `rotate(${shapeRotation}, ${selCenterX}, ${selCenterY})`
    : undefined

  const members = showSelectionChrome && selectedShapes.length > 1
    ? memberOutlines(selectedShapes, camera, viewportW, viewportH)
    : []

  // Arrows interact via their own SVG hit path — selection rect must not block them
  const isArrow = singleShape?.type === 'arrow'
  const isLinePath = singleShape?.type === 'line'
  const isLinePrimitive = singleShape?.type === 'primitive' && singleShape?.props?.geo === 'line'
  const isPrimitive = singleShape?.type === 'primitive'
  const isMindnode = singleShape?.type === 'mindnode'
  // Primitive labels and mindnode file-rename: the outline must not steal
  // pointerdown from the body (click-when-selected opens the editor).
  const selectionOutlinePassthrough = isEditingSelection || isPrimitive || isMindnode
  const isSingleImage =
    Boolean(singleShape?.type === 'image' && !singleShape?.locked)
  const inImageFramingMode = Boolean(
    isSingleImage && singleShape && imageFramingShapeId === singleShape.id
  )
  // Corner resize box is wrong for connectors — arrows/lines use endpoint handles.
  const {
    showCornerHandles,
    showLineEdgeHandles,
    showMidpoints,
    showMultiHandles,
    allLocked,
  } = computeHandleVisibility({
    showSelectionChrome,
    screenBox,
    isDragging,
    selectedShapes,
    singleShape,
    isLinePrimitive,
    isEditingSelection,
    inImageFramingMode,
  })
  const outlineCursor = selectionOutlineCursor(selectionOutlinePassthrough, inImageFramingMode, allLocked)

  const dimLabel = selBox
    ? `${Math.round(selBox.w)} × ${Math.round(selBox.h)}${
        inImageFramingMode ? ' · Esc · ⌥ inset' : ''
      }`
    : null
  const showDimLabel = showSelectionChrome && screenBox && dimLabel && !isArrow && !isLinePath && !isLinePrimitive
  const inset = screenBox
    ? Math.min(
        FILL_SCALE_INSET,
        screenBox.w * 0.18,
        screenBox.h * 0.18,
        screenBox.w / 2 - FILL_HANDLE_R - 2,
        screenBox.h / 2 - FILL_HANDLE_R - 2
      )
    : FILL_SCALE_INSET
  const showImageFillHandles =
    showSelectionChrome
    && showCornerHandles
    && isSingleImage
    && inImageFramingMode
    && onImageFillScaleStart
    && screenBox
    && screenBox.w > FILL_SCALE_INSET * 3
    && screenBox.h > FILL_SCALE_INSET * 3

  return (
    <svg
      className="nce-selection-layer"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: viewportW,
        height: viewportH,
        pointerEvents: 'none',
        overflow: 'visible',
      }}
      aria-hidden="true"
    >
      {/* Snap/alignment guides */}
      {snapGuides.map((g, i) => {
        const isGutter = !!g.gutter
        const stroke = CANVAS_SELECTED
        const dasharray = isGutter ? '3,4' : '4,3'
        if (g.type === 'v') {
          const sx = (g.x + camera.x) * camera.z
          return <line key={i} x1={sx} y1={0} x2={sx} y2={viewportH} data-snap-guide="v"
            stroke={stroke} strokeWidth="1" strokeOpacity="0.7" strokeDasharray={dasharray}
            style={{ pointerEvents: 'none' }} />
        }
        if (g.type === 'h') {
          const sy = (g.y + camera.y) * camera.z
          return <line key={i} x1={0} y1={sy} x2={viewportW} y2={sy} data-snap-guide="h"
            stroke={stroke} strokeWidth="1" strokeOpacity="0.7" strokeDasharray={dasharray}
            style={{ pointerEvents: 'none' }} />
        }
        if (g.type === 'size') return <SizeMatchIndicator key={i} guide={g} camera={camera} />
        return null
      })}

      {/* Marquee selection box */}
      {showSelectionChrome && marquee && (
        <rect
          className="nce-selection-box"
          x={Math.min(marquee.x1, marquee.x2)}
          y={Math.min(marquee.y1, marquee.y2)}
          width={Math.abs(marquee.x2 - marquee.x1)}
          height={Math.abs(marquee.y2 - marquee.y1)}
          fill={CANVAS_SELECTED_WASH}
          stroke={CANVAS_SELECTED}
          strokeWidth="1"
          strokeDasharray="4,3"
        />
      )}

      {/* Multi-selection: one thin outline per selected shape on screen */}
      {members.map(({ id, box, rotation }) => (
        <rect
          key={id}
          data-selection-member={id}
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          fill="none"
          stroke={CANVAS_SELECTED}
          strokeWidth="1.5"
          strokeOpacity={isDragging ? 0.5 : 0.9}
          rx={2}
          transform={rotation ? `rotate(${rotation}, ${box.x + box.w / 2}, ${box.y + box.h / 2})` : undefined}
          style={{ pointerEvents: 'none' }}
        />
      ))}

      {/* Mixed selection: which members are locked and will stay behind */}
      {lockBadges(members, selectedShapes).map((badge) => <LockBadge key={badge.id} {...badge} />)}

      {/* Selection outline + handles — rotated to match the shape's CSS transform */}
      <g transform={rotateAttr}>

        {/* Selection outline — hidden for arrows / lines / line primitives (endpoint handles instead) */}
        {showSelectionChrome && screenBox && !isArrow && !isLinePath && !isLinePrimitive && (
          <rect
            x={screenBox.x - 1}
            y={screenBox.y - 1}
            width={screenBox.w + 2}
            height={screenBox.h + 2}
            fill="none"
            stroke={CANVAS_SELECTED}
            strokeWidth={isDragging ? 1 : 1.5}
            strokeOpacity={isDragging ? 0.6 : 1}
            strokeDasharray={
              inImageFramingMode
                ? '6,4'
                : (isDragging || selectedShapes.length > 1 ? '5,3' : undefined)
            }
            rx={CORNER_RADIUS}
            style={{
              // Framing mode: clicks pass through to the photo for pan; outer handles still resize/move via handles.
              pointerEvents: selectionOutlinePassthrough
                ? 'none'
                : inImageFramingMode
                  ? 'none'
                  : 'all',
              cursor: outlineCursor,
            }}
          />
        )}

        {/* Corner handles — single selection, not while dragging */}
        {showCornerHandles && CORNER_HANDLES.map(anchor => {
          const pos = handlePosition(anchor, screenBox.x, screenBox.y, screenBox.w, screenBox.h)
          return <Handle key={anchor} anchor={anchor} pos={pos} onResizeStart={onResizeStart} />
        })}

        {showImageFillHandles && CORNER_HANDLES.map((anchor) => {
          const pos = handlePosition(
            anchor,
            screenBox.x + inset,
            screenBox.y + inset,
            screenBox.w - inset * 2,
            screenBox.h - inset * 2
          )
          return (
            <ImageFillScaleHandle
              key={`fill-${anchor}`}
              anchor={anchor}
              pos={pos}
              shapeId={singleShape.id}
              onImageFillScaleStart={onImageFillScaleStart}
            />
          )
        })}

        {/* Line primitive: stretch length via east/west only */}
        {showLineEdgeHandles && ['w', 'e'].map(anchor => {
          const pos = handlePosition(anchor, screenBox.x, screenBox.y, screenBox.w, screenBox.h)
          return <Handle key={`line-${anchor}`} anchor={anchor} pos={pos} onResizeStart={onResizeStart} />
        })}

        {/* Midpoint handles — only on larger shapes */}
        {showMidpoints && MID_HANDLES.map(anchor => {
          const pos = handlePosition(anchor, screenBox.x, screenBox.y, screenBox.w, screenBox.h)
          return <Handle key={anchor} anchor={anchor} pos={pos} onResizeStart={onResizeStart} />
        })}

        {/* Multi-selection: corner handles wired to onResizeStart, no rotation */}
        {showMultiHandles && CORNER_HANDLES.map(anchor => {
          const pos = handlePosition(anchor, screenBox.x, screenBox.y, screenBox.w, screenBox.h)
          return <Handle key={anchor} anchor={anchor} pos={pos} onResizeStart={onResizeStart} />
        })}

      </g>{/* end rotation group */}

      {/* W×H label — always axis-aligned for readability, outside the rotation group */}
      {showDimLabel && (
        <g style={{ pointerEvents: 'none' }}>
          {(() => {
            const lw = dimLabel.length * 5.2 + 14
            // Pin the label to the bottom of the UN-rotated bounding box so it
            // stays in a predictable position below the shape at any rotation.
            const lx = selCenterX - lw / 2
            const ly = screenBox.y + screenBox.h + 8
            return (
              <>
                <rect x={lx} y={ly} width={lw} height={16} rx={3.5}
                  fill={isDragging ? CANVAS_SELECTED_DIM : 'rgba(26,26,26,0.7)'} />
                <text
                  x={selCenterX}
                  y={ly + 11}
                  textAnchor="middle"
                  fill="rgba(255,255,255,0.92)"
                  fontSize="9"
                  fontFamily="'Inter', system-ui, sans-serif"
                  fontWeight="500"
                  letterSpacing="0.04em"
                  style={{ userSelect: 'none' }}
                >
                  {dimLabel}
                </text>
              </>
            )
          })()}
        </g>
      )}
    </svg>
  )
}

function SelectionLayerWithCamera(props) {
  const storeCamera = useCanvasStore((s) => (props.camera ? null : s.camera))
  return <SelectionLayerActive {...props} camera={props.camera ?? storeCamera} />
}

export const SelectionLayer = memo(function SelectionLayer(props) {
  const { selectedShapes, marquee, snapGuides } = props
  if (!selectedShapes.length && !marquee && !snapGuides?.length) return null
  return <SelectionLayerWithCamera {...props} />
})
