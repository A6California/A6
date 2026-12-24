/**
 * Which CSS cursor the canvas shows. Pure, so the rules can be tested.
 *
 * The comment cursor is a small speech bubble in A6's pin style, pointed at
 * the bottom left like the pins themselves; the hotspot is that tip. It shows
 * with the Comment tool (C). Option/Alt is for copying (Option+drag), so it
 * leaves the pointer alone until a drag sets its own cursor (copy / grabbing).
 */

const COMMENT_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>"
  + "<path d='M3 21 V11 a8 8 0 1 1 8 8 Z' fill='%231f1f1f' stroke='white' stroke-width='1.6' stroke-linejoin='round'/>"
  + "<path d='M8 9.5 h6 M8 13 h4' stroke='white' stroke-width='1.6' stroke-linecap='round'/>"
  + '</svg>'

/** The bubble's pointed corner (3, 21) is where the pin lands. */
export const COMMENT_CURSOR = `url("data:image/svg+xml,${COMMENT_SVG}") 3 21, crosshair`

export const DEFAULT_ERASER_SIZE = 16
export const MIN_ERASER_CURSOR_PX = 8
export const MAX_ERASER_CURSOR_PX = 124
const ERASER_STROKE_PAD = 2

/** Screen-space diameter (px) for the eraser cursor, clamped to browser cursor limits. */
export function eraserCursorDiameter(size = DEFAULT_ERASER_SIZE, zoom = 1) {
  const s = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : DEFAULT_ERASER_SIZE
  const z = Number.isFinite(Number(zoom)) && Number(zoom) > 0 ? Number(zoom) : 1
  return Math.max(MIN_ERASER_CURSOR_PX, Math.min(MAX_ERASER_CURSOR_PX, Math.round(s * z)))
}

/** Build a centered circular SVG cursor matching eraser diameter in screen pixels. */
export function buildEraserCursor(size = DEFAULT_ERASER_SIZE, zoom = 1) {
  const diameter = eraserCursorDiameter(size, zoom)
  const r = Number((diameter / 2).toFixed(2))
  const half = Math.min(64, Math.ceil((diameter + ERASER_STROKE_PAD * 2) / 2))
  const box = half * 2
  const arm = Number(Math.max(1.8, Math.min(6, r * 0.35)).toFixed(2))
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${box}' height='${box}' viewBox='0 0 ${box} ${box}'>`
    + `<circle cx='${half}' cy='${half}' r='${r}' fill='white' fill-opacity='0.85' stroke='%23666' stroke-width='1.5'/>`
    + `<line x1='${half - arm}' y1='${half - arm}' x2='${half + arm}' y2='${half + arm}' stroke='%23666' stroke-width='1.5' stroke-linecap='round'/>`
    + `<line x1='${half + arm}' y1='${half - arm}' x2='${half - arm}' y2='${half + arm}' stroke='%23666' stroke-width='1.5' stroke-linecap='round'/>`
    + '</svg>'
  return `url("data:image/svg+xml,${svg}") ${half} ${half}, cell`
}

export const ERASER_CURSOR = buildEraserCursor(DEFAULT_ERASER_SIZE, 1)

/** Cursors a drag sets; they win over the tool's own cursor. */
const DRAG_CURSORS = new Set(['grabbing', 'move', 'copy'])
const CROSSHAIR_TOOLS = new Set(['note', 'sticky', 'text', 'frame', 'draw', 'highlight'])

/**
 * @param {object} state
 * @param {string} state.currentTool
 * @param {string} [state.cursor] what the interaction layer last asked for
 * @param {boolean} [state.spacePanHeld]
 * @param {number} [state.eraserSize] eraser diameter in page pixels
 * @param {number} [state.zoom] camera zoom scale
 */
export function resolveCanvasCursor({
  currentTool,
  cursor = 'default',
  spacePanHeld = false,
  eraserSize,
  zoom,
} = {}) {
  if (spacePanHeld) return 'grab'
  if (DRAG_CURSORS.has(cursor)) return cursor
  if (currentTool === 'comment') return COMMENT_CURSOR
  if (currentTool === 'hand') return 'grab'
  if (currentTool === 'eraser') return buildEraserCursor(eraserSize, zoom)
  if (CROSSHAIR_TOOLS.has(currentTool) || currentTool?.startsWith('primitive-')) return 'crosshair'
  return cursor
}
