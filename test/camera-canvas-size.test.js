// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'

// A 1440-wide window with the Em pane docked on the right: the canvas element is 1080 wide.
function dockedPane() {
  window.innerWidth = 1440
  window.innerHeight = 900
  const root = document.createElement('div')
  root.className = 'nce-root'
  root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1080, bottom: 900, width: 1080, height: 900, x: 0, y: 0 })
  document.body.appendChild(root)
  return root
}

describe('camera framing uses the canvas, not the window', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('the store reads the view from the canvas size by default', () => {
    dockedPane()
    useCanvasStore.getState().setCamera({ x: 0, y: 0, z: 0.5 })
    const view = useCanvasStore.getState().getViewport()
    // 1080 screen px at zoom 0.5 is 2160 page units, not the window's 2880.
    expect(view.w).toBeCloseTo(2160)
    expect(view.h).toBeCloseTo(1800)
  })

  it('the adapter page bounds and the store default agree', () => {
    dockedPane()
    useCanvasStore.getState().setCamera({ x: -100, y: -50, z: 1 })
    const adapter = createCanvasAdapter()
    const page = adapter.getViewportPageBounds()
    expect(page.x + page.w).toBeCloseTo(useCanvasStore.getState().getViewport().x + 1080)
  })

  it('without a canvas element it falls back to the window', () => {
    window.innerWidth = 1440
    useCanvasStore.getState().setCamera({ x: 0, y: 0, z: 1 })
    expect(useCanvasStore.getState().getViewport().w).toBeCloseTo(1440)
  })
})
