/**
 * A6 Canvas Engine — Export Scene
 *
 * One picture for every export. The selection is cloned from the live canvas
 * DOM into an offscreen board (same CSS, same fonts, same shadows), and the
 * browser itself draws it: SVG export writes that board as an SVG document
 * (styles inlined, fonts and images embedded), and PNG export rasterizes the
 * same SVG. Because nothing re-implements how a shape looks, the export
 * cannot drift from the canvas when a shape's styling changes.
 *
 *   live shapes ──clone──▶ export board ──modern-screenshot──▶ SVG ──Image──▶ PNG
 */
import { useCanvasStore } from '../core/store'
import { resolveExportSet } from './exportUtils'
import { collectMindEdges, mindEdgeStrokeAttrs } from '../rendering/mindEdgeGeometry'

export const EXPORT_PADDING = 32
/** The canvas paper (--surface-canvas), so an export sits on what the board sits on. */
export const EXPORT_BACKGROUND = '#FDFCFB'

const SVG_NS = 'http://www.w3.org/2000/svg'

// ── Keep off-screen shapes rendered while they are cloned ─────────────────

function escapeAttrValue(id) {
  const raw = String(id ?? '')
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(raw)
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const liveShapeEl = (id) => document.querySelector(`.nce-shape[data-id="${escapeAttrValue(id)}"]`)
const liveLineEl = (id) => document.querySelector(`.nce-line[data-id="${escapeAttrValue(id)}"]`)
const liveArrowEl = (id) => document.querySelector(`.nce-arrow[data-id="${escapeAttrValue(id)}"]`)
const isLiveMounted = (id) => Boolean(liveShapeEl(id) || liveLineEl(id))

// Captures can overlap (a pre-rendered glance and a requested one): each holds
// its own ids, and an id stays rendered until every capture holding it is done.
const captureHolds = new Map()

function publishCaptureHolds() {
  useCanvasStore.getState().setCaptureKeepIds?.([...captureHolds.keys()])
}

function holdForCapture(ids) {
  for (const id of ids) captureHolds.set(id, (captureHolds.get(id) || 0) + 1)
  publishCaptureHolds()
  let released = false
  return () => {
    if (released) return
    released = true
    for (const id of ids) {
      const n = (captureHolds.get(id) || 0) - 1
      if (n > 0) captureHolds.set(id, n)
      else captureHolds.delete(id)
    }
    publishCaptureHolds()
  }
}

/**
 * The canvas renders only shapes near the view. Ask it to render these too
 * (they land out of sight) and wait until they are in the DOM. Resolves a
 * release function; call it once the clones are made.
 */
export async function renderForCapture(ids, { timeoutMs = 1000 } = {}) {
  if (!ids.length || typeof useCanvasStore.getState().setCaptureKeepIds !== 'function') return () => {}
  // Hold every id this capture clones, even ones already on the page: another
  // capture may have rendered them and could release them mid-clone.
  const release = holdForCapture(ids)
  try {
    const until = Date.now() + timeoutMs
    while (ids.some((id) => !isLiveMounted(id)) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 16))
    }
    return release
  } catch (err) {
    release()
    throw err
  }
}

// ── Connectors (arrows, lines, mind-map edges live in SVG layers) ──────────

function stripConnectorChrome(clone) {
  clone.classList.remove('nce-arrow--selected', 'nce-line--selected')
  clone.querySelectorAll('circle').forEach(c => {
    if (c.getAttribute('fill') === 'transparent' || c.getAttribute('stroke') === '#1971C2') c.remove()
  })
  clone.querySelectorAll('path').forEach(p => {
    const stroke = p.getAttribute('stroke') || ''
    if (stroke.includes('25, 113, 194') || stroke === 'transparent') p.remove()
  })
}

function connectorOverlayElement(width, height) {
  const wrap = document.createElement('div')
  wrap.style.cssText = 'position: absolute; inset: 0; pointer-events: none;'
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', `${width}`)
  svg.setAttribute('height', `${height}`)
  svg.style.cssText = 'position: absolute; inset: 0; overflow: visible;'
  wrap.appendChild(svg)
  return { wrap, svg }
}

function cloneConnector(live, bounds, origin) {
  const clone = live.cloneNode(true)
  clone.setAttribute('transform', `translate(${-bounds.x + origin}, ${-bounds.y + origin})`)
  stripConnectorChrome(clone)
  return clone
}

/**
 * A line paints at its own zIndex, so it is appended in the same ordered pass
 * as the shape clones — under a sticky it was sent behind, over one in front.
 */
export function appendLineClone(container, shape, bounds, origin, width, height) {
  const live = liveLineEl(shape.id)
  if (!live) return false
  const { wrap, svg } = connectorOverlayElement(width, height)
  // Shape clones keep their inline z-index, so the line needs its own to interleave.
  wrap.style.zIndex = `${shape.zIndex ?? 0}`
  svg.appendChild(cloneConnector(live, bounds, origin))
  container.appendChild(wrap)
  return true
}

