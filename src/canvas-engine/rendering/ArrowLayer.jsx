/**
 * A6 Canvas Engine — Arrow Layer
 *
 * Renders committed arrow shapes (preview lives in ConnectorPreviewLayer).
 * Painted after ShapeLayer so frame fills cannot hide connectors. Arrows
 * whose both ends belong to a frame are clip-pathed to that frame.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { ArrowShape } from '../shapes/ArrowShape'
import { NativeRichTextToolbar } from '../shapes/NativeRichTextToolbar'
import { WritingToolbarPortal } from '../shapes/WritingToolbarPortal'
import { inferArrowClipFrameId } from '../utils/arrowFrameParent'
import { arrowPageBounds, resolveArrowRoute } from '../utils/connectorGeometry'
import { shapeIntersectsViewport } from '../utils/viewportCull'

function arrowGroupTransform(cam) {
  return `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)`
}

function arrowViewportFor(cam) {
  const vw = typeof window === 'undefined' ? 800 : window.innerWidth
  const vh = typeof window === 'undefined' ? 600 : window.innerHeight
  return { x: -cam.x, y: -cam.y, w: vw / cam.z, h: vh / cam.z }
}

function filterVisibleArrows(arrows, selectedIds, cam, shapesMap, resolvedRoutes = null) {
  const viewport = arrowViewportFor(cam)
  return arrows.filter((arrow) => (
    selectedIds.has(arrow.id)
    || shapeIntersectsViewport(resolvedRoutes?.get(arrow.id)?.bounds ?? arrowPageBounds(arrow, shapesMap), viewport)
  ))
}

function sameIds(prevIds, nextList) {
  if (!prevIds || prevIds.length !== nextList.length) return false
  for (let i = 0; i < prevIds.length; i += 1) {
    if (prevIds[i] !== nextList[i].id) return false
  }
  return true
}

function shouldRerenderArrowLayer(st, cam) {
  if (!st || !st.arrows.length) return false
  if (st.needsToolbarPan) return true
  if (st.visibleIds.length > 0 && cam.z !== st.zoom) return true
  const nextVisible = filterVisibleArrows(st.arrows, st.selectedIds, cam, st.shapesMap, st.resolvedRoutes)
  return !sameIds(st.visibleIds, nextVisible)
}

export function groupArrowsByFrame(visibleArrows, shapesMap) {
  const page = []
  const frames = new Map()
  for (const arrow of visibleArrows) {
    const frameId = inferArrowClipFrameId(arrow, shapesMap)
    const frame = frameId ? shapesMap?.[frameId] : null
    if (frame?.type === 'frame' && frame.w > 0 && frame.h > 0) {
      if (!frames.has(frameId)) frames.set(frameId, { frame, arrows: [] })
      frames.get(frameId).arrows.push(arrow)
    } else {
      page.push(arrow)
    }
  }
  return { pageArrows: page, frameGroups: [...frames.entries()] }
}

function ArrowToolbarPortal({ shape, toolbarRoot, camera }) {
  const { x: cx, y: cy, z: zoom } = camera
  const TOOLBAR_H = 44
  const shapeScreenTop = (shape.y + cy) * zoom
  const shapeScreenBottom = (shape.y + shape.h + cy) * zoom
  const idealLeft = (shape.x + shape.w / 2 + cx) * zoom
  const idealTop = shapeScreenTop - 8 * zoom - TOOLBAR_H
  return (
    <WritingToolbarPortal
      toolbarRoot={toolbarRoot}
      idealLeft={idealLeft}
      idealTop={idealTop}
      shapeScreenTop={shapeScreenTop}
      shapeScreenBottom={shapeScreenBottom}
    >
      <NativeRichTextToolbar variant="arrow" shapeId={shape.id} />
    </WritingToolbarPortal>
  )
}

export const ArrowLayer = memo(function ArrowLayer({
  arrows,
  selectedIds,
  camera: cameraProp,
  onArrowSelect,
  onBodyStart,
  onBendStart,
  onEndpointStart,
  onLabelEdit,
  shapesMap,
}) {
  const [, setRenderKey] = useState(0)
  const groupRef = useRef(null)
  const cameraSyncRef = useRef(null)
  const camera = cameraProp ?? useCanvasStore.getState().camera
  const { x: cx, y: cy, z: zoom } = camera
  const groupTransform = arrowGroupTransform(camera)

  const [toolbarRoot, setToolbarRoot] = useState(null)
  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  useEffect(() => {
    if (cameraProp) return undefined
    const onCamera = (cam) => {
      if (groupRef.current) groupRef.current.style.transform = arrowGroupTransform(cam)
      if (shouldRerenderArrowLayer(cameraSyncRef.current, cam)) {
        setRenderKey((k) => k + 1)
      }
    }
    onCamera(useCanvasStore.getState().camera)
    return useCanvasStore.subscribe((s) => s.camera, onCamera)
  }, [cameraProp])

  const loneSelectedArrow = useMemo(() => {
    const ids = [...selectedIds]
    if (ids.length !== 1) return null
    return arrows.find(a => a.id === ids[0] && !a.locked) ?? null
  }, [arrows, selectedIds])

  const visibleArrows = useMemo(
    () => filterVisibleArrows(arrows, selectedIds, { x: cx, y: cy, z: zoom }, shapesMap),
    [arrows, selectedIds, cx, cy, zoom, shapesMap],
  )

  const resolvedRoutes = useMemo(() => {
    const routes = new Map()
    for (const arrow of visibleArrows) {
      routes.set(arrow.id, resolveArrowRoute(arrow, shapesMap, zoom))
    }
    return routes
  }, [visibleArrows, shapesMap, zoom])

  const { pageArrows, frameGroups } = useMemo(
    () => groupArrowsByFrame(visibleArrows, shapesMap),
    [visibleArrows, shapesMap],
  )

  const isDragging = useCanvasStore(s => s.isDragging)

  cameraSyncRef.current = {
    arrows,
    selectedIds,
    shapesMap,
    resolvedRoutes,
    visibleIds: visibleArrows.map(a => a.id),
    zoom,
    needsToolbarPan: Boolean(loneSelectedArrow && !isDragging),
  }

  if (!visibleArrows.length) return null

  const showToolbar = Boolean(loneSelectedArrow && !isDragging && toolbarRoot)

  return (
    <>
      <svg
        className="nce-arrow-layer"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          overflow: 'visible',
          pointerEvents: 'none',
        }}
      >
        <g ref={groupRef} style={{ transform: groupTransform, transformOrigin: '0 0' }}>
          <defs>
            {frameGroups.map(([frameId, { frame }]) => (
              <clipPath key={frameId} id={`nce-arrow-clip-${frameId}`}>
                <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} rx="3" />
              </clipPath>
            ))}
          </defs>
          {frameGroups.map(([frameId, group]) => (
            <g key={frameId} clipPath={`url(#nce-arrow-clip-${frameId})`}>
              {group.arrows.map(arrow => (
                <ArrowShape
                  key={arrow.id}
                  shape={arrow}
                  selected={selectedIds.has(arrow.id)}
                  onSelect={onArrowSelect}
                  onBodyStart={onBodyStart}
                  onBendStart={onBendStart}
                  onEndpointStart={onEndpointStart}
                  onLabelEdit={onLabelEdit}
                  resolvedRoute={resolvedRoutes.get(arrow.id)}
                  zoom={zoom}
                />
              ))}
            </g>
          ))}
          {pageArrows.map(arrow => (
            <ArrowShape
              key={arrow.id}
              shape={arrow}
              selected={selectedIds.has(arrow.id)}
              onSelect={onArrowSelect}
              onBodyStart={onBodyStart}
              onBendStart={onBendStart}
              onEndpointStart={onEndpointStart}
              onLabelEdit={onLabelEdit}
              resolvedRoute={resolvedRoutes.get(arrow.id)}
              zoom={zoom}
            />
          ))}
        </g>
      </svg>
      {showToolbar && (
        <ArrowToolbarPortal
          shape={loneSelectedArrow}
          toolbarRoot={toolbarRoot}
          camera={camera}
        />
      )}
    </>
  )
})
