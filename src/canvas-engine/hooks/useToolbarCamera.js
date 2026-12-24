/**
 * A6 Canvas Engine — camera for a shape's floating toolbar.
 *
 * A shape needs the camera for one thing: placing its own floating toolbar in
 * screen space. Only a selected or editing shape shows that toolbar, so only
 * that shape should re-render when the camera moves.
 *
 * Reading `s.camera` unconditionally subscribed every mounted shape to every
 * pan and zoom step, so each step re-rendered all of them and, with a whole
 * board on screen, frame time grew in a straight line with shape count.
 *
 * Pass the conditions under which this shape may show its toolbar. While none
 * holds, the selector returns one constant object, so camera changes do not
 * wake the component. That constant is a resting camera, never used for
 * placement: a shape that shows its toolbar always passes a true condition.
 *
 * @param {...boolean} showsToolbar  e.g. `isEditing, selected`
 * @returns {{ x: number, y: number, z: number }}
 */
import { useCanvasStore } from '../core/store'

const RESTING_CAMERA = Object.freeze({ x: 0, y: 0, z: 1 })

export function useToolbarCamera(...showsToolbar) {
  const active = showsToolbar.some(Boolean)
  return useCanvasStore(s => (active ? s.camera : RESTING_CAMERA))
}

/** The only selected shape, and not locked: a locked one shows the lock pill instead (LockToolbar.jsx). */
export const isSoleUnlocked = (state, shape) => state.selectedIds.size === 1 && !shape.locked
