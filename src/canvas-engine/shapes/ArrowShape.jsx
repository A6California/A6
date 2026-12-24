/**
 * A6 Canvas Engine — Arrow Shape
 *
 * Connectors support direct (straight/curved) and elbow (orthogonal) routing,
 * multiple cap styles, bindings, labels, and draggable bend/endpoints.
 */

import { memo } from 'react'
import {
  barCapPath,
  diamondCapPath,
  openArrowheadPath,
  triangleCapPath,
} from '../utils/arrowCaps'
import { buildTrimmedCubicPathD, buildTrimmedCurvedRoutePathD, buildTrimmedElbowPathD, buildTrimmedPolylinePathD, buildTrimmedShaftPathD } from '../utils/arrowShaftTrim'
import { resolveArrowRoute, routeEnds } from '../utils/connectorGeometry'
import { connectorHandleHitRadius, connectorHandlePickStroke } from '../utils/connectorHit'
import { SketchFilter, sketchFilterId } from './SketchFilter'

const LABEL_FAMILIES = {
  serif: 'Georgia, var(--font-serif, serif)',
  sans: "'Inter', var(--font-sans, system-ui, sans-serif)",
  mono: "'SF Mono', 'Courier New', monospace",
}

function CapGlyph({ cap, px, py, tdx, tdy, color, strokeWidth, headSize, dotR }) {
  if (cap === 'arrow') {
    return (
      <path
        d={openArrowheadPath(px, py, tdx, tdy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ pointerEvents: 'none' }}
      />
    )
  }
  if (cap === 'dot') {
    return (
      <circle
        cx={px}
        cy={py}
        r={dotR}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        style={{ pointerEvents: 'none' }}
      />
    )
  }
  if (cap === 'bar') {
    return (
      <path
        d={barCapPath(px, py, tdx, tdy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        style={{ pointerEvents: 'none' }}
      />
    )
  }
  if (cap === 'triangle') {
    return (
      <path
        d={triangleCapPath(px, py, tdx, tdy, headSize)}
        fill={color}
        stroke="none"
        style={{ pointerEvents: 'none' }}
      />
    )
  }
  if (cap === 'diamond') {
    return (
      <path
        d={diamondCapPath(px, py, tdx, tdy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        style={{ pointerEvents: 'none' }}
      />
    )
  }
  return null
}

/** The box the sketch filter covers: the ends and middle, grown to an elbow's corners (a route around shapes leaves the ends' box). */
/** The sketch filter's box, only for a sketch arrow (null otherwise). */
function sketchInkBox(sketch, geom, x1, y1, x2, y2) {
  return sketch ? inkBox(geom, x1, y1, x2, y2) : null
}

function inkBox(geom, x1, y1, x2, y2) {
  // Curved routes carry no `mid`: the halfway point stands in.
  const mid = geom.mid ?? { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
  let x = Math.min(x1, x2, mid.x)
  let y = Math.min(y1, y2, mid.y)
  let right = x + Math.abs(x2 - x1) + Math.abs(mid.x - (x1 + x2) / 2) * 2
  let bottom = y + Math.abs(y2 - y1) + Math.abs(mid.y - (y1 + y2) / 2) * 2
  for (const p of (geom.isElbow && geom.points) || []) {
    x = Math.min(x, p.x)
    y = Math.min(y, p.y)
    right = Math.max(right, p.x)
    bottom = Math.max(bottom, p.y)
  }
  return { x, y, w: right - x, h: bottom - y }
}

function ArrowHitPath({ selected, id, pathD, strokeWidth, onBodyStart }) {
  if (selected || !onBodyStart) return null
  return (
    <path
      className="nce-arrow-hit"
      d={pathD}
      fill="none"
      stroke="transparent"
      strokeWidth={strokeWidth}
      style={{ cursor: 'move', pointerEvents: 'stroke' }}
      onPointerDown={(e) => {
        e.stopPropagation()
        onBodyStart(id, e)
      }}
    />
  )
}

function arrowOpacity(shape) {
  const op = shape?.props?.opacity
  return typeof op === 'number' && op < 1 ? Math.max(0, op) : undefined
}

function resolveRouteForShape(shape, resolvedRoute, shapesMap, zoom) {
  return resolvedRoute || resolveArrowRoute(shape, shapesMap, zoom)
}

export const ArrowShape = memo(function ArrowShape({
  shape,
  selected,
  onSelect,
  onBodyStart,
  onBendStart,
  onEndpointStart,
  onLabelEdit,
  shapesMap,
  resolvedRoute,
  hitOnly = false,
  handlesOnly = false,
  zoom = 1,
}) {
  const {
    startX: _startX = 0, startY: _startY = 0, endX: _endX = 100, endY: _endY = 0,
    startBinding: _startBinding = null,
    endBinding: _endBinding   = null,
    color        = '#2A2928',
    strokeWidth  = 4,
    dash         = 'solid',
    arrowheadStart = 'none',
    arrowheadEnd   = 'arrow',
    label = '',
    bend  = 0,
    routing = 'direct',
    elbowAxis: _elbowAxis = 'auto',
    // Styled diagrams set their own caption type; defaults keep the board look.
    labelFontSize = 11,
    labelFontFamily = 'sans',
    labelColor = 'rgba(0,0,0,0.65)',
    labelBackground = 'white',
    sketch = false,
  } = shape.props

  const { startTerm, endTerm, geom } = resolveRouteForShape(shape, resolvedRoute, shapesMap, zoom)
  // An elbow that goes around other shapes may leave from another side: its ends are the route's.
  const { start, end } = routeEnds(geom, startTerm, endTerm)
  const x1 = start.x
  const y1 = start.y
  const x2 = end.x
  const y2 = end.y
  const sketchBox = sketchInkBox(sketch, geom, x1, y1, x2, y2)
  const pathD = geom.d
  const mid = geom.mid
  const isElbow = geom.isElbow
  const _isCurved = geom.isCurved
  const st = geom.st
  const et = geom.et
  // End cap: tangent along approach into the tip. Start cap: opposite departure dir.
  const startCapDir = { dx: -st.dx, dy: -st.dy }
  const endCapDir = et

  const strokeDasharray =
    dash === 'dashed'
      ? '8,6'
      : dash === 'dotted'
        ? `${Math.max(2, strokeWidth * 0.35)},${Math.max(14, strokeWidth * 3.6)}`
        : undefined

  const headSize = Math.max(8, strokeWidth * 4.5) * 1.2
  const dotR = Math.max(6, strokeWidth * 2.15)
  const handleHitR = connectorHandleHitRadius(zoom)
  const handleVisualR = Math.max(6, 8 / Math.max(zoom, 0.35))
  const pickStroke = connectorHandlePickStroke(zoom, strokeWidth)
  // The always-on hit layer sits above every shape, so its band stays close to
  // the ink (about 6 screen px each side). The select tool's page-space test
  // still grabs a line from further off in empty canvas.
  const layerHitStroke = strokeWidth + 12 / Math.max(zoom, 0.2)

  const trimmedPath = isElbow
    ? (geom.fillet
      ? buildTrimmedElbowPathD({
        x1,
        y1,
        x2,
        y2,
        fillet: geom.fillet,
        strokeWidth,
        dotR,
        arrowheadStart,
        arrowheadEnd,
        st,
        et,
      })
      : buildTrimmedPolylinePathD({
        points: geom.points ?? [{ x: x1, y: y1 }, { x: x2, y: y2 }],
        strokeWidth,
        dotR,
        arrowheadStart,
        arrowheadEnd,
        st,
        et,
      }))
    : routing === 'curved'
      ? (geom.hasStartLead || geom.hasEndLead
        ? buildTrimmedCurvedRoutePathD({
          x1,
          y1,
          x2,
          y2,
          startStub: geom.startStub,
          endStub: geom.endStub,
          hasStartLead: geom.hasStartLead,
          hasEndLead: geom.hasEndLead,
          c1x: geom.cpx,
          c1y: geom.cpy,
          c2x: geom.c2x,
          c2y: geom.c2y,
          strokeWidth,
          dotR,
          arrowheadStart,
          arrowheadEnd,
        })
        : buildTrimmedCubicPathD({
          x0: x1,
          y0: y1,
          c1x: geom.cpx,
          c1y: geom.cpy,
          c2x: geom.c2x,
          c2y: geom.c2y,
          x3: x2,
          y3: y2,
          strokeWidth,
          dotR,
          arrowheadStart,
          arrowheadEnd,
        }))
      : buildTrimmedShaftPathD({
        x1,
        y1,
        x2,
        y2,
        cpx: geom.cpx,
        cpy: geom.cpy,
        bend,
        strokeWidth,
        dotR,
        arrowheadStart,
        arrowheadEnd,
        st,
        et,
      })

  const hasLabel = !!label
  const labelCharW = labelFontSize * (labelFontFamily === 'mono' ? 0.62 : 0.58)
  const labelW = label.length * labelCharW + labelFontSize * 1.4
  const labelH = labelFontSize * 1.65
  const sketchId = sketch ? sketchFilterId(shape.id) : null
  const sketchPad = 40

  if (handlesOnly) {
    const showBend = !isElbow && routing === 'direct'
    return (
      <g className="nce-arrow-handles" data-id={shape.id}>
        {/* Block click-through on shaft so the connector stays selected */}
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={pickStroke}
          style={{ pointerEvents: 'stroke', cursor: 'move' }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onBodyStart?.(shape.id, e)
          }}
        />
        <circle
          cx={x1}
          cy={y1}
          r={handleHitR}
          fill="transparent"
          style={{ cursor: 'crosshair', pointerEvents: 'all' }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onEndpointStart?.(shape.id, e, { endpoint: 'start', x1, y1, x2, y2 })
          }}
        />
        <circle
          cx={x1}
          cy={y1}
          r={handleVisualR}
          fill="white"
          stroke="#1971C2"
          strokeWidth={2}
          style={{ pointerEvents: 'none' }}
        />
        <circle
          cx={x2}
          cy={y2}
          r={handleHitR}
          fill="transparent"
          style={{ cursor: 'crosshair', pointerEvents: 'all' }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onEndpointStart?.(shape.id, e, { endpoint: 'end', x1, y1, x2, y2 })
          }}
        />
        <circle
          cx={x2}
          cy={y2}
          r={handleVisualR}
          fill="white"
          stroke="#1971C2"
          strokeWidth={2}
          style={{ pointerEvents: 'none' }}
        />
        {showBend && (
          <>
            <circle
              cx={mid.x}
              cy={mid.y}
              r={handleHitR}
              fill="transparent"
              style={{ cursor: 'ns-resize', pointerEvents: 'all' }}
              onPointerDown={(e) => {
                e.stopPropagation()
                onBendStart?.(shape.id, e, { x1, y1, x2, y2, bend })
              }}
            />
            <circle
              cx={mid.x}
              cy={mid.y}
              r={handleVisualR}
              fill="white"
              stroke="#1971C2"
              strokeWidth={2}
              style={{ pointerEvents: 'none' }}
            />
          </>
        )}
      </g>
    )
  }

  if (hitOnly) {
    return (
      <g className="nce-arrow nce-arrow--hit" data-id={shape.id}>
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={layerHitStroke}
          style={{ cursor: 'move', pointerEvents: 'stroke' }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onBodyStart?.(shape.id, e)
          }}
        />
      </g>
    )
  }

  return (
    <g
      className={`nce-arrow${selected ? ' nce-arrow--selected' : ''}`}
      data-id={shape.id}
      opacity={arrowOpacity(shape)}
    >
      {selected && (
        <path
          d={trimmedPath}
          fill="none"
          stroke="rgba(25, 113, 194, 0.45)"
          strokeWidth={Math.max(strokeWidth + 3, 4)}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="4 3"
          style={{ pointerEvents: 'none' }}
        />
      )}

      {sketchId && (
        <SketchFilter
          id={sketchId}
          seed={shape.id}
          x={sketchBox.x - sketchPad * 2}
          y={sketchBox.y - sketchPad * 2}
          width={sketchBox.w + sketchPad * 4}
          height={sketchBox.h + sketchPad * 4}
          scale={2}
        />
      )}
      <g filter={sketchId ? `url(#${sketchId})` : undefined}>
        <path
          d={trimmedPath}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={strokeDasharray}
          style={{ pointerEvents: 'none' }}
          onDoubleClick={(e) => { e.stopPropagation(); onLabelEdit?.(shape.id, mid) }}
        />

        <CapGlyph cap={arrowheadEnd} px={x2} py={y2} tdx={endCapDir.dx} tdy={endCapDir.dy} color={color} strokeWidth={strokeWidth} headSize={headSize} dotR={dotR} />
        <CapGlyph cap={arrowheadStart} px={x1} py={y1} tdx={startCapDir.dx} tdy={startCapDir.dy} color={color} strokeWidth={strokeWidth} headSize={headSize} dotR={dotR} />
      </g>

      <ArrowHitPath
        selected={selected}
        id={shape.id}
        pathD={pathD}
        strokeWidth={layerHitStroke}
        onBodyStart={onBodyStart}
      />

      {hasLabel && (
        <g
          style={{ cursor: 'pointer' }}
          onDoubleClick={(e) => { e.stopPropagation(); onLabelEdit?.(shape.id, mid) }}
        >
          <rect
            x={mid.x - labelW / 2}
            y={mid.y - labelH / 2}
            width={labelW}
            height={labelH}
            rx={labelH / 2}
            fill={labelBackground}
            stroke={labelBackground === 'white' ? 'rgba(0,0,0,0.12)' : 'none'}
            strokeWidth={1}
            style={{ pointerEvents: 'none' }}
          />
          <text
            x={mid.x} y={mid.y + labelFontSize * 0.41}
            textAnchor="middle"
            fontSize={labelFontSize}
            fontFamily={LABEL_FAMILIES[labelFontFamily] ?? labelFontFamily}
            fontWeight="500"
            letterSpacing="0.01em"
            fill={labelColor}
            style={{ userSelect: 'none', pointerEvents: 'none' }}
          >
            {label}
          </text>
        </g>
      )}
    </g>
  )
})
