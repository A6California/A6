/**
 * A6 Canvas Engine — keeps layout frames laid out.
 *
 * Watches the store and, once per animation frame, re-solves every frame
 * that has `props.layout` (flowLayout.js), writing only boxes that changed.
 * Edits stay ordinary edits: type in a text and it grows, the layout moves
 * its neighbours; drop a shape in a layout frame and it takes its place in
 * the flow; resize the frame and the children reflow.
 *
 * Layout is derived, so it writes outside history: undoing the edit that
 * caused a reflow restores the old inputs, and the next pass restores the
 * old layout. Paused while a shape is being dragged so the drag isn't fought;
 * the drop settles it.
 *
 * @module canvas-engine/layout/layoutController
 */

import { layoutPatches } from './flowLayout.js'

const MAX_PASSES_PER_BURST = 6

function patchSignature(patches) {
  return patches
    .map((p) => `${p.id}:${p.x ?? ''},${p.y ?? ''},${p.w ?? ''},${p.h ?? ''}`)
    .sort()
    .join('|')
}

export function startLayoutController(store) {
  let raf = null
  let passes = 0
  let quietTimer = null
  let applying = false
  const seenSignatures = new Set()

  const resetBurst = () => {
    passes = 0
    seenSignatures.clear()
  }

  const run = () => {
    raf = null
    const state = store.getState()
    if (state.isDragging) return
    const shapes = Object.values(state.shapes)
    if (!shapes.some(s => s.type === 'frame' && s.props?.layout)) return
    const patches = layoutPatches(shapes)
    if (!patches.length) { resetBurst(); return }
    const sig = patchSignature(patches)
    if (seenSignatures.has(sig)) return
    // Text heights settle a frame later; a few passes per burst is plenty.
    // Anything still moving after that is a loop, not a layout.
    if (++passes > MAX_PASSES_PER_BURST) return
    seenSignatures.add(sig)
    clearTimeout(quietTimer)
    quietTimer = setTimeout(resetBurst, 250)
    applying = true
    try {
      state.updateShapes(patches)
    } finally {
      applying = false
    }
  }

  const schedule = () => {
    if (raf == null) raf = requestAnimationFrame(run)
  }

  const offShapes = store.subscribe(s => s.shapes, () => {
    if (!applying) resetBurst()
    schedule()
  })
  const offDrag = store.subscribe(s => s.isDragging, (dragging) => {
    if (!dragging) { resetBurst(); schedule() }
  })
  schedule()

  return () => {
    offShapes()
    offDrag()
    if (raf != null) cancelAnimationFrame(raf)
    clearTimeout(quietTimer)
  }
}
