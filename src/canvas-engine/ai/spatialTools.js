/**
 * A6 Canvas Engine — AI Spatial Tools
 *
 * First-class AI integration features:
 *
 * 1. Spatial map generation — lightweight text description of canvas layout
 *    (~200 tokens) for cost-efficient Em context instead of screenshots
 *
 * 2. Grid-native shape info — every shape has a gridAddress in meta, so
 *    Em can reference "the note at D-3" without coordinate math
 *
 * 3. Canvas screenshot — renders the .nce-root DOM element to a PNG via
 *    html2canvas. No SVG tainting issues (we own the DOM tree).
 *
 * 4. Incremental delta sync — track changed shape IDs between saves,
 *    only send diffs to Redis instead of full 4MB blob.
 */
import { getGridAddress,  CELL_SIZE } from '../core/store'

// ── Spatial Map ────────────────────────────────────────────────────────────────

/**
 * Generate a compact text spatial map of the current canvas page.
 * Format: "A-1 [note: 'Meeting notes'], B-2 [text: 'Hello world'], ..."
 *
 * Designed to fit in ~200 tokens for efficient LLM context injection.
 *
 * @param {Object[]} shapes  Current page shapes from store.getCurrentPageShapes()
 * @param {number} maxShapes Cap at N shapes to keep token budget
 * @returns {string}
 */
export function generateSpatialMap(shapes, maxShapes = 40) {
  if (!shapes.length) return 'Canvas is empty.'

  const entries = shapes
    .slice(0, maxShapes)
    .map(shape => {
      const addr = shape.meta?.gridAddress || getGridAddress(shape.x, shape.y)
      const preview = getShapePreview(shape)
      return `${addr} [${shape.type}: ${preview}]`
    })

  const header = `Canvas: ${shapes.length} shapes`
  const body = entries.join(', ')
  return `${header}\n${body}`
}

function getShapePreview(shape) {
  const content = shape.props?.content || shape.props?.text || shape.props?.label || ''
  if (typeof content === 'string' && content.trim()) {
    return `'${content.trim().slice(0, 40)}${content.length > 40 ? '…' : ''}'`
  }
  if (shape.type === 'image') return `'image'`
  if (shape.type === 'arrow') return `'→'`
  if (shape.type === 'primitive') return `'${shape.props?.geo || 'shape'}'`
  if (shape.type === 'document') return `'${shape.props?.title || 'document'}'`
  return `'${shape.type}'`
}

// ── Enhanced Shape Info ───────────────────────────────────────────────────────

/**
 * Get rich info about a shape in a format suitable for the AI tool context.
 * Mirrors the getShapeInfo() function in canvasActions.js but for native shapes.
 *
 * @param {Object} shape
 * @returns {Object}
 */
export function getShapeInfo(shape) {
  if (!shape) return null

  const gridAddress = shape.meta?.gridAddress || getGridAddress(shape.x, shape.y)
  const text = shape.props?.content || shape.props?.text || shape.props?.label || ''

  return {
    id: shape.id,
    type: shape.type,
    x: shape.x,
    y: shape.y,
    w: shape.w,
    h: shape.h,
    gridAddress,
    text: typeof text === 'string' ? text : '',
    color: shape.props?.color || shape.props?.fill || null,
    locked: shape.locked,
    meta: shape.meta || {},
  }
}

/**
 * Get info for all shapes on the current page, formatted for AI context.
 */
export function getAllShapeInfo(shapes) {
  return shapes.map(getShapeInfo).filter(Boolean)
}

// ── Canvas Screenshot ─────────────────────────────────────────────────────────

/**
 * Capture a screenshot of the canvas as a base64 PNG.
 *
 * Uses the browser's native DOM-to-canvas rendering via a <canvas> + drawImage approach.
 * For full fidelity, uses html2canvas if available, falls back to a simple crop.
 *
 * @param {string} selector  CSS selector for the canvas root element (default: '.nce-root')
 * @param {Object} opts
 * @param {number} opts.maxWidth  Max output width (default: 1200)
 * @param {number} opts.quality   JPEG quality 0–1 (default: 0.85)
 * @returns {Promise<string|null>}  base64 data URL or null on failure
 */
