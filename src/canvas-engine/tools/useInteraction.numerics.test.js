/**
 * @vitest-environment jsdom
 *
 * Characterisation of the numeric contracts in useInteraction.js.
 *
 * Only `useInteraction` is exported. Helpers and constants stay private —
 * these tests drive the hook against the live store instead of exporting them.
 *
 * Unreachable without a source change (not imported, not observed here):
 *   HANDLE_HIT_RADIUS (line 59) — defined as 8, never referenced. Selection
 *   handles live in SelectionLayer (CORNER_RADIUS = 4), so the number cannot
 *   be reached through the hook. Do not export it to pin it.
 */
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import { useInteraction } from './useInteraction.js'

// CanvasRoot re-renders on store updates, which refreshes the hook's storeRef.
// The harness must do the same or currentTool / shapes stay frozen at mount.
globalThis.IS_REACT_ACT_ENVIRONMENT = true
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null
}
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
}

const VIEW = { left: 0, top: 0, width: 800, height: 600 }

function pointerEvent(viewport, overrides = {}) {
  return {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    pressure: 0,
    clientX: 0,
    clientY: 0,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    target: viewport,
    currentTarget: viewport,
    stopPropagation() {},
    preventDefault() {},
    ...overrides,
  }
}

function mountHook() {
  const viewport = document.createElement('div')
  viewport.tabIndex = 0
  viewport.getBoundingClientRect = () => ({
    x: VIEW.left,
    y: VIEW.top,
    left: VIEW.left,
    top: VIEW.top,
    right: VIEW.left + VIEW.width,
    bottom: VIEW.top + VIEW.height,
    width: VIEW.width,
    height: VIEW.height,
    toJSON() {},
  })
  viewport.setPointerCapture = () => {}
  viewport.releasePointerCapture = () => {}
  document.body.appendChild(viewport)

  const viewportRef = { current: viewport }
  const api = {
    viewport,
    handlers: null,
    unmount() {
      act(() => {
        root.unmount()
      })
      host.remove()
      viewport.remove()
    },
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  function Harness() {
    useCanvasStore()
    api.handlers = useInteraction({ viewportRef, onCursorChange() {} })
    return null
  }

  act(() => {
    root.render(createElement(Harness))
  })

  return api
}

function store() {
  return useCanvasStore.getState()
}

function addBox(partial) {
  let id
  act(() => {
    id = store().addShape({
      type: 'note',
      x: 0,
      y: 0,
      w: 80,
      h: 80,
      props: { content: '' },
      ...partial,
    })
  })
  return id
}

function setTool(tool) {
  act(() => {
    store().setCurrentTool(tool)
  })
}

function selectIds(ids) {
  act(() => {
    store().setSelection(ids)
  })
}

function onlyPrimitive() {
  const shapes = Object.values(store().shapes).filter((s) => s.type === 'primitive')
  expect(shapes).toHaveLength(1)
  return shapes[0]
}

describe('useInteraction numeric contracts', () => {
  let session

  beforeEach(() => {
    store().reset()
    history.clear()
    session = mountHook()
  })

  afterEach(() => {
    session?.unmount()
    session = null
    store().reset()
    history.clear()
    vi.restoreAllMocks()
  })

  it('exports only the hook — numeric helpers stay private', async () => {
    const mod = await import('./useInteraction.js')
    expect(Object.keys(mod)).toEqual(['useInteraction'])
    expect(mod.HANDLE_HIT_RADIUS).toBeUndefined()
    expect(mod.DOUBLE_CLICK_MS).toBeUndefined()
    expect(mod.ASPECT_LOCKED_GEOS).toBeUndefined()
    expect(mod.EDGE_PAN_INNER_PX).toBeUndefined()
    expect(mod.SNAP_X).toBeUndefined()
  })

  describe('ASPECT_LOCKED_GEOS (click-to-place size)', () => {
    /**
     * placeShape uses 120×120 for locked geos and 160×80 for the rest.
     * That is the only runtime way to read the private Set.
     */
    const locked = ['ellipse', 'triangle', 'diamond', 'hexagon', 'star', 'squircle']
    const free = ['rectangle', 'rectangle-round']

    it.each(locked)('places primitive-%s at 120×120', (geo) => {
      setTool(`primitive-${geo}`)
      act(() => {
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 200, clientY: 200 }))
      })
      const shape = onlyPrimitive()
      expect(shape.w).toBe(120)
      expect(shape.h).toBe(120)
      expect(shape.x).toBe(140)
      expect(shape.y).toBe(140)
      expect(shape.props.geo).toBe(geo)
    })

    it.each(free)('places primitive-%s at 160×80 (not aspect-locked)', (geo) => {
      setTool(`primitive-${geo}`)
      act(() => {
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 200, clientY: 200 }))
      })
      const shape = onlyPrimitive()
      expect(shape.w).toBe(160)
      expect(shape.h).toBe(80)
      expect(shape.x).toBe(120)
      expect(shape.y).toBe(160)
      expect(shape.props.geo).toBe(geo === 'rectangle-round' ? 'rectangle' : geo)
    })

    it('places primitive-pill at 160×48 with geo pill', () => {
      setTool('primitive-pill')
      act(() => {
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 200, clientY: 200 }))
      })
      const shape = onlyPrimitive()
      expect(shape.w).toBe(160)
      expect(shape.h).toBe(48)
      expect(shape.x).toBe(120)
      expect(shape.y).toBe(176)
      expect(shape.props.geo).toBe('pill')
    })

    it('places primitive-icon at 80×80 with the selected icon id', () => {
      act(() => {
        useCanvasStore.getState().setToolStyle('primitive', { icon: 'heart' })
      })
      setTool('primitive-icon')
      act(() => {
        session.handlers.onCanvasClick(pointerEvent(session.viewport, { clientX: 200, clientY: 200 }))
      })
      const shape = onlyPrimitive()
      expect(shape.w).toBe(80)
      expect(shape.h).toBe(80)
      expect(shape.x).toBe(160)
      expect(shape.y).toBe(160)
      expect(shape.props.geo).toBe('icon')
      expect(shape.props.icon).toBe('heart')
    })
  })

  describe('aspect lock on corner resize', () => {
    function resizeSe(id, from, to, shiftKey = false) {
      selectIds([id])
      act(() => {
        session.handlers.onResizeStart('se', pointerEvent(session.viewport, {
          clientX: from.x,
          clientY: from.y,
          shiftKey,
        }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, {
          clientX: to.x,
          clientY: to.y,
          shiftKey,
        }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, {
          clientX: to.x,
          clientY: to.y,
          shiftKey,
        }))
      })
      return store().shapes[id]
    }

    it('keeps an ellipse square when the cursor leaves the diagonal', () => {
      let id
      act(() => {
        id = store().addShape({
          type: 'primitive',
          x: 100,
          y: 100,
          w: 100,
          h: 100,
          props: { geo: 'ellipse' },
        })
      })
      const next = resizeSe(id, { x: 200, y: 200 }, { x: 260, y: 220 })
      expect(next.w).toBe(next.h)
      expect(next.w).toBe(140)
    })

    it('lets a rectangle resize freely unless Shift is held', () => {
      let id
      act(() => {
        id = store().addShape({
          type: 'primitive',
          x: 100,
          y: 100,
          w: 120,
          h: 80,
          props: { geo: 'rectangle' },
        })
      })
      const free = resizeSe(id, { x: 220, y: 180 }, { x: 280, y: 200 })
      expect(free.w).toBe(180)
      expect(free.h).toBe(100)

      act(() => {
        store().updateShape(id, { x: 100, y: 100, w: 120, h: 80 })
      })
      const locked = resizeSe(id, { x: 220, y: 180 }, { x: 280, y: 200 }, true)
      expect(locked.w / locked.h).toBeCloseTo(120 / 80, 8)
    })
  })

  describe('DOUBLE_CLICK_MS === 500', () => {
    it('enters edit on a second hit at 499ms, not at 500ms', () => {
      const id = addBox({ id: 'note-edit', x: 100, y: 100, w: 200, h: 100 })
      let now = 1_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().editingId).toBeNull()

      now += 499
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().editingId).toBe(id)
      expect(store().editingIntent?.isDoubleClick).toBe(true)

      act(() => {
        store().setEditingId(null)
      })
      now = 2_000_000
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      now += 500
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().editingId).toBeNull()
    })

    it('does not A6-301 zoom on empty dblclick inside 500ms of exiting edit', () => {
      const id = addBox({ id: 'note-zoom', x: 100, y: 100, w: 200, h: 100 })
      act(() => {
        store().setEditingId(id)
      })
      const zoom = vi.spyOn(store(), 'animatedZoomToNextDoubleTapStop')
      let now = 5_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 500, clientY: 400 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 500, clientY: 400 }))
      })
      expect(store().editingId).toBeNull()

      now += 499
      act(() => {
        session.handlers.onDoubleClick(pointerEvent(session.viewport, { clientX: 500, clientY: 400 }))
      })
      expect(zoom).not.toHaveBeenCalled()

      now += 2
      act(() => {
        session.handlers.onDoubleClick(pointerEvent(session.viewport, { clientX: 500, clientY: 400 }))
      })
      expect(zoom).toHaveBeenCalledTimes(1)
    })

    it('double-clicks a mindnode into edit with word-select intent', () => {
      const id = addBox({
        id: 'mind-dbl',
        type: 'mindnode',
        x: 100,
        y: 100,
        w: 200,
        h: 44,
        props: { content: 'alpha beta gamma' },
        meta: { mindmap: { mapId: 'm', parentId: null, order: 0, author: 'human' } },
      })
      let now = 3_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
      })
      expect(store().editingId).toBeNull()

      now += 499
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
      })
      expect(store().editingId).toBe(id)
      expect(store().editingIntent?.isDoubleClick).toBe(true)
    })

    it('clicks an already-selected mindnode into edit at the caret (not word-select)', () => {
      const id = addBox({
        id: 'mind-click',
        type: 'mindnode',
        x: 100,
        y: 100,
        w: 200,
        h: 44,
        props: { content: 'alpha beta gamma' },
        meta: { mindmap: { mapId: 'm', parentId: null, order: 0, author: 'human' } },
      })
      let now = 4_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
      })
      expect(store().selectedIds.has(id)).toBe(true)
      expect(store().editingId).toBeNull()

      now += 600
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 160, clientY: 122 }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 160, clientY: 122 }))
      })
      expect(store().editingId).toBe(id)
      expect(store().editingIntent?.isDoubleClick).toBe(false)
      expect(store().editingIntent?.clientX).toBe(160)
    })

    it('does not enter mindnode edit when the click becomes a drag', () => {
      const id = addBox({
        id: 'mind-drag',
        type: 'mindnode',
        x: 100,
        y: 100,
        w: 200,
        h: 44,
        props: { content: 'alpha beta gamma' },
        meta: { mindmap: { mapId: 'm', parentId: null, order: 0, author: 'human' } },
      })
      selectIds([id])

      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 150, clientY: 122 }))
      })
      act(() => {
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX: 190, clientY: 140 }))
      })
      act(() => {
        session.handlers.onPointerUp(pointerEvent(session.viewport, { clientX: 190, clientY: 140 }))
      })
      expect(store().editingId).toBeNull()
    })
  })

  describe('edge pan (inner 6px, speeds 0.22 / 0.32, max 24)', () => {
    function dragFromCenterTo(clientX, clientY) {
      addBox({ id: 'pan-me', x: 360, y: 260, w: 80, h: 80 })
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, { clientX: 400, clientY: 300 }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, { clientX, clientY }))
      })
      return store().camera
    }

    it('does not pan when the pointer is more than 6px inside the viewport', () => {
      const camera = dragFromCenterTo(20, 300)
      expect(camera.x).toBe(0)
      expect(camera.y).toBe(0)
    })

    it('pans at 0.22 in the inner 6px band', () => {
      const camera = dragFromCenterTo(3, 300)
      // (3 - 6) * 0.22, then negated so the camera follows the drag
      expect(camera.x).toBeCloseTo(0.66, 10)
      expect(camera.y).toBe(0)
    })

    it('pans at 0.32 once the pointer is outside the rect', () => {
      const camera = dragFromCenterTo(-10, 300)
      expect(camera.x).toBeCloseTo(3.2, 10)
    })

    it('clamps page-space pan to 24', () => {
      const camera = dragFromCenterTo(-1000, 300)
      expect(camera.x).toBe(24)
    })
  })

  describe('alignment snap axes (left / right / center, top / bottom / center)', () => {
    /**
     * SNAP_TOL is 8 / camera.z. At z=1 a 7px miss snaps; an 8px miss does not
     * (`Math.abs(delta) < 8`).
     */
    function horizontalDrag(movingId, start, endX) {
      selectIds([movingId])
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, {
          clientX: start.x,
          clientY: start.y,
        }))
      })
      act(() => {
        session.handlers.onPointerMove(pointerEvent(session.viewport, {
          clientX: endX,
          clientY: start.y,
        }))
      })
      act(() => {
        session.handlers.onPointerUp(pointerEvent(session.viewport, {
          clientX: endX,
          clientY: start.y,
        }))
      })
      return store().shapes[movingId]
    }

    function verticalDrag(movingId, start, endY) {
      selectIds([movingId])
      act(() => {
        session.handlers.onPointerDown(pointerEvent(session.viewport, {
          clientX: start.x,
          clientY: start.y,
        }))
      })
      act(() => {
        session.handlers.onPointerMove(pointerEvent(session.viewport, {
          clientX: start.x,
          clientY: endY,
        }))
      })
      act(() => {
        session.handlers.onPointerUp(pointerEvent(session.viewport, {
          clientX: start.x,
          clientY: endY,
        }))
      })
      return store().shapes[movingId]
    }

    beforeEach(() => {
      addBox({ id: 'static', type: 'note', x: 100, y: 100, w: 100, h: 100 })
    })

    function onlyMover(partial) {
      act(() => {
        for (const s of Object.values(store().shapes)) {
          if (s.id !== 'static') store().deleteShape(s.id)
        }
      })
      return addBox(partial)
    }

    it('snaps top at 7px, not at 8px', () => {
      // h=60 keeps the moving center 13px from the static center, so only
      // the top-edge candidate is inside the 8px tolerance.
      const close = onlyMover({ id: 'm-top-7', x: 300, y: 107, w: 80, h: 60 })
      expect(horizontalDrag(close, { x: 340, y: 137 }, 360).y).toBe(100)

      const far = onlyMover({ id: 'm-top-8', x: 300, y: 108, w: 80, h: 60 })
      expect(horizontalDrag(far, { x: 340, y: 138 }, 360).y).toBe(108)
    })

    it('snaps bottom, left, right, and both centers at a 4px miss', () => {
      const bottom = onlyMover({ id: 'm-bottom', x: 300, y: 124, w: 80, h: 80 })
      expect(horizontalDrag(bottom, { x: 340, y: 164 }, 350).y).toBe(120)

      const left = onlyMover({ id: 'm-left', x: 104, y: 300, w: 80, h: 80 })
      expect(verticalDrag(left, { x: 144, y: 340 }, 350).x).toBe(100)

      const right = onlyMover({ id: 'm-right', x: 124, y: 300, w: 80, h: 80 })
      expect(verticalDrag(right, { x: 164, y: 340 }, 350).x).toBe(120)

      const cx = onlyMover({ id: 'm-cx', x: 114, y: 300, w: 80, h: 80 })
      expect(verticalDrag(cx, { x: 154, y: 340 }, 350).x).toBe(110)

      const cy = onlyMover({ id: 'm-cy', x: 300, y: 114, w: 80, h: 80 })
      expect(horizontalDrag(cy, { x: 340, y: 154 }, 350).y).toBe(110)
    })
  })

  describe('image crop resize (A6-392)', () => {
    function addCroppedImage() {
      let id
      act(() => {
        id = store().addShape({
          type: 'image',
          x: 100,
          y: 100,
          w: 200,
          h: 200,
          props: {
            src: '',
            naturalW: 400,
            naturalH: 400,
            imageFillScale: 2,
            imagePanX: 50,
            imagePanY: 0,
          },
        })
      })
      return id
    }

    function resize(id, anchor, from, to, mods = {}) {
      selectIds([id])
      act(() => {
        session.handlers.onResizeStart(anchor, pointerEvent(session.viewport, {
          clientX: from.x,
          clientY: from.y,
          ...mods,
        }))
        session.handlers.onPointerMove(pointerEvent(session.viewport, {
          clientX: to.x,
          clientY: to.y,
          ...mods,
        }))
        session.handlers.onPointerUp(pointerEvent(session.viewport, {
          clientX: to.x,
          clientY: to.y,
          ...mods,
        }))
      })
      return store().shapes[id]
    }

    it('scales pan with the frame so the crop subject does not slide', () => {
      const id = addCroppedImage()
      const next = resize(id, 'se', { x: 300, y: 300 }, { x: 500, y: 500 })
      expect(next.w).toBe(400)
      expect(next.h).toBe(400)
      expect(next.props.imagePanX).toBeCloseTo(100, 5)
      expect(next.props.imagePanY).toBeCloseTo(0, 5)
      expect(next.props.imageFillScale).toBe(2)
    })

    it('Option+corner crop insets equally from the center', () => {
      const id = addCroppedImage()
      act(() => {
        const s = store().shapes[id]
        store().updateShape(id, { props: {
          ...s.props,
          imageWorldCX: 200,
          imageWorldCY: 200,
          imageWorldW: 400,
          imageWorldH: 400,
        } })
        store().setImageFramingShapeId(id)
      })
      const next = resize(id, 'se', { x: 300, y: 300 }, { x: 260, y: 260 }, { altKey: true })
      expect(next.w).toBe(120)
      expect(next.h).toBe(120)
      expect(next.x).toBe(140)
      expect(next.y).toBe(140)
    })

    it('Option-inset still works when only the live Alt flag is set', async () => {
      const { transientKeys } = await import('../utils/transientKeys.js')
      const id = addCroppedImage()
      act(() => {
        const s = store().shapes[id]
        store().updateShape(id, { props: {
          ...s.props,
          imageWorldCX: 200,
          imageWorldCY: 200,
          imageWorldW: 400,
          imageWorldH: 400,
        } })
        store().setImageFramingShapeId(id)
      })
      transientKeys.alt = true
      try {
        const next = resize(id, 'se', { x: 300, y: 300 }, { x: 260, y: 260 }, { altKey: false })
        expect(next.w).toBe(120)
        expect(next.h).toBe(120)
        expect(next.x + next.w / 2).toBe(200)
        expect(next.y + next.h / 2).toBe(200)
      } finally {
        transientKeys.alt = false
      }
    })

    it('double-click enters and exits crop', () => {
      const id = addCroppedImage()
      act(() => {
        session.handlers.onDoubleClick(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().imageFramingShapeId).toBe(id)
      expect(store().shapes[id].props.imageWorldW).toBeGreaterThan(1)
      act(() => {
        session.handlers.onDoubleClick(pointerEvent(session.viewport, { clientX: 150, clientY: 150 }))
      })
      expect(store().imageFramingShapeId).toBeNull()
    })
  })
})
