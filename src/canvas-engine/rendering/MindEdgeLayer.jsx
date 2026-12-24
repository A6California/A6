/**
 * A6 Canvas Engine — Mind-Map Edge Layer
 *
 * Edges are a *projection* of the graph, never first-class shapes (PLAN.md §6):
 * they are derived purely from `meta.mindmap.parentId` and cannot drift from the
 * structure. Drawn as smooth curves along the map's grow direction. Edges into a
 * collapsed subtree are hidden (the parent hides its children).
 */
import { memo, useEffect, useRef } from 'react'
import { useCanvasStore } from '../core/store'
import { collectMindEdges } from './mindEdgeGeometry'

export const EMPTY_EDGES = Object.freeze([])

let cachedShapes = null
let cachedPageId = null
let cachedRelevant = new Map()
let cachedEdges = EMPTY_EDGES

function isMindEdgeRelevant(shape) {
  return shape?.type === 'mindnode' || (shape?.type === 'arrow' && Boolean(shape.meta?.mindEdge || shape.meta?.mindmap))
}

function hasRelevantShapeChange(prevShapes, nextShapes, prevRelevant) {
  for (const [id, prevShape] of prevRelevant) {
    if (nextShapes[id] !== prevShape) return true
  }
  for (const id in nextShapes) {
    if (!Object.hasOwn(nextShapes, id)) continue
    const next = nextShapes[id]
    if (next === prevShapes[id]) continue
    if (isMindEdgeRelevant(next)) return true
  }
  return false
}

function rebuildMindEdges(shapes, currentPageId) {
  const relevant = new Map()
  const pageMindNodes = []
  for (const id in shapes) {
    if (!Object.hasOwn(shapes, id)) continue
    const s = shapes[id]
    if (!s) continue
    if (isMindEdgeRelevant(s)) relevant.set(id, s)
    if (s.type === 'mindnode' && s.pageId === currentPageId) pageMindNodes.push(s)
  }
  if (!pageMindNodes.length) return { relevant, edges: EMPTY_EDGES }
  const edges = collectMindEdges(shapes, pageMindNodes)
  return { relevant, edges: edges.length ? edges : EMPTY_EDGES }
}

/**
 * Derive mind-map edges across frames, returning `EMPTY_EDGES` when no mind
 * nodes live on the current page and preserving the exact array reference
 * whenever only non-mindmap shapes move or change.
 */
export function selectMindEdges(state) {
  const { shapes, currentPageId } = state
  if (shapes === cachedShapes && currentPageId === cachedPageId) return cachedEdges
  if (cachedShapes && currentPageId === cachedPageId && !hasRelevantShapeChange(cachedShapes, shapes, cachedRelevant)) {
    cachedShapes = shapes
    return cachedEdges
  }
  const built = rebuildMindEdges(shapes, currentPageId)
  cachedShapes = shapes
  cachedPageId = currentPageId
  cachedRelevant = built.relevant
  cachedEdges = built.edges
  return cachedEdges
}

function cameraTransform(cam) {
  return `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)`
}

const MindEdgeSvg = memo(function MindEdgeSvg({ edges }) {
  const groupRef = useRef(null)

  useEffect(() => {
    const sync = (cam) => {
      if (groupRef.current) groupRef.current.style.transform = cameraTransform(cam)
    }
    sync(useCanvasStore.getState().camera)
    return useCanvasStore.subscribe((s) => s.camera, sync)
  }, [])

  const initialTransform = cameraTransform(useCanvasStore.getState().camera)

  return (
    <svg
      className="nce-mindedge-layer"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
    >
      <g ref={groupRef} style={{ transform: initialTransform, transformOrigin: '0 0' }}>
        {edges.map(e => (
          <path
            key={e.id}
            d={e.d}
            className={[
              'nce-mindedge',
              e.ghost ? 'nce-mindedge--ghost' : '',
            ].filter(Boolean).join(' ')}
            fill="none"
          />
        ))}
      </g>
    </svg>
  )
})

export const MindEdgeLayer = memo(function MindEdgeLayer() {
  const edges = useCanvasStore(selectMindEdges)

  if (!edges.length) return null

  return <MindEdgeSvg edges={edges} />
})
