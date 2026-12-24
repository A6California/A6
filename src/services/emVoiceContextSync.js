import { asIdList } from '../../shared/storeState.js'
import { getVisibleCanvasPageBounds } from './museVisibleViewport.js'

const SELECTION_DEBOUNCE_MS = 300
const VIEWPORT_DEBOUNCE_MS = 1400
const BOARD_DEBOUNCE_MS = 1100

function shapeSummaryText(shape) {
  if (!shape) return ''
  const p = shape.props || {}
  const raw = p.title || p.label || p.content || p.text || p.alt || shape.meta?.visualSummary || ''
  const clean = String(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean
}

function describeShapeRef(shape, fallbackId = '') {
  if (!shape) return fallbackId
  const label = shapeSummaryText(shape)
  return label ? `${shape.id} (${shape.type}: "${label}")` : `${shape.id} (${shape.type})`
}

function snapshotShapeMap(shapes = {}) {
  const map = new Map()
  for (const [id, shape] of Object.entries(shapes || {})) {
    if (!shape) continue
    map.set(id, { type: shape.type || 'shape', text: shapeSummaryText(shape) })
  }
  return map
}

function formatSelectionNote(selectedIds, shapes = {}) {
  if (!selectedIds.length) return '[SELECTION UPDATE] Selection cleared.'
  const items = selectedIds.slice(0, 8).map((id) => describeShapeRef(shapes[id], id))
  const more = selectedIds.length > 8 ? ` (+${selectedIds.length - 8} more)` : ''
  return `[SELECTION UPDATE] User selected ${selectedIds.length} item(s): ${items.join('; ')}${more}.`
}

function shapeIntersectsViewport(shape, vp) {
  if (!shape || !vp) return false
  const w = Number(shape.w ?? 0)
  const h = Number(shape.h ?? 0)
  return shape.x < vp.x + vp.w && shape.x + w > vp.x && shape.y < vp.y + vp.h && shape.y + h > vp.y
}

function viewportChangedEnough(prev, next) {
  if (!next || !(next.w > 0 && next.h > 0)) return false
  if (!prev) return true
  const prevCx = prev.x + prev.w / 2
  const prevCy = prev.y + prev.h / 2
  const nextCx = next.x + next.w / 2
  const nextCy = next.y + next.h / 2
  const movedX = Math.abs(nextCx - prevCx) > next.w * 0.25
  const movedY = Math.abs(nextCy - prevCy) > next.h * 0.25
  const zoomDelta = prev.z > 0 ? Math.abs(next.z - prev.z) / prev.z : 0
  return movedX || movedY || zoomDelta > 0.25
}

function formatViewportNote(vp, zoom, shapes = {}) {
  const pct = Math.round((zoom || 1) * 100)
  const visible = Object.values(shapes || {}).filter((s) => shapeIntersectsViewport(s, vp))
  if (!visible.length) return `[VIEWPORT UPDATE] User view is at ${pct}% zoom (empty canvas area).`
  const preview = visible.slice(0, 10).map((s) => describeShapeRef(s, s.id)).join('; ')
  const more = visible.length > 10 ? ` (+${visible.length - 10} more)` : ''
  return `[VIEWPORT UPDATE] User view is at ${pct}% zoom. Visible items (${visible.length}): ${preview}${more}.`
}

function diffBoardSnapshots(prevMap, nextMap) {
  const added = []
  const edited = []
  const removed = []
  for (const [id, next] of nextMap) {
    const prev = prevMap.get(id)
    if (!prev) added.push(next.text ? `${id} (${next.type}: "${next.text}")` : `${id} (${next.type})`)
    else if (prev.text !== next.text) edited.push(next.text ? `${id} ("${next.text}")` : id)
  }
  for (const [id, prev] of prevMap) {
    if (!nextMap.has(id)) removed.push(prev.text ? `${id} ("${prev.text}")` : id)
  }
  return { added, edited, removed }
}

function formatBoardDiffNote(diff) {
  const parts = []
  if (diff.added.length) parts.push(`Added: ${diff.added.slice(0, 6).join(', ')}`)
  if (diff.edited.length) parts.push(`Edited: ${diff.edited.slice(0, 6).join(', ')}`)
  if (diff.removed.length) parts.push(`Removed: ${diff.removed.slice(0, 6).join(', ')}`)
  return parts.length ? `[BOARD UPDATE] ${parts.join(' | ')}` : ''
}

function currentViewportSnapshot(editor, state) {
  const zoom = Number(state?.camera?.z) || 1
  const bounds = editor ? getVisibleCanvasPageBounds(editor) : null
  if (!bounds || !(bounds.w > 0 && bounds.h > 0)) return null
  return { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h, z: zoom }
}

/**
 * Watch selection, camera viewport, and board edits while Voice Em is connected,
 * forwarding concise context notes without interrupting or echoing Em's own moves.
 */
export function startVoiceContextSync({
  subscribe,
  getState,
  getEditor = () => null,
  isWorkRunning = () => false,
  onContextNote,
  selectionDebounceMs = SELECTION_DEBOUNCE_MS,
  viewportDebounceMs = VIEWPORT_DEBOUNCE_MS,
  boardDebounceMs = BOARD_DEBOUNCE_MS,
}) {
  let suppressedUntil = 0
  let stopped = false
  let selTimer = null
  let vpTimer = null
  let boardTimer = null

  const initial = getState?.() || {}
  let lastSelectionKey = asIdList(initial.selectedIds).join(',')
  let lastShapesRef = initial.shapes
  let lastCameraRef = initial.camera
  let lastShapeSnapshot = snapshotShapeMap(initial.shapes)
  let lastViewport = currentViewportSnapshot(getEditor(), initial)

  const clearTimers = () => {
    clearTimeout(selTimer)
    clearTimeout(vpTimer)
    clearTimeout(boardTimer)
    selTimer = null
    vpTimer = null
    boardTimer = null
  }

  const flushSelection = () => {
    if (stopped) return
    const state = getState?.() || {}
    const ids = asIdList(state.selectedIds)
    const key = ids.join(',')
    if (key === lastSelectionKey) return
    lastSelectionKey = key
    onContextNote?.(formatSelectionNote(ids, state.shapes))
  }

  const flushViewport = () => {
    if (stopped || Date.now() < suppressedUntil) return
    const state = getState?.() || {}
    const nextVp = currentViewportSnapshot(getEditor(), state)
    if (!viewportChangedEnough(lastViewport, nextVp)) return
    lastViewport = nextVp
    onContextNote?.(formatViewportNote(nextVp, nextVp.z, state.shapes))
  }

  const flushBoard = () => {
    if (stopped) return
    const state = getState?.() || {}
    const nextSnap = snapshotShapeMap(state.shapes)
    if (isWorkRunning()) {
      lastShapeSnapshot = nextSnap
      return
    }
    const diff = diffBoardSnapshots(lastShapeSnapshot, nextSnap)
    lastShapeSnapshot = nextSnap
    const note = formatBoardDiffNote(diff)
    if (note) onContextNote?.(note)
  }

  const unsubscribe = subscribe?.((state) => {
    if (stopped || !state) return
    const selKey = asIdList(state.selectedIds).join(',')
    if (selKey !== lastSelectionKey) {
      clearTimeout(selTimer)
      selTimer = setTimeout(flushSelection, selectionDebounceMs)
    }
    if (state.camera !== lastCameraRef) {
      lastCameraRef = state.camera
      if (Date.now() >= suppressedUntil) {
        clearTimeout(vpTimer)
        vpTimer = setTimeout(flushViewport, viewportDebounceMs)
      }
    }
    if (state.shapes !== lastShapesRef) {
      lastShapesRef = state.shapes
      clearTimeout(boardTimer)
      boardTimer = setTimeout(flushBoard, boardDebounceMs)
    }
  })

  return {
    flushPendingSelection() {
      if (stopped) return false
      const hadTimer = selTimer !== null
      if (hadTimer) {
        clearTimeout(selTimer)
        selTimer = null
      }
      const prevKey = lastSelectionKey
      flushSelection()
      return hadTimer || lastSelectionKey !== prevKey
    },
    suppressCameraFor(ms = 1400) {
      suppressedUntil = Math.max(suppressedUntil, Date.now() + ms)
      clearTimeout(vpTimer)
      vpTimer = null
    },
    resetBaseline() {
      clearTimers()
      const state = getState?.() || {}
      lastSelectionKey = asIdList(state.selectedIds).join(',')
      lastShapesRef = state.shapes
      lastCameraRef = state.camera
      lastShapeSnapshot = snapshotShapeMap(state.shapes)
      lastViewport = currentViewportSnapshot(getEditor(), state)
    },
    stop() {
      if (stopped) return
      stopped = true
      clearTimers()
      unsubscribe?.()
    },
  }
}
