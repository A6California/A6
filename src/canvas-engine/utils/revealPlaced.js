/**
 * After a click places a frame (A2), zoom out so the whole of it is on screen.
 * Documents are not revealed: they open for typing at the current zoom.
 * Smaller objects, and big ones that already fit at the current zoom, leave
 * the camera alone.
 */

const MARGIN = 80

function viewportSize() {
  const el = typeof document !== 'undefined' ? document.querySelector('.nce-root') : null
  const r = el?.getBoundingClientRect?.()
  if (r && r.width > 0 && r.height > 0) return { w: r.width, h: r.height }
  if (typeof window !== 'undefined') return { w: window.innerWidth, h: window.innerHeight }
  return null
}

/** True when the shape, at zoom `z`, overflows a `view` with a margin on every side. */
export function overflowsView(shape, z, view) {
  if (!shape || !view || !(z > 0)) return false
  return shape.w * z > view.w - MARGIN * 2 || shape.h * z > view.h - MARGIN * 2
}

/**
 * Zoom out to a shape placed with a click when it does not fit on screen. A
 * shape the person drew by dragging is the size they chose: leave the camera.
 */
export function revealPlacedShape(state, id, { drawn = false, view = viewportSize() } = {}) {
  const shape = id && !drawn ? state?.shapes?.[id] : null
  if (!overflowsView(shape, state?.camera?.z, view)) return false
  state.zoomToShapes?.([id], view.w, view.h, MARGIN)
  return true
}
