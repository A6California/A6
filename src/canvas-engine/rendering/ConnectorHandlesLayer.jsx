/**
 * Interactive endpoint handles for selected connectors — above ConnectorHitLayer.
 * A selected line's body is grabbed in ShapeLayer (at its zIndex), so only its
 * endpoint handles sit up here; a shape stacked over the line keeps its clicks.
 */
import { memo } from 'react'
import { useCanvasStore } from '../core/store'
import { ArrowShape } from '../shapes/ArrowShape'
import { LineShape } from '../shapes/LineShape'

const ConnectorHandlesActive = memo(function ConnectorHandlesActive({
  selectedArrows,
  selectedLines,
  camera: cameraProp,
  shapesMap,
  onEndpointStart,
  onBendStart,
  onArrowBodyStart,
  onLineEndpointStart,
}) {
  const storeCamera = useCanvasStore(s => (cameraProp ? null : s.camera))
  const { x: cx, y: cy, z: zoom } = cameraProp ?? storeCamera
  const groupTransform = `scale(${zoom}) translate(${cx}px, ${cy}px)`

  return (
    <svg
      className="nce-connector-handles-layer"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        overflow: 'visible',
        pointerEvents: 'none',
        zIndex: 110,
      }}
    >
      <g style={{ transform: groupTransform, transformOrigin: '0 0', pointerEvents: 'auto' }}>
        {selectedArrows.map(arrow => (
          <ArrowShape
            key={`handles-${arrow.id}`}
            shape={arrow}
            selected
            shapesMap={shapesMap}
            onEndpointStart={onEndpointStart}
            onBendStart={onBendStart}
            onBodyStart={onArrowBodyStart}
            handlesOnly
            zoom={zoom}
          />
        ))}
        {selectedLines.map(line => (
          <LineShape
            key={`handles-${line.id}`}
            shape={line}
            selected
            onEndpointStart={onLineEndpointStart}
            handlesOnly
            zoom={zoom}
          />
        ))}
      </g>
    </svg>
  )
})

export const ConnectorHandlesLayer = memo(function ConnectorHandlesLayer({
  arrows,
  lines,
  selectedIds,
  camera,
  shapesMap,
  onEndpointStart,
  onBendStart,
  onArrowBodyStart,
  onLineEndpointStart,
}) {
  const selectedArrows = arrows.filter(a => selectedIds.has(a.id) && !a.locked)
  const selectedLines = lines.filter(l => selectedIds.has(l.id) && !l.locked)

  if (!selectedArrows.length && !selectedLines.length) return null

  return (
    <ConnectorHandlesActive
      selectedArrows={selectedArrows}
      selectedLines={selectedLines}
      camera={camera}
      shapesMap={shapesMap}
      onEndpointStart={onEndpointStart}
      onBendStart={onBendStart}
      onArrowBodyStart={onArrowBodyStart}
      onLineEndpointStart={onLineEndpointStart}
    />
  )
})
