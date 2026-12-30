/**
 * A6 board viewer: the read-only guard.
 *
 * The canvas engine has no read-only mode: its cards answer a double-click by
 * opening an editor, keys by typing or deleting, a drop by adding an image.
 * The viewer mounts none of the engine's own gesture, key, clipboard or menu
 * code, and this guard closes what is left. It listens on the canvas element
 * in the capture phase, so an event is stopped before any card (React or
 * ProseMirror) hears it. The only gestures that pass are the guard's own:
 * drag or scroll to pan, pinch or ⌘/Ctrl-scroll to zoom, and a plain click on
 * a web link, which opens in a new tab.
 */

/** Stopped before the cards hear them. */
const SILENCED = [
  'pointerdown', 'pointerup', 'pointerover', 'pointerout', 'mouseup', 'click', 'dblclick', 'auxclick',
  'keydown', 'keypress', 'keyup', 'input', 'compositionstart', 'focusin',
]
/** Stopped, and the browser's own action (focus, typing, paste, drop, drag) is cancelled too. */
const CANCELLED = ['mousedown', 'beforeinput', 'paste', 'cut', 'drop', 'dragstart', 'dragover', 'dragenter', 'contextmenu']

const DRAG_SLOP = 4

function silence(event) {
  event.stopPropagation()
}

function cancel(event) {
  event.stopPropagation()
  event.preventDefault()
}

function webLinkAt(target) {
  const href = target?.closest?.('a[href]')?.getAttribute('href') || ''
  return /^https?:\/\//i.test(href) ? href : null
}

function midpoint(a, b, rect) {
  return { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top }
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) || 1

/**
 * @param {HTMLElement} el      the canvas element
 * @param {{ getCamera: () => {x:number,y:number,z:number},
 *           setCamera: (camera: {x:number,y:number,z:number}) => void,
 *           panCamera: (dx: number, dy: number) => void,
 *           zoomCamera: (delta: number, mode: number, origin: {x:number,y:number}, w: number, h: number) => void }} camera
 * @returns {() => void} removes every listener
 */
export function installReadOnlyGuard(el, camera) {
  const pointers = new Map()
  let moved = 0

  const onPointerDown = (e) => {
    silence(e)
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return
    if (!pointers.size) moved = 0
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    el.setPointerCapture?.(e.pointerId)
  }

  const pinch = (before, after, rect) => {
    const cam = camera.getCamera()
    const from = midpoint(before[0], before[1], rect)
    const to = midpoint(after[0], after[1], rect)
    const z = cam.z * (distance(after[0], after[1]) / distance(before[0], before[1]))
    // Keep the page point under the fingers under the fingers.
    const pageX = from.x / cam.z - cam.x
    const pageY = from.y / cam.z - cam.y
    camera.setCamera({ x: to.x / z - pageX, y: to.y / z - pageY, z })
  }

  const onPointerMove = (e) => {
    silence(e)
    const last = pointers.get(e.pointerId)
    if (!last) return
    const before = [...pointers.values()]
    const next = { x: e.clientX, y: e.clientY }
    pointers.set(e.pointerId, next)
    moved += Math.abs(next.x - last.x) + Math.abs(next.y - last.y)
    if (pointers.size >= 2) {
      pinch(before, [...pointers.values()], el.getBoundingClientRect())
      return
    }
    const { z } = camera.getCamera()
    camera.panCamera((next.x - last.x) / z, (next.y - last.y) / z)
  }

  const onPointerEnd = (e) => {
    silence(e)
    pointers.delete(e.pointerId)
  }

  const onClick = (e) => {
    const href = moved <= DRAG_SLOP && e.button === 0 ? webLinkAt(e.target) : null
    cancel(e)
    if (href) window.open(href, '_blank', 'noopener,noreferrer')
  }

  const onWheel = (e) => {
    cancel(e)
    const rect = el.getBoundingClientRect()
    if (e.ctrlKey || e.metaKey) {
      camera.zoomCamera(e.deltaY, e.deltaMode, { x: e.clientX - rect.left, y: e.clientY - rect.top }, rect.width, rect.height)
      return
    }
    const { z } = camera.getCamera()
    camera.panCamera(-e.deltaX / z, -e.deltaY / z)
  }

  const own = {
    pointerdown: onPointerDown,
    pointermove: onPointerMove,
    pointerup: onPointerEnd,
    pointercancel: onPointerEnd,
    click: onClick,
    wheel: onWheel,
  }
  const listeners = new Map()
  for (const type of SILENCED) listeners.set(type, silence)
  for (const type of CANCELLED) listeners.set(type, cancel)
  for (const [type, handler] of Object.entries(own)) listeners.set(type, handler)

  const options = { capture: true, passive: false }
  for (const [type, handler] of listeners) el.addEventListener(type, handler, options)
  return () => {
    for (const [type, handler] of listeners) el.removeEventListener(type, handler, options)
    pointers.clear()
  }
}
