/**
 * Live connector preview + snap chrome — rendered above shapes during arrow draw.
 */
import { memo } from 'react'
import { useCanvasStore } from '../core/store'
import {
  barCapPath,
  diamondCapPath,
  norm,
  openArrowheadPath,
  triangleCapPath,
} from '../utils/arrowCaps'
import { ConnectorSnapChrome } from '../shapes/ConnectorSnapChrome'

function buildSnapEntries(connectorSnap, shapesMap) {
  const snapEntries = []
  if (connectorSnap?.start?.shapeId) {
    snapEntries.push({
      key: `start-${connectorSnap.start.shapeId}`,
      shape: shapesMap?.[connectorSnap.start.shapeId],
      anchor: connectorSnap.start.anchor,
      whole: !!connectorSnap.start.whole,
    })
  }
  if (connectorSnap?.end?.shapeId && connectorSnap.end.shapeId !== connectorSnap?.start?.shapeId) {
    snapEntries.push({
      key: `end-${connectorSnap.end.shapeId}`,
      shape: shapesMap?.[connectorSnap.end.shapeId],
      anchor: connectorSnap.end.anchor,
      whole: !!connectorSnap.end.whole,
    })
  }
  return snapEntries
}

function PreviewLineSegment({ linePreview, previewWidth, previewStroke }) {
  return (
    <>
      <line
        x1={linePreview.x1}
        y1={linePreview.y1}
        x2={linePreview.x2}
        y2={linePreview.y2}
        stroke="#ffffff"
        strokeWidth={previewWidth + 5}
        strokeLinecap="round"
        opacity={0.9}
      />
      <line
        x1={linePreview.x1}
        y1={linePreview.y1}
        x2={linePreview.x2}
        y2={linePreview.y2}
        stroke={previewStroke}
        strokeWidth={previewWidth}
        strokeLinecap="round"
        opacity={1}
      />
    </>
  )
}

function startDirFromPathD(pathD) {
  const match = String(pathD || '').match(
    /^\s*M\s*([-\d.eE+]+)[\s,]+([-\d.eE+]+)\s*[LQC]\s*([-\d.eE+]+)[\s,]+([-\d.eE+]+)/,
  )
  if (!match) return null
  const dx = Number(match[3]) - Number(match[1])
  const dy = Number(match[4]) - Number(match[2])
  if (Math.hypot(dx, dy) <= 1e-6) return null
  const dir = norm(dx, dy)
  return { dx: -dir.dx, dy: -dir.dy }
}

function startDirFromChord(preview) {
  const dx = (preview.x2 ?? 0) - (preview.x1 ?? 0)
  const dy = (preview.y2 ?? 0) - (preview.y1 ?? 0)
  if (Math.hypot(dx, dy) <= 1e-6) return null
  const dir = norm(dx, dy)
  return { dx: -dir.dx, dy: -dir.dy }
}

function resolvePreviewStartDir(arrowPreview) {
  if (!arrowPreview) return null
  const { st, pathD } = arrowPreview
  if (st && Number.isFinite(st.dx) && Number.isFinite(st.dy) && Math.hypot(st.dx, st.dy) > 1e-6) {
    return { dx: -st.dx, dy: -st.dy }
  }
  return startDirFromPathD(pathD) ?? startDirFromChord(arrowPreview)
}