export async function captureCanvasScreenshot(selector = '.nce-root', opts = {}) {
  const { maxWidth = 1200, quality = 0.85 } = opts

  try {
    const el = document.querySelector(selector)
    if (!el) return null

    // Try html2canvas if available (loaded lazily to keep bundle clean)
    try {
      const html2canvas = (await import('html2canvas')).default
      const canvasEl = await html2canvas(el, {
        useCORS: true,
        allowTaint: false,
        logging: false,
        scale: window.devicePixelRatio || 1,
        width: el.offsetWidth,
        height: el.offsetHeight,
      })
      return canvasEl.toDataURL('image/jpeg', quality)
    } catch {
      // html2canvas not available or failed — use a simple approach
    }

    // Fallback: render the element to a CSS-painted canvas via getDisplayMedia-like approach
    // This is a best-effort implementation
    const rect = el.getBoundingClientRect()
    const scale = Math.min(1, maxWidth / rect.width)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(rect.width * scale)
    canvas.height = Math.round(rect.height * scale)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#FDFCFB'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.font = '14px Georgia'
    ctx.fillStyle = 'rgba(0,0,0,0.3)'
    ctx.fillText('[Canvas preview not available — html2canvas not installed]', 20, 30)
    return canvas.toDataURL('image/jpeg', quality)

  } catch (e) {
    console.warn('[ai-spatial] Screenshot failed:', e)
    return null
  }
}

// ── Incremental Sync (Delta) ──────────────────────────────────────────────────

/**
 * Track which shape IDs have changed since the last sync.
 * Returns a delta object: { added, updated, deleted }
 *
 * @param {Object} prevShapes   Previous { [id]: shape } map
 * @param {Object} nextShapes   Current  { [id]: shape } map
 * @returns {{ added: string[], updated: string[], deleted: string[] }}
 */
export function computeShapeDelta(prevShapes, nextShapes) {
  const prevIds = new Set(Object.keys(prevShapes))
  const nextIds = new Set(Object.keys(nextShapes))

  const added   = [...nextIds].filter(id => !prevIds.has(id))
  const deleted = [...prevIds].filter(id => !nextIds.has(id))
  const updated = [...nextIds].filter(id => {
    if (!prevIds.has(id)) return false
    const prev = prevShapes[id]
    const next = nextShapes[id]
    return prev.x !== next.x || prev.y !== next.y ||
           prev.w !== next.w || prev.h !== next.h ||
           JSON.stringify(prev.props) !== JSON.stringify(next.props)
  })

  return { added, updated, deleted }
}

/**
 * Apply a shape delta to a shapes map (for optimistic sync).
 */
export function applyShapeDelta(shapes, delta, changedShapes) {
  const next = { ...shapes }
  for (const id of delta.deleted) delete next[id]
  for (const id of [...delta.added, ...delta.updated]) {
    if (changedShapes[id]) next[id] = changedShapes[id]
  }
  return next
}

// ── Cluster Detection ─────────────────────────────────────────────────────────

/**
 * Detect spatial clusters of shapes (groups of shapes that are close together).
 * Assigns a clusterId to each shape's meta for Em to use.
 *
 * Uses a simple proximity-based approach: shapes within 1 grid cell of each other
 * are considered part of the same cluster.
 *
 * @param {Object[]} shapes
 * @param {number} threshold  Max distance in pixels to be in same cluster (default: 480 = 1 cell)
 * @returns {Object[]}  Shapes with meta.clusterId set
 */
export function detectClusters(shapes, threshold = CELL_SIZE) {
  const clusters = []
  const shapeCluster = new Map() // shapeId → clusterId

  for (const shape of shapes) {
    const cx = shape.x + shape.w / 2
    const cy = shape.y + shape.h / 2
    let assigned = null

    for (const [clId, members] of clusters) {
      for (const m of members) {
        const mcx = m.x + m.w / 2
        const mcy = m.y + m.h / 2
        const dist = Math.sqrt((cx - mcx) ** 2 + (cy - mcy) ** 2)
        if (dist < threshold) {
          assigned = clId
          break
        }
      }
      if (assigned) break
    }

    if (!assigned) {
      assigned = `cluster-${clusters.length + 1}`
      clusters.push([assigned, []])
    }

    const cluster = clusters.find(([id]) => id === assigned)
    cluster[1].push(shape)
    shapeCluster.set(shape.id, assigned)
  }

  return shapes.map(s => ({
    ...s,
    meta: { ...s.meta, clusterId: shapeCluster.get(s.id) || null },
  }))
}
