/**
 * Pure store snapshot helpers shared across app, runtime, and Em layers (kernel).
 * Same contract as hosted em-v2 buildStoreState.
 */

export function asIdList(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.filter(Boolean)
  if (value instanceof Set) return [...value]
  if (typeof value[Symbol.iterator] === 'function') return [...value]
  return []
}

function isAllowedImageSource(trimmed) {
  return (
    trimmed.startsWith('data:image/')
    || /^https?:\/\//i.test(trimmed)
    || trimmed.startsWith('a6-asset://')
  )
}

function addClientImageSources(imageSources, canvasContext) {
  const clientSources = canvasContext.imageSources && typeof canvasContext.imageSources === 'object'
    ? canvasContext.imageSources
    : null
  if (!clientSources) return
  for (const [id, src] of Object.entries(clientSources)) {
    if (typeof id !== 'string' || !id.trim()) continue
    if (typeof src !== 'string') continue
    const trimmed = src.trim()
    if (isAllowedImageSource(trimmed)) {
      imageSources[id.trim()] = trimmed
    }
  }
}

function listContextShapes(canvasContext) {
  const allShapes = canvasContext.allShapes || canvasContext.shapes || []
  return Array.isArray(allShapes) ? allShapes : Object.values(allShapes)
}

function copyShapeWithSize(raw) {
  return {
    ...raw,
    w: raw.w ?? raw.width ?? raw.props?.w ?? raw.props?.width,
    h: raw.h ?? raw.height ?? raw.props?.h ?? raw.props?.height,
    props: raw.props ? { ...raw.props } : {},
  }
}

function fillContentFromText(s, raw) {
  if (s.props.content || typeof raw.text !== 'string') return
  if (s.type === 'document' || s.type === 'text-document') {
    s.props.content = raw.text
    if (raw.title && !s.props.title) s.props.title = raw.title
  } else if (s.type === 'note' || s.type === 'text') {
    s.props.content = raw.text
  }
}

function addShapes(shapes, imageSources, list) {
  for (const raw of list) {
    if (!raw?.id) continue
    const s = copyShapeWithSize(raw)
    fillContentFromText(s, raw)
    if (s.type === 'image' && s.props.src && !imageSources[s.id]) {
      imageSources[s.id] = s.props.src
    }
    shapes[s.id] = s
  }
}

function readSelectedIds(canvasContext) {
  return asIdList(canvasContext.selectedIds).length
    ? asIdList(canvasContext.selectedIds)
    : asIdList((canvasContext.selectedShapes || []).map((s) => s.id))
}

export function normalizeCamera(camera, zoomLevel) {
  if (!camera) return { x: 0, y: 0, zoom: zoomLevel || 1 }
  return {
    x: Number.isFinite(camera.x) ? camera.x : 0,
    y: Number.isFinite(camera.y) ? camera.y : 0,
    zoom: Number.isFinite(camera.zoom)
      ? camera.zoom
      : Number.isFinite(camera.z) ? camera.z : zoomLevel || 1,
  }
}

export function buildStoreState(canvasContext) {
  if (!canvasContext) return { shapes: {}, camera: { x: 0, y: 0, zoom: 1 } }

  const shapes = {}
  const imageSources = {}
  addClientImageSources(imageSources, canvasContext)
  addShapes(shapes, imageSources, listContextShapes(canvasContext))

  const selectedIds = readSelectedIds(canvasContext)
  const selectedShapes = selectedIds.map((id) => shapes[id]).filter(Boolean)

  return {
    shapes,
    camera: normalizeCamera(canvasContext.camera, canvasContext.zoomLevel),
    currentPageId: canvasContext.currentPageId || 'page-1',
    pages: canvasContext.pages || { 'page-1': { name: 'Page 1' } },
    selectedIds,
    selectedShapes,
    imageSources,
    inkRegionSummaries: canvasContext.inkRegionSummaries || [],
  }
}