function PreviewCapGlyph({ cap, px, py, dir, color, strokeWidth, headSize, dotR }) {
  if (!cap || cap === 'none' || !dir || px == null || py == null) return null
  if (cap === 'arrow') {
    return (
      <path
        d={openArrowheadPath(px, py, dir.dx, dir.dy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={1}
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
        opacity={1}
      />
    )
  }
  if (cap === 'bar') {
    return (
      <path
        d={barCapPath(px, py, dir.dx, dir.dy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        opacity={1}
      />
    )
  }
  if (cap === 'triangle') {
    return (
      <path
        d={triangleCapPath(px, py, dir.dx, dir.dy, headSize)}
        fill={color}
        stroke="none"
        opacity={1}
      />
    )
  }
  if (cap === 'diamond') {
    return (
      <path
        d={diamondCapPath(px, py, dir.dx, dir.dy, headSize)}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        opacity={1}
      />
    )
  }
  return null
}

function PreviewArrowPath({ arrowPreview, pathD, previewWidth, previewStroke, headSize }) {
  const dotR = Math.max(6, previewWidth * 2.15)
  const startDir = resolvePreviewStartDir(arrowPreview)
  return (
    <>
      {/* Contrast halo so thin preview reads on any background */}
      <path
        d={pathD}
        fill="none"
        stroke="#ffffff"
        strokeWidth={previewWidth + 5}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={0.9}
      />
      <path
        d={pathD}
        fill="none"
        stroke={previewStroke}
        strokeWidth={previewWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={1}
      />
      <PreviewCapGlyph
        cap={arrowPreview?.arrowheadStart}
        px={arrowPreview?.x1}
        py={arrowPreview?.y1}
        dir={startDir}
        color={previewStroke}
        strokeWidth={previewWidth}
        headSize={headSize}
        dotR={dotR}
      />
      <PreviewCapGlyph
        cap={arrowPreview?.arrowheadEnd}
        px={arrowPreview?.x2}
        py={arrowPreview?.y2}
        dir={arrowPreview?.et}
        color={previewStroke}
        strokeWidth={previewWidth}
        headSize={headSize}
        dotR={dotR}
      />
    </>
  )
}

const ConnectorPreviewActive = memo(function ConnectorPreviewActive({
  camera: cameraProp,
  arrowPreview,
  linePreview,
  snapEntries,
}) {
  const storeCamera = useCanvasStore(s => (cameraProp ? null : s.camera))
  const { x: cx, y: cy, z: zoom } = cameraProp ?? storeCamera
  const groupTransform = `scale(${zoom}) translate(${cx}px, ${cy}px)`

  const pathD = arrowPreview?.pathD
  const previewStroke = arrowPreview?.color ?? linePreview?.color ?? '#2A2928'
  // Solid while dragging — 2px dotted is nearly invisible on short segments.
  const previewWidth = linePreview
    ? Math.max(linePreview.strokeWidth ?? 1, 1)
    : Math.max(arrowPreview?.strokeWidth ?? 2, 2.5)
  const headSize = Math.max(8, previewWidth * 4.5) * 1.2

  return (
    <svg
      className="nce-connector-preview-layer"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        overflow: 'visible',
        pointerEvents: 'none',
        zIndex: 115,
      }}
    >
      <g style={{ transform: groupTransform, transformOrigin: '0 0' }}>
        {snapEntries.map(({ key, shape, anchor, whole }) => (
          shape ? (
            <ConnectorSnapChrome
              key={key}
              shape={shape}
              anchor={anchor}
              whole={whole}
              zoom={zoom}
            />
          ) : null
        ))}

        {linePreview && (
          <PreviewLineSegment
            linePreview={linePreview}
            previewWidth={previewWidth}
            previewStroke={previewStroke}
          />
        )}

        {pathD && (
          <PreviewArrowPath
            arrowPreview={arrowPreview}
            pathD={pathD}
            previewWidth={previewWidth}
            previewStroke={previewStroke}
            headSize={headSize}
          />
        )}
      </g>
    </svg>
  )
})

export const ConnectorPreviewLayer = memo(function ConnectorPreviewLayer({
  camera,
  arrowPreview,
  linePreview,
  connectorSnap,
  shapesMap,
}) {
  if (!arrowPreview && !linePreview && !connectorSnap) return null
  const snapEntries = buildSnapEntries(connectorSnap, shapesMap)
  if (!arrowPreview?.pathD && !linePreview && !snapEntries.length) return null

  return (
    <ConnectorPreviewActive
      camera={camera}
      arrowPreview={arrowPreview}
      linePreview={linePreview}
      snapEntries={snapEntries}
    />
  )
})
