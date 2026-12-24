/**
 * Connector snap chrome — four side segments + active port dot.
 * `whole`: the end is bound to the whole shape (side follows the other end),
 * so every side lights up evenly instead of one.
 */
import { memo } from 'react'
import { isInteriorAnchor, pointFromAnchor, rotatePointForShape } from '../utils/connectorPorts'

const CHROME_COLOR = 'rgba(25, 113, 194, 0.9)'
const PORT_COLOR = '#1971C2'

function sideSegments(shape, activeSide, whole) {
  const { x, y, w, h } = shape
  const inset = Math.min(8, w * 0.12, h * 0.12)
  const sides = {
    n: { x1: x + inset, y1: y, x2: x + w - inset, y2: y },
    s: { x1: x + inset, y1: y + h, x2: x + w - inset, y2: y + h },
    w: { x1: x, y1: y + inset, x2: x, y2: y + h - inset },
    e: { x1: x + w, y1: y + inset, x2: x + w, y2: y + h - inset },
  }
  return Object.entries(sides).map(([side, seg]) => {
    const p1 = rotatePointForShape(shape, { x: seg.x1, y: seg.y1 })
    const p2 = rotatePointForShape(shape, { x: seg.x2, y: seg.y2 })
    return {
      side,
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      active: whole || side === activeSide,
    }
  })
}

export const ConnectorSnapChrome = memo(function ConnectorSnapChrome({
  shape,
  anchor,
  whole = false,
  zoom = 1,
}) {
  if (!shape || (!anchor?.side && !isInteriorAnchor(anchor))) return null

  const strokeW = Math.max(2, 2.5 / Math.max(zoom, 0.35))
  const portR = Math.max(4, 5 / Math.max(zoom, 0.35))
  const port = pointFromAnchor(shape, anchor)
  const segments = anchor?.side ? sideSegments(shape, anchor.side, whole) : []

  return (
    <g className="nce-connector-snap-chrome" pointerEvents="none">
      {segments.map(({ side, x1, y1, x2, y2, active }) => (
        <line
          key={side}
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={CHROME_COLOR}
          strokeWidth={active ? (whole ? strokeW : strokeW + 1) : strokeW * 0.55}
          strokeLinecap="round"
          opacity={active ? 1 : 0.45}
        />
      ))}
      <circle
        cx={port.x}
        cy={port.y}
        r={portR}
        fill={PORT_COLOR}
        stroke="#fff"
        strokeWidth={Math.max(1, 1.5 / Math.max(zoom, 0.35))}
      />
    </g>
  )
})