function maxExportedZIndex(shapeIds, shapes) {
  let maxZ = 0
  for (const id of shapeIds) {
    const z = Number(shapes[id]?.zIndex)
    if (Number.isFinite(z)) maxZ = Math.max(maxZ, Math.ceil(z))
  }
  return maxZ
}

/**
 * Arrows live in an SVG layer above every shape, not in .nce-shape nodes. The
 * DOM clone used to skip them, so a selection of notes plus arrows exported
 * without the arrows.
 */
export function appendArrowOverlay(container, shapeIds, shapes, bounds, origin, width, height) {
  const arrows = shapeIds
    .map(id => shapes[id])
    .filter(s => s?.type === 'arrow')
  if (!arrows.length) return []

  const { wrap, svg } = connectorOverlayElement(width, height)
  wrap.style.zIndex = String(maxExportedZIndex(shapeIds, shapes) + 1)
  // Arrowheads point at <marker>s defined once in the live layer's <defs>.
  const liveLayer = document.querySelector('.nce-arrow-layer')
  liveLayer?.querySelectorAll('defs').forEach(defs => svg.appendChild(defs.cloneNode(true)))
  const missing = []
  for (const shape of arrows) {
    const live = liveArrowEl(shape.id)
    if (live) svg.appendChild(cloneConnector(live, bounds, origin))
    else missing.push(shape.id)
  }
  container.appendChild(wrap)
  return missing
}

function mindEdgeOverlayZIndex(shapeIds, shapes) {
  let maxFrameZ = -Infinity
  let minMindNodeZ = Infinity
  for (const id of shapeIds) {
    const s = shapes[id]
    if (!s) continue
    const z = Number(s.zIndex)
    if (!Number.isFinite(z)) continue
    if (s.type === 'frame') maxFrameZ = Math.max(maxFrameZ, Math.trunc(z))
    if (s.type === 'mindnode') minMindNodeZ = Math.min(minMindNodeZ, Math.trunc(z))
  }
  if (maxFrameZ !== -Infinity) return minMindNodeZ > maxFrameZ ? maxFrameZ + 1 : maxFrameZ
  return minMindNodeZ === Infinity ? 0 : Math.min(0, minMindNodeZ)
}

function findMindEdgeInsertBefore(container, shapes) {
  const children = [...container.children]
  let lastFrameIdx = -1
  for (let i = 0; i < children.length; i += 1) {
    const id = children[i].getAttribute?.('data-id')
    if (shapes[id]?.type === 'frame') lastFrameIdx = i
  }
  return lastFrameIdx >= 0 ? (children[lastFrameIdx + 1] ?? null) : (children[0] ?? null)
}

/**
 * Flow-diagram connectors come from MindEdgeLayer, a projection of
 * `meta.mindmap.parentId` — not shapes, not .nce-shape nodes. Rebuild them
 * from the same geometry and paint them behind the nodes (above frames), the
 * same stacking as the canvas.
 */
export function insertMindEdgeOverlay(container, shapeIds, shapes, bounds, origin, width, height) {
  const nodes = shapeIds.map(id => shapes[id]).filter(Boolean)
  const edges = collectMindEdges(shapes, nodes, { parentIds: new Set(shapeIds) })
  if (!edges.length) return

  const wrap = document.createElement('div')
  wrap.setAttribute('data-export-mindedges', '')
  wrap.style.cssText = 'position: absolute; inset: 0; pointer-events: none;'
  wrap.style.zIndex = String(mindEdgeOverlayZIndex(shapeIds, shapes))
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', `${width}`)
  svg.setAttribute('height', `${height}`)
  svg.style.cssText = 'position: absolute; inset: 0; overflow: visible;'
  const g = document.createElementNS(SVG_NS, 'g')
  g.setAttribute('transform', `translate(${-bounds.x + origin}, ${-bounds.y + origin})`)
  for (const edge of edges) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', edge.d)
    path.setAttribute('fill', 'none')
    for (const [k, v] of Object.entries(mindEdgeStrokeAttrs(edge))) path.setAttribute(k, v)
    g.appendChild(path)
  }
  svg.appendChild(g)
  wrap.appendChild(svg)

  container.insertBefore(wrap, findMindEdgeInsertBefore(container, shapes))
}

// ── Shape clones ───────────────────────────────────────────────────────────

/** Take editing and hover chrome off a clone so only the content is drawn. */
export function prepareExportClone(shape, clone) {
  if (!shape || !clone) return
  clone.classList.remove('nce-shape--selected', 'nce-shape--hovered', 'nce-shape--editing')
  clone.querySelectorAll('.nce-shape-resize-handle, .nce-shape-rotate-handle').forEach(h => h.remove())

  if (shape.type === 'mindnode') {
    clone.querySelector('.nce-mindnode')?.classList.remove('nce-mindnode--selected')
    clone.querySelectorAll('.nce-mindnode__add, .nce-mindnode__toggle, .nce-mindnode__link-hint').forEach(control => control.remove())
  }

  if (shape.type === 'document') {
    const scrollEl = clone.querySelector('.nce-document__scroll')
    if (scrollEl) {
      scrollEl.scrollTop = 0
      scrollEl.style.overflow = 'hidden'
    }
  }

  clone.querySelectorAll('.nce-image__matte-caption-text').forEach(node => {
    node.style.webkitLineClamp = 'unset'
    node.style.overflow = 'visible'
  })
}

