/**
 * The canvas's own pointer code (useInteraction) in a bare page, so a test can
 * drag with the pointer: press, move, let go. Needs jsdom.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

const VIEW = { left: 0, top: 0, width: 1000, height: 800 }

function preparePage() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  if (typeof document.elementFromPoint !== 'function') document.elementFromPoint = () => null
}

function makeViewport() {
  const viewport = document.createElement('div')
  viewport.tabIndex = 0
  viewport.getBoundingClientRect = () => ({ ...VIEW, x: 0, y: 0, right: VIEW.width, bottom: VIEW.height })
  viewport.setPointerCapture = () => {}
  viewport.releasePointerCapture = () => {}
  document.body.appendChild(viewport)
  return viewport
}

/** Mount the pointer code. `useInteraction` is passed in, so a test may compare two versions of it. */
export function mountPointer(useInteraction) {
  preparePage()
  const viewport = makeViewport()
  const viewportRef = { current: viewport }
  const root = createRoot(document.createElement('div'))
  let handlers = null

  function Harness() {
    handlers = useInteraction({ viewportRef, onCursorChange() {} })
    return null
  }
  act(() => root.render(createElement(Harness)))

  const event = (at, keys) => ({
    button: 0, pointerId: 1, pointerType: 'mouse', pressure: 0,
    clientX: at.x, clientY: at.y,
    shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
    target: viewport, currentTarget: viewport,
    stopPropagation() {}, preventDefault() {},
    ...keys,
  })

  return {
    press: (at, keys) => act(() => handlers.onPointerDown(event(at, keys))),
    /** Press on one item by its id, whatever lies on top of it. */
    pressOn: (id, at, keys) => act(() => handlers.onLineBodyStart(id, event(at, keys))),
    move: (at, keys) => act(() => handlers.onPointerMove(event(at, keys))),
    release: (at, keys) => act(() => handlers.onPointerUp(event(at, keys))),
    drag(from, to, keys) {
      this.press(from, keys)
      this.move(to, keys)
      this.release(to, keys)
    },
    unmount() {
      act(() => root.unmount())
      viewport.remove()
    },
  }
}
