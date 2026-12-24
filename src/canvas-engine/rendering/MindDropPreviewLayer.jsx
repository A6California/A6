/**
 * A6 Canvas Engine — Mind-Map Drop Preview
 *
 * Live chrome for drag-to-reparent: while a mind-node (or a promotable note/
 * text shape) hovers over a valid adopting parent, draws a dashed would-be
 * edge from the parent to the dragged shape plus a highlight ring around the
 * parent. Pure preview — the actual structure write happens on drop, through
 * graph.js. Subscribes to the shape map so the edge tracks the drag live.
 */
import { memo } from 'react'
import { useCanvasStore } from '../core/store'
import { getDirection, mm } from '../mindmap/graph'
import { edgePath } from './mindEdgeGeometry'

export const MindDropPreviewLayer = memo(function MindDropPreviewLayer({ preview }) {
  const shapes = useCanvasStore(s => s.shapes)
  const camera = useCanvasStore(s => s.camera)
  if (!preview) return null

  const parent = shapes[preview.parentId]
  const child = shapes[preview.childId]
  if (!parent || !child) return null

  const groupTransform = `scale(${camera.z}) translate(${camera.x}px, ${camera.y}px)`
  const R = 4

  return (
    <svg
      className="nce-minddrop-layer"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
    >
      <g style={{ transform: groupTransform, transformOrigin: '0 0' }}>
        <path className="nce-minddrop-edge" d={edgePath(parent, child, getDirection(shapes, mm(child)?.mapId || mm(parent)?.mapId))} fill="none" />
        <rect
          className="nce-minddrop-target"
          x={parent.x - R}
          y={parent.y - R}
          width={parent.w + R * 2}
          height={parent.h + R * 2}
          rx={10}
          fill="none"
        />
      </g>
    </svg>
  )
})
