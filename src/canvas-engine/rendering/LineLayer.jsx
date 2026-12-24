/**
 * A6 Canvas Engine — Line Layer (style toolbar for a lone selected line)
 *
 * Line ink paints inside ShapeLayer at each line's zIndex; this layer only
 * floats the line's style toolbar above the canvas.
 */
import { memo, useEffect, useMemo, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { NativeRichTextToolbar } from '../shapes/NativeRichTextToolbar'
import { WritingToolbarPortal } from '../shapes/WritingToolbarPortal'

const LineToolbarActive = memo(function LineToolbarActive({
  shape,
  toolbarRoot,
  camera: cameraProp,
}) {
  const storeCamera = useCanvasStore(s => (cameraProp ? null : s.camera))
  const { x: cx, y: cy, z: zoom } = cameraProp ?? storeCamera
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
      <NativeRichTextToolbar variant="line" shapeId={shape.id} />
    </WritingToolbarPortal>
  )
})

export const LineLayer = memo(function LineLayer({
  lines,
  selectedIds,
  camera,
}) {
  const [toolbarRoot, setToolbarRoot] = useState(null)
  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])

  const loneSelectedLine = useMemo(() => {
    const ids = [...selectedIds]
    if (ids.length !== 1) return null
    return lines.find(l => l.id === ids[0] && !l.locked) ?? null
  }, [lines, selectedIds])

  const isDragging = useCanvasStore(s => s.isDragging)

  if (!loneSelectedLine || isDragging || !toolbarRoot) return null

  return (
    <LineToolbarActive
      shape={loneSelectedLine}
      toolbarRoot={toolbarRoot}
      camera={camera}
    />
  )
})
