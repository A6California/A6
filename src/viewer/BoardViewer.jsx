/**
 * A6 board viewer: the read-only canvas.
 *
 * Draws a board with the canvas engine's own layers (dot grid, mind-map edges,
 * cards, arrows) and nothing else of the engine: no CanvasRoot, so no gestures,
 * keys, clipboard, menus, toolbars, selection, comments, saving or loading.
 * Pan, zoom and the guard against edits live in readOnlyGuard.js.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { useCanvasStore } from '../canvas-engine/core/store'
import { DotGridLayer } from '../canvas-engine/rendering/DotGridLayer'
import { MindEdgeLayer } from '../canvas-engine/rendering/MindEdgeLayer'
import { ShapeLayer } from '../canvas-engine/rendering/ShapeLayer'
import { ArrowLayer } from '../canvas-engine/rendering/ArrowLayer'
import { derivePageShapes } from '../canvas-engine/utils/pageShapesIndex'
import { installReadOnlyGuard } from './readOnlyGuard'
import { cameraToFit, orderedPages } from './viewerDocument'

const NO_SELECTION = new Set()
const ZOOM_STEP = 1.25
const FALLBACK_SIZE = { w: 800, h: 600 }

const store = () => useCanvasStore.getState()

/** The guard's handle on the camera: the store's own pan and zoom, nothing that touches a card. */
const CAMERA = {
  getCamera: () => store().camera,
  setCamera: (camera) => store().setCamera(camera),
  panCamera: (dx, dy) => store().panCamera(dx, dy),
  zoomCamera: (...args) => store().zoomCamera(...args),
}

function sizeOf(el) {
  const w = el?.clientWidth || 0
  const h = el?.clientHeight || 0
  return w > 0 && h > 0 ? { w, h } : FALLBACK_SIZE
}

function useElementSize(ref) {
  const [size, setSize] = useState(FALLBACK_SIZE)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const measure = () => setSize(sizeOf(el))
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return size
}

function fitCurrentPage(el) {
  const { w, h } = sizeOf(el)
  store().setCamera(cameraToFit(store().getAllShapeBounds(), w, h))
}

/** Zoom by `factor`, keeping the middle of the window still. */
function zoomAboutCentre(el, factor) {
  const { w, h } = sizeOf(el)
  const cam = store().camera
  const z = cam.z * factor
  const pageX = w / 2 / cam.z - cam.x
  const pageY = h / 2 / cam.z - cam.y
  store().setCamera({ x: w / 2 / z - pageX, y: h / 2 / z - pageY, z })
}

function PageTabs({ pages, currentPageId, onPick }) {
  if (pages.length < 2) return null
  return (
    <nav className="a6-viewer__pages" aria-label="Pages">
      {pages.map((page) => (
        <button
          key={page.id}
          type="button"
          className={`nce-page-tab${page.id === currentPageId ? ' nce-page-tab--active' : ''}`}
          aria-current={page.id === currentPageId ? 'page' : undefined}
          data-page-id={page.id}
          onClick={() => onPick(page.id)}
        >
          {page.name || 'Page'}
        </button>
      ))}
    </nav>
  )
}

function ZoomControls({ zoom, onZoom, onFit }) {
  return (
    <div className="a6-viewer__zoom" role="group" aria-label="Zoom">
      <button type="button" className="a6-viewer__button" aria-label="Zoom out" onClick={() => onZoom(1 / ZOOM_STEP)}>−</button>
      <button type="button" className="a6-viewer__button a6-viewer__button--wide" aria-label="Fit board" onClick={onFit}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="a6-viewer__button" aria-label="Zoom in" onClick={() => onZoom(ZOOM_STEP)}>+</button>
    </div>
  )
}

export function BoardViewer() {
  const canvasRef = useRef(null)
  const pageShapesRef = useRef(null)
  const shapesMap = useCanvasStore((s) => s.shapes)
  const pagesMap = useCanvasStore((s) => s.pages)
  const currentPageId = useCanvasStore((s) => s.currentPageId)
  const camera = useCanvasStore((s) => s.camera)
  const size = useElementSize(canvasRef)

  const pageShapes = useMemo(() => {
    const next = derivePageShapes(pageShapesRef.current, shapesMap, currentPageId)
    pageShapesRef.current = next
    return next
  }, [shapesMap, currentPageId])
  const pages = useMemo(() => orderedPages(pagesMap), [pagesMap])

  useEffect(() => installReadOnlyGuard(canvasRef.current, CAMERA), [])

  // Each page opens fitted to the window.
  useLayoutEffect(() => {
    fitCurrentPage(canvasRef.current)
  }, [currentPageId])

  const pickPage = useCallback((pageId) => store().setCurrentPage(pageId), [])
  const zoomBy = useCallback((factor) => zoomAboutCentre(canvasRef.current, factor), [])
  const fit = useCallback(() => fitCurrentPage(canvasRef.current), [])

  return (
    <MemoryRouter>
      <div className="a6-viewer" data-a6-viewer="ready" data-page-id={currentPageId}>
        <div ref={canvasRef} className="nce-root nce-root--hand-tool a6-viewer__canvas" data-canvas-ready="true">
          <DotGridLayer camera={camera} viewportW={size.w} viewportH={size.h} />
          <MindEdgeLayer />
          <ShapeLayer shapes={pageShapes.shapes} shapesMap={shapesMap} selectedIds={NO_SELECTION} />
          <ArrowLayer arrows={pageShapes.arrows} selectedIds={NO_SELECTION} shapesMap={shapesMap} />
        </div>
        <PageTabs pages={pages} currentPageId={currentPageId} onPick={pickPage} />
        <ZoomControls zoom={camera.z} onZoom={zoomBy} onFit={fit} />
      </div>
    </MemoryRouter>
  )
}
