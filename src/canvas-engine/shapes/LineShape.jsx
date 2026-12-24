/**
 * A6 Canvas Engine — Line Shape (multi-point path / spline)
 */
import { memo } from 'react'
import { useCanvasStore } from '../core/store'
import { connectorHandleHitRadius, connectorHandlePickStroke } from '../utils/connectorHit'
import { buildLinePathD, linePagePoints } from '../utils/connectorGeometry'

/** Line hit targets only intercept pointer events when the select tool is active. */
export function isLineHitInteractive(currentTool) {
  return !currentTool || currentTool === 'select'
}

function strokeDashForLine(dash, strokeWidth) {
  if (dash === 'dashed') return '8,6'
  if (dash === 'dotted') return `${Math.max(2, strokeWidth * 0.35)},${Math.max(14, strokeWidth * 3.6)}`
  return undefined
}

function LineHandles({
  shapeId,
  pathD,
  pagePts,
  first,
  last,
  pickStroke,
  handleHitR,
  handleVisualR,
  interactive,
  onBodyStart,
  onEndpointStart,
}) {
  const bodyStyle = interactive ? { pointerEvents: 'stroke', cursor: 'move' } : { pointerEvents: 'none' }
  const endStyle = interactive ? { cursor: 'crosshair', pointerEvents: 'all' } : { pointerEvents: 'none' }
  const bodyDown = interactive && onBodyStart
    ? (e) => {
        e.stopPropagation()
        onBodyStart(shapeId, e)
      }
    : undefined
  const endpointDown = (endpoint, pointIndex) =>
    interactive
      ? (e) => {
          e.stopPropagation()
          onEndpointStart?.(shapeId, e, { endpoint, pointIndex, pagePts })
        }
      : undefined

  return (
    <g className="nce-line-handles" data-id={shapeId}>
      {onBodyStart && (
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={pickStroke}
          style={bodyStyle}
          onPointerDown={bodyDown}
        />
      )}
      <circle
        cx={first.x}
        cy={first.y}
        r={handleHitR}
        fill="transparent"
        style={endStyle}
        onPointerDown={endpointDown('start', 0)}
      />
      <circle cx={first.x} cy={first.y} r={handleVisualR} fill="white" stroke="#1971C2" strokeWidth={2}
        style={{ pointerEvents: 'none' }} />
      <circle
        cx={last.x}
        cy={last.y}
        r={handleHitR}
        fill="transparent"
        style={endStyle}
        onPointerDown={endpointDown('end', pagePts.length - 1)}
      />
      <circle cx={last.x} cy={last.y} r={handleVisualR} fill="white" stroke="#1971C2" strokeWidth={2}
        style={{ pointerEvents: 'none' }} />
    </g>
  )
}

export const LineShape = memo(function LineShape({
  shape,
  selected,
  _onSelect,
  onEndpointStart,
  onBodyStart,
  hitOnly = false,
  handlesOnly = false,
  zoom = 1,
  currentTool,
}) {
  const storeTool = useCanvasStore((s) => s.currentTool)
  const interactive = isLineHitInteractive(currentTool ?? storeTool)
  const {
    points: _points = [],
    spline = 'line',
    color = '#2A2928',
    strokeWidth = 1,
    dash = 'solid',
  } = shape.props || {}

  const pagePts = linePagePoints(shape)
  const pathD = buildLinePathD(pagePts, spline)
  const strokeDasharray = strokeDashForLine(dash, strokeWidth)

  if (!pathD) return null

  const first = pagePts[0]
  const last = pagePts[pagePts.length - 1]
  const handleHitR = connectorHandleHitRadius(zoom)
  const handleVisualR = Math.max(6, 8 / Math.max(zoom, 0.35))
  const pickStroke = connectorHandlePickStroke(zoom, strokeWidth)
  // The always-on hit layer sits above every shape, so its band stays close to
  // the ink (about 6 screen px each side). The select tool's page-space test
  // still grabs a line from further off in empty canvas.
  const layerHitStroke = strokeWidth + 12 / Math.max(zoom, 0.2)

  if (handlesOnly && first && last) {
    return (
      <LineHandles
        shapeId={shape.id}
        pathD={pathD}
        pagePts={pagePts}
        first={first}
        last={last}
        pickStroke={pickStroke}
        handleHitR={handleHitR}
        handleVisualR={handleVisualR}
        interactive={interactive}
        onBodyStart={onBodyStart}
        onEndpointStart={onEndpointStart}
      />
    )
  }

  return (
    <g
      className={`nce-line${selected ? ' nce-line--selected' : ''}`}
      data-id={shape.id}
    >
      {!hitOnly && selected && (
        <path
          d={pathD}
          fill="none"
          stroke="rgba(25, 113, 194, 0.45)"
          strokeWidth={Math.max(strokeWidth + 3, 4)}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="4 3"
          style={{ pointerEvents: 'none' }}
        />
      )}

      {!hitOnly && (
        <path
          d={pathD}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={strokeDasharray}
          style={{ pointerEvents: 'none' }}
        />
      )}

      {hitOnly && (
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={layerHitStroke}
          style={interactive ? { cursor: 'move', pointerEvents: 'stroke' } : { pointerEvents: 'none' }}
          onPointerDown={interactive ? (e) => {
            e.stopPropagation()
            onBodyStart?.(shape.id, e)
          } : undefined}
        />
      )}
    </g>
  )
})
