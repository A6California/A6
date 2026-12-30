// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store'
import { ShapeLayer } from './ShapeLayer.jsx'

const { built, rendered } = vi.hoisted(() => ({ built: [], rendered: [] }))

// A memoized note can skip its body even when the layer builds thousands of
// new wrapper elements. Count both sides of that boundary.
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal()
  return {
    ...runtime,
    jsxDEV(type, props, key, ...rest) {
      if (props.shape?.type === 'note' && key === props.shape.id) built.push(key)
      return runtime.jsxDEV(type, props, key, ...rest)
    },
  }
})
vi.mock('../shapes/NoteShape', () => ({
  NoteShape({ shape }) {
    rendered.push(shape.id)
    return null
  },
}))

function Board({ onShapePointerDown }) {
  const shapesMap = useCanvasStore(s => s.shapes)
  const selectedIds = useCanvasStore(s => s.selectedIds)
  return createElement(ShapeLayer, { shapes: Object.values(shapesMap), shapesMap, selectedIds, onShapePointerDown })
}

const store = useCanvasStore.getState
let root
let host

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  store().reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  built.length = 0
  rendered.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each([20, 200])('placing and editing one note leaves %i idle note elements and bodies at rest', count => {
  for (let i = 0; i < count; i++) store().addShape({ id: 'idle-' + i, type: 'note', x: 0, y: 0 })
  act(() => root.render(createElement(Board)))
  expect(new Set(built).size).toBe(count)
  expect(new Set(rendered).size).toBe(count)
  built.length = 0
  rendered.length = 0

  act(() => store().setCurrentTool('note'))
  act(() => store().addShape({ id: 'placed', type: 'note', x: 0, y: 0 }))
  act(() => store().setSelection(['placed']))
  act(() => store().setEditingId('placed'))
  act(() => store().updateShape('placed', { props: { content: 'Edited' } }))
  act(() => store().setEditingId(null))

  expect(new Set(built)).toEqual(new Set(['placed']))
  expect(new Set(rendered)).toEqual(new Set(['placed']))
  expect(host.querySelectorAll('.nce-shape')).toHaveLength(count + 1)
})

it('updates a resting child when its frame or the layer pointer handler changes', () => {
  store().addShape({ id: 'frame', type: 'frame', x: 0, y: 0, w: 300, h: 200 })
  store().addShape({ id: 'child', type: 'note', parentId: 'frame', x: 10, y: 10, w: 50, h: 50 })
  const first = vi.fn()
  const next = vi.fn()
  act(() => root.render(createElement(Board, { onShapePointerDown: first })))
  const child = host.querySelector('[data-id="child"]')
  expect(child.style.clipPath).toBe('inset(-10px -240px -140px -10px)')
  act(() => store().updateShape('frame', { w: 150 }))
  expect(child.style.clipPath).toBe('inset(-10px -90px -140px -10px)')

  act(() => root.render(createElement(Board, { onShapePointerDown: next })))
  act(() => child.dispatchEvent(new Event('pointerdown', { bubbles: true })))
  expect(first).not.toHaveBeenCalled()
  expect(next).toHaveBeenCalledOnce()
})
