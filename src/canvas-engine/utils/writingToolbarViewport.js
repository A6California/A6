/**
 * Size of the canvas viewport for floating rich-text toolbars.
 *
 * `#nce-writing-toolbar-root` is `position: fixed; inset: 0` but lives under
 * `.nce-root`, which uses `contain: strict` (paint containment). That makes the
 * toolbar root’s containing block the canvas, not the browser window — so
 * toolbar `top` / `left` are in canvas-local pixels and must clamp against
 * `.nce-root`’s client size, not `window.innerHeight`.
 */
export function getWritingToolbarViewportSize(toolbarRoot) {
  const canvasEl = toolbarRoot?.parentElement
  const w = canvasEl?.clientWidth
  const h = canvasEl?.clientHeight
  if (typeof w === 'number' && w > 0 && typeof h === 'number' && h > 0) {
    return { w, h }
  }
  if (typeof window !== 'undefined') {
    return { w: window.innerWidth, h: window.innerHeight }
  }
  return { w: 1200, h: 800 }
}

/** Fallback when the toolbar has not been measured yet (inline text bar ~280px). */
export const WRITING_TOOLBAR_ESTIMATED_WIDTH = 280

/**
 * Clamp a centered floating toolbar so it stays inside the canvas viewport.
 *
 * Important: absolutely positioned wrappers with only `left` set use CSS
 * shrink-to-fit. Near the right edge, “available width” becomes
 * `viewportWidth - left`, which compresses the bar (truncated “Sans” → “S…”).
 * Callers should also set `width: max-content` on the wrapper; this clamp
 * keeps the natural-width bar on-screen beside left/right side panels.
 *
 * @param {object} opts
 * @param {number} opts.idealLeft - Desired horizontal center (canvas-local px)
 * @param {number} opts.idealTop - Desired top edge (canvas-local px)
 * @param {HTMLElement | null | undefined} opts.toolbarRoot
 * @param {HTMLElement | null | undefined} [opts.toolbarEl] - Measured wrapper
 * @param {number} [opts.estimatedWidth]
 * @param {number} [opts.padX]
 * @param {number} [opts.padTop]
 * @param {number} [opts.padBottom]
 */
export function clampWritingToolbarPlacement({
  idealLeft,
  idealTop,
  toolbarRoot,
  toolbarEl,
  estimatedWidth = WRITING_TOOLBAR_ESTIMATED_WIDTH,
  padX = 8,
  padTop = 8,
  padBottom = 72,
}) {
  const { w: vw, h: vh } = getWritingToolbarViewportSize(toolbarRoot)
  const measured = toolbarEl?.offsetWidth
  const tw = typeof measured === 'number' && measured > 0 ? measured : estimatedWidth
  const halfW = tw / 2

  const minLeft = padX + halfW
  const maxLeft = vw - padX - halfW
  const left = maxLeft < minLeft
    ? vw / 2
    : Math.min(maxLeft, Math.max(minLeft, idealLeft))

  const minTop = padTop
  const maxTop = Math.max(minTop, vh - padBottom)
  const top = Math.min(maxTop, Math.max(minTop, idealTop))

  return { left, top, vw, vh, toolbarWidth: tw }
}

/**
 * True when the shape’s vertical span is entirely outside the canvas viewport
 * (toolbar should not render).
 */
export function isWritingToolbarShapeOffscreen(shapeScreenTop, shapeScreenBottom, toolbarRoot) {
  const { h: vh } = getWritingToolbarViewportSize(toolbarRoot)
  return shapeScreenBottom < 0 || shapeScreenTop > vh
}
