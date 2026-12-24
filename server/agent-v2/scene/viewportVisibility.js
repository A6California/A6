/**
 * Authoritative on-screen / off-screen classification for Em v2 continuity.
 *
 * Placement already uses the panel-aware viewport (#479). Continuity summaries
 * previously only received raw coordinates + a viewport range, so the model
 * invented AABB membership (A6-219). Compute visibility here and tag the prompt.
 */

/**
 * @param {object|null|undefined} viewport
 * @returns {{ x: number, y: number, w: number, h: number }|null}
 */
export function normalizeViewportRect(viewport) {
  if (!viewport || typeof viewport !== 'object') return null
  const x = Number(viewport.x ?? viewport.left)
  const y = Number(viewport.y ?? viewport.top)
  const w = Number(viewport.w ?? viewport.width)
  const h = Number(viewport.h ?? viewport.height)
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null
  return { x, y, w, h }
}

/**
 * @param {object|null|undefined} shape
 * @returns {{ x: number, y: number, w: number, h: number }|null}
 */
export function shapePageRect(shape) {
  if (!shape || typeof shape !== 'object') return null
  const x = Number(shape.x ?? shape.props?.x)
  const y = Number(shape.y ?? shape.props?.y)
  const w = Number(shape.w ?? shape.width ?? shape.props?.w ?? shape.props?.width)
  const h = Number(shape.h ?? shape.height ?? shape.props?.h ?? shape.props?.height)
  if (![x, y].every(Number.isFinite)) return null
  // Point-like / missing size: treat as a 1×1 hit so position still classifies.
  const rw = Number.isFinite(w) && w > 0 ? w : 1
  const rh = Number.isFinite(h) && h > 0 ? h : 1
  return { x, y, w: rw, h: rh }
}

function intersects(a, b) {
  return a.x < b.x + b.w
    && a.x + a.w > b.x
    && a.y < b.y + b.h
    && a.y + a.h > b.y
}

/**
 * Partial overlap with the visible viewport counts as on-screen.
 *
 * @param {object|null|undefined} shape
 * @param {object|null|undefined} viewport
 * @returns {boolean}
 */
export function isShapeInViewport(shape, viewport) {
  const vp = normalizeViewportRect(viewport)
  const rect = shapePageRect(shape)
  if (!vp || !rect) return false
  return intersects(rect, vp)
}

/**
 * Whole shape inside the visible viewport. The viewport the window sends is
 * the part a person can see, panels taken off (src/services/museVisibleViewport.js),
 * so a shape half under the Em panel is not wholly in view (test run
 * 2026-11-21, B5: Em said "all in view" while a document sat half under it).
 *
 * @param {object|null|undefined} shape
 * @param {object|null|undefined} viewport
 * @returns {boolean}
 */
export function isShapeWhollyInViewport(shape, viewport) {
  const vp = normalizeViewportRect(viewport)
  const rect = shapePageRect(shape)
  if (!vp || !rect) return false
  return rect.x >= vp.x && rect.y >= vp.y && rect.x + rect.w <= vp.x + vp.w && rect.y + rect.h <= vp.y + vp.h
}

/**
 * `partly` is the part of `onScreen` that is cut off at an edge of the view.
 *
 * @param {Array<object>} shapes
 * @param {object|null|undefined} viewport
 * @returns {{ onScreen: Array<object>, offScreen: Array<object>, unknown: Array<object>, partly: Array<object> }}
 */
export function partitionShapesByViewport(shapes = [], viewport = null) {
  const vp = normalizeViewportRect(viewport)
  const onScreen = []
  const offScreen = []
  const unknown = []

  for (const shape of Array.isArray(shapes) ? shapes : []) {
    if (!vp) {
      unknown.push(shape)
      continue
    }
    if (!shapePageRect(shape)) {
      unknown.push(shape)
      continue
    }
    if (isShapeInViewport(shape, vp)) onScreen.push(shape)
    else offScreen.push(shape)
  }

  const partly = onScreen.filter(shape => !isShapeWhollyInViewport(shape, vp))
  return { onScreen, offScreen, unknown, partly }
}

function shapeLabelText(shape) {
  return String(shape?.content || shape?.contentPreview || shape?.title || shape?.label || shape?.summary || '').trim()
}

/**
 * Compact label for prompt / observe_canvas lines.
 *
 * @param {object} shape
 * @returns {string}
 */
export function shapeVisibilityLabel(shape) {
  const text = shapeLabelText(shape)
  if (!text) return `${shape?.id || '?'} [${shape?.type || 'unknown'}]`
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

function partlyOnScreenLines(partly, maxPerSection) {
  if (!partly.length) return []
  const lines = partly.slice(0, maxPerSection).map(shapeVisibilityLabel)
  return [`Partly on-screen, cut off at an edge or under a panel (${partly.length}): ${lines.join('; ')}`]
}

/**
 * Markdown sections for the Em system prompt. Empty when viewport missing.
 *
 * @param {Array<object>} shapes
 * @param {object|null|undefined} viewport
 * @param {{ maxPerSection?: number }} [options]
 * @returns {string[]}
 */
export function formatViewportVisibilitySections(shapes, viewport, { maxPerSection = 40 } = {}) {
  const vp = normalizeViewportRect(viewport)
  if (!vp) return []

  const { onScreen: touching, offScreen, partly } = partitionShapesByViewport(shapes, vp)
  const onScreen = touching.filter(shape => !partly.includes(shape))
  const parts = [
    '',
    '### Viewport membership (authoritative — use for on-screen / off-screen claims)',
    'When the user asks what is on-screen, off-screen, in view, or where things sit relative to the camera, use these lists — do not invent membership from raw coordinates. The view is what the person can see, with panels taken off: an item cut off at its edge or under a panel is partly on-screen, not in view.',
  ]

  parts.push(...membershipLines('On-screen now', 'on-screen', onScreen, maxPerSection))
  parts.push(...partlyOnScreenLines(partly, maxPerSection))
  parts.push(...membershipLines('Off-screen now', 'off-screen', offScreen, maxPerSection))

  return parts
}

function membershipLines(heading, word, shapes, maxPerSection) {
  const lines = shapes.slice(0, maxPerSection).map(shapeVisibilityLabel)
  const out = [`${heading} (${shapes.length}): ${lines.length ? lines.join('; ') : '(none)'}`]
  if (shapes.length > maxPerSection) {
    out.push(`…and ${shapes.length - maxPerSection} more ${word} (use observe_canvas).`)
  }
  return out
}

/**
 * Tag for compact scene-index lines.
 *
 * @param {object} shape
 * @param {object|null|undefined} viewport
 * @returns {'on-screen'|'partly-on-screen'|'off-screen'|'unknown'}
 */
export function visibilityTagForShape(shape, viewport) {
  if (!normalizeViewportRect(viewport) || !shapePageRect(shape)) return 'unknown'
  if (!isShapeInViewport(shape, viewport)) return 'off-screen'
  return isShapeWhollyInViewport(shape, viewport) ? 'on-screen' : 'partly-on-screen'
}
