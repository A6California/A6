/**
 * ClusterHullLayer — renders faint hulls around shape groups that Em references.
 *
 * This is how the spatial *understanding* becomes visible: when Em talks about
 * "the cluster on the left" it calls navigate_canvas(highlight_group, …), which
 * dispatches `a6:highlight-regions`. We draw a soft rounded hull around the union
 * bounds of the referenced shapes so the human can confirm "yes, that group" — or
 * see that Em grouped it differently than they intended.
 *
 * Ephemeral + non-destructive: highlights never mutate the canvas and auto-expire.
 *
 * Canvas-space layer (mirrors the placement-preview transform): the wrapper applies
 * the camera transform and children are positioned in page coordinates.
 */
import { useEffect, useState, useRef, useMemo } from 'react'
import { useCanvasStore } from '../core/store'
import { HIDDEN_PAGE_ID } from '../utils/writtenShapes.js'

export const HIGHLIGHT_REGIONS_EVENT = 'a6:highlight-regions'
const DEFAULT_TTL_MS = 6000
const HULL_PADDING = 16 // page-space padding around the group's union bounds

function isShapeOnPage(shape, currentPageId) {
  if (!shape || shape.pageId === HIDDEN_PAGE_ID) return false
  return currentPageId == null || shape.pageId === currentPageId
}

function unionBounds(memberIds, shapesMap, currentPageId) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  let found = 0
  for (const id of memberIds || []) {
    const s = shapesMap[id]
    if (!isShapeOnPage(s, currentPageId)) continue
    found++
    x0 = Math.min(x0, s.x)
    y0 = Math.min(y0, s.y)
    x1 = Math.max(x1, s.x + (s.w || 0))
    y1 = Math.max(y1, s.y + (s.h || 0))
  }
  if (!found) return null
  return { x: x0 - HULL_PADDING, y: y0 - HULL_PADDING, w: (x1 - x0) + HULL_PADDING * 2, h: (y1 - y0) + HULL_PADDING * 2 }
}

function ClusterHullContent({ resolved, camera: cameraProp }) {
  const storeCamera = useCanvasStore(s => (cameraProp ? null : s.camera))
  const camera = cameraProp ?? storeCamera

  return (
    <div
      className="nce-cluster-hull-layer"
      style={{ transform: `scale(${camera.z}) translate(${camera.x}px, ${camera.y}px)` }}
    >
      {resolved.map(r => (
        <div
          key={r._key}
          className="nce-cluster-hull"
          data-tone={r.tone || 'default'}
          data-region-id={r.id || undefined}
          style={{ left: r.bounds.x, top: r.bounds.y, width: r.bounds.w, height: r.bounds.h }}
        >
          {r.label ? <span className="nce-cluster-hull__label">{r.label}</span> : null}
        </div>
      ))}
    </div>
  )
}

function ClusterHullResolved({ regions, currentPageId, camera }) {
  const shapesMap = useCanvasStore(s => s.shapes)
  const resolved = useMemo(
    () => regions
      .map((r, i) => ({ ...r, _key: r.id || `hl-${i}`, bounds: unionBounds(r.memberIds, shapesMap, currentPageId) }))
      .filter(r => r.bounds),
    [regions, shapesMap, currentPageId],
  )

  if (!resolved.length) return null
  return <ClusterHullContent resolved={resolved} camera={camera} />
}

export function ClusterHullLayer({ camera }) {
  const currentPageId = useCanvasStore(s => s.currentPageId)
  const [regions, setRegions] = useState([])
  const timerRef = useRef(null)
  const prevPageRef = useRef(currentPageId)

  useEffect(() => {
    if (prevPageRef.current === currentPageId) return
    prevPageRef.current = currentPageId
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setRegions([])
  }, [currentPageId])

  useEffect(() => {
    const onHighlight = (e) => {
      const detail = e?.detail || {}
      const next = Array.isArray(detail.regions) ? detail.regions : []
      const valid = next.filter(r => Array.isArray(r?.memberIds) && r.memberIds.length)
      setRegions(valid)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      const ttl = Number(detail.ttlMs) > 0 ? Number(detail.ttlMs) : DEFAULT_TTL_MS
      if (valid.length) {
        timerRef.current = setTimeout(() => setRegions([]), ttl)
      }
    }
    window.addEventListener(HIGHLIGHT_REGIONS_EVENT, onHighlight)
    return () => {
      window.removeEventListener(HIGHLIGHT_REGIONS_EVENT, onHighlight)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  if (!regions.length) return null

  return <ClusterHullResolved regions={regions} currentPageId={currentPageId} camera={camera} />
}