const MARKER_PROPS = ['color', 'font-family', 'font-size', 'font-weight']

/**
 * List bullets are styled through ::marker (orange in documents), which no
 * inline style can carry. Tag each clone <li> whose marker differs from its
 * text and keep a rule for it; the renderer adds those rules to the SVG.
 */
function collectMarkerRules(live, clone, rules) {
  const liveItems = live.querySelectorAll('li')
  if (!liveItems.length) return
  const cloneItems = clone.querySelectorAll('li')
  liveItems.forEach((li, i) => {
    const target = cloneItems[i]
    if (!target) return
    const marker = getComputedStyle(li, '::marker')
    const own = getComputedStyle(li)
    const decls = MARKER_PROPS
      .filter(prop => marker.getPropertyValue(prop) !== own.getPropertyValue(prop))
      .map(prop => `${prop}: ${marker.getPropertyValue(prop)}`)
    if (!decls.length) return
    const id = `m${rules.length}`
    target.setAttribute('data-a6-marker', id)
    rules.push(`[data-a6-marker="${id}"]::marker { ${decls.join('; ')} }`)
  })
}

function placeClone(clone, shape, bounds, origin) {
  clone.style.position = 'absolute'
  clone.style.left = `${shape.x - bounds.x + origin}px`
  clone.style.top = `${shape.y - bounds.y + origin}px`
  clone.style.width = `${shape.w}px`
  clone.style.height = `${shape.h}px`
  clone.style.transform = shape.rotation ? `rotate(${shape.rotation}deg)` : ''
  clone.style.pointerEvents = 'none'
}

/** Where the live board is drawn, so clones inherit its CSS variables and fonts. */
function exportHost() {
  return document.querySelector('.nce-root') || document.body
}

function cloneOrderedShapes(board, ordered, bounds, padding, width, height) {
  const missing = []
  const markerRules = []
  for (const shape of ordered) {
    if (shape.type === 'arrow') continue
    if (shape.type === 'line') {
      if (!appendLineClone(board, shape, bounds, padding, width, height)) missing.push(shape.id)
      continue
    }
    const live = liveShapeEl(shape.id)
    if (!live) { missing.push(shape.id); continue }
    const clone = live.cloneNode(true)
    prepareExportClone(shape, clone)
    collectMarkerRules(live, clone, markerRules)
    placeClone(clone, shape, bounds, padding)
    board.appendChild(clone)
  }
  return { missing, markerRules }
}

/**
 * Build the offscreen export board for these ids: every shape cloned from the
 * live canvas in z-order, connectors and mind-map edges over them, `padding`
 * of canvas paper around the union bounds. Call `dispose()` when done.
 *
 * Resolves `{ board, width, height, bounds, missing, extraCss, dispose }`,
 * or `{ error }`. `extraCss` holds rules no inline style can carry (::marker).
 */
export async function buildExportBoard(selectedIds, { padding = EXPORT_PADDING, background = EXPORT_BACKGROUND } = {}) {
  const ids = selectedIds instanceof Set ? [...selectedIds] : (selectedIds || [])
  if (!ids.length) return { error: 'empty' }
  const { shapeIds, shapes, bounds } = resolveExportSet(ids)
  if (!bounds) return { error: 'empty' }

  const width = Math.ceil(bounds.w + padding * 2)
  const height = Math.ceil(bounds.h + padding * 2)
  const cloned = shapeIds.filter((id) => shapes[id] && shapes[id].type !== 'arrow')
  const release = await renderForCapture(cloned)

  let stage = null
  try {
    // The stage holds the board out of sight; the board itself sits at its own
    // origin so no off-screen offset is copied into the picture.
    stage = document.createElement('div')
    stage.setAttribute('data-a6-export-stage', '')
    stage.style.cssText = 'position: absolute; left: -100000px; top: 0; pointer-events: none;'
    const board = document.createElement('div')
    board.setAttribute('data-a6-export-board', '')
    board.style.cssText = `
      position: relative; isolation: isolate; width: ${width}px; height: ${height}px;
      background: ${background}; overflow: hidden;
    `
    stage.appendChild(board)
    exportHost().appendChild(stage)

    const ordered = shapeIds
      .map((id) => shapes[id])
      .filter(Boolean)
      .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))

    const { missing, markerRules } = cloneOrderedShapes(board, ordered, bounds, padding, width, height)
    insertMindEdgeOverlay(board, shapeIds, shapes, bounds, padding, width, height)
    missing.push(...appendArrowOverlay(board, shapeIds, shapes, bounds, padding, width, height))

    return {
      board,
      width,
      height,
      bounds,
      missing,
      extraCss: markerRules.join('\n'),
      dispose: () => stage.remove(),
    }
  } catch (err) {
    stage?.remove()
    throw err
  } finally {
    release()
  }
}
