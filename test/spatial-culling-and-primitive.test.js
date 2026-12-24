// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  VIEWPORT_CULL_PAD,
  arrowIntersectsViewport,
  filterVisibleShapes,
  shapeIntersectsViewport,
} from '../src/canvas-engine/utils/viewportCull.js'
import { PrimitiveShape, primitiveSvgBox } from '../src/canvas-engine/shapes/PrimitiveShape.jsx'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { pillRadiusFor } from '../src/canvas-engine/utils/primitiveGeo.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function createRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 4294967296
  }
}

function bruteForceVisibleShapes(shapes, viewport, { pad = VIEWPORT_CULL_PAD, keepIds } = {}) {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds || [])
  return (shapes || []).filter((shape) => keep.has(shape.id) || shapeIntersectsViewport(shape, viewport, pad))
}

function buildMixedSpatialShapes(count = 600) {
  const rand = createRng(20261213)
  const shapes = []

  // Cell boundary & oversized & degenerate corner cases
  const fixed = [
    { id: 'bound-origin', x: 0, y: 0, w: 512, h: 512 },
    { id: 'bound-zero', x: 512, y: 512, w: 0, h: 0 },
    { id: 'bound-neg', x: -512, y: -512, w: 512, h: 512 },
    { id: 'bound-neg-edge', x: -513, y: -1, w: 1, h: 1 },
    { id: 'oversized-frame', x: -2400, y: -1800, w: 5600, h: 4200 },
    { id: 'oversized-wide', x: -5000, y: 300, w: 11000, h: 140 },
    { id: 'oversized-tall', x: 250, y: -4800, w: 140, h: 10500 },
    { id: 'neg-dims', x: 400, y: 400, w: -120, h: -60 },
    { id: 'nan-coord', x: Number.NaN, y: 120, w: 80, h: 80 },
    { id: 'far-neg', x: -12000, y: -9500, w: 200, h: 150 },
    { id: 'far-pos', x: 14000, y: 11000, w: 200, h: 150 },
  ]
  shapes.push(...fixed)

  while (shapes.length < count) {
    const idx = shapes.length
    const isLarge = idx % 37 === 0
    const x = Math.round((rand() - 0.5) * 20000)
    const y = Math.round((rand() - 0.5) * 16000)
    const w = isLarge ? Math.round(1800 + rand() * 3500) : Math.round(rand() * 480)
    const h = isLarge ? Math.round(1800 + rand() * 3500) : Math.round(rand() * 420)
    shapes.push({ id: `s-${idx}`, x, y, w, h, zIndex: idx })
  }

  // Deterministic Fisher-Yates shuffle to test non-spatial z-order preservation
  for (let i = shapes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = shapes[i]
    shapes[i] = shapes[j]
    shapes[j] = tmp
  }
  return shapes
}

function assertExactVisibleParity(shapes, viewport, opts) {
  const actual = filterVisibleShapes(shapes, viewport, opts)
  const expected = bruteForceVisibleShapes(shapes, viewport, opts)
  expect(actual).toEqual(expected)
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i += 1) {
    expect(actual[i]).toBe(expected[i])
  }
}

describe('spatial hash filterVisibleShapes parity', () => {
  it('matches linear filtering bit-for-bit across 600+ mixed, oversized, negative-coord, boundary, and keepIds cases', () => {
    const shapes = buildMixedSpatialShapes(640)
    const smallShapes = shapes.slice(0, 64)

    const viewports = [
      { x: 0, y: 0, w: 1280, h: 800 },
      { x: 512, y: 512, w: 1024, h: 768 },
      { x: -1000, y: -1000, w: 1200, h: 900 },
      { x: -12500, y: -10000, w: 1400, h: 1000 },
      { x: 13500, y: 10500, w: 1400, h: 1000 },
      { x: -50000, y: -50000, w: 100000, h: 100000 },
      { x: 999999, y: 999999, w: 800, h: 600 },
      { x: 250, y: 250, w: 10, h: 10 },
      { x: -512, y: -512, w: 0, h: 0 },
      null,
    ]

    const rand = createRng(9911)
    for (let i = 0; i < 24; i += 1) {
      viewports.push({
        x: Math.round((rand() - 0.5) * 18000),
        y: Math.round((rand() - 0.5) * 14000),
        w: Math.round(200 + rand() * 3200),
        h: Math.round(150 + rand() * 2400),
      })
    }

    const keepVariants = [
      undefined,
      [],
      new Set(),
      ['far-neg', 'far-pos', 'missing-id', 'bound-zero', 'far-neg'],
      new Set(['oversized-frame', 's-50', 's-300', 's-599']),
    ]

    for (const pad of [0, 480, 1200]) {
      for (const viewport of viewports) {
        for (const keepIds of keepVariants) {
          assertExactVisibleParity(smallShapes, viewport, { pad, keepIds })
          assertExactVisibleParity(shapes, viewport, { pad, keepIds })
        }
      }
    }
  })

  it('invalidates cleanly for new shape arrays and handles repeated queries on a cached array', () => {
    const shapes = buildMixedSpatialShapes(220)
    const vp = { x: 13500, y: 10500, w: 1000, h: 800 }
    for (let step = 0; step < 30; step += 1) {
      assertExactVisibleParity(shapes, { ...vp, x: vp.x + step * 35 }, { pad: 480, keepIds: new Set(['far-neg']) })
    }

    const moved = shapes.map((s) => (s.id === 'far-neg' ? { ...s, x: 13800, y: 10700 } : s))
    assertExactVisibleParity(moved, vp, { pad: 0 })
    expect(filterVisibleShapes(moved, vp, { pad: 0 }).some((s) => s.id === 'far-neg')).toBe(true)

    expect(arrowIntersectsViewport({ id: 'a', x: 10, y: 10, props: { endX: 40, endY: 40 } }, { x: 0, y: 0, w: 200, h: 200 })).toBe(true)
  })
})

describe('PrimitiveShape geometry rendering and label editing', () => {
  let host
  let root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      useCanvasStore.getState().reset()
      history.clear()
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })

  function renderShape(shape, extraProps = {}) {
    act(() => {
      root.render(React.createElement(PrimitiveShape, { shape, ...extraProps }))
    })
    return host
  }

  function makeShape(geo, propOverrides = {}, shapeOverrides = {}) {
    return {
      id: `prim-${geo}`,
      type: 'primitive',
      x: 100,
      y: 100,
      w: 160,
      h: 100,
      ...shapeOverrides,
      props: {
        geo,
        fill: '#6E9AC9',
        stroke: '#1E293B',
        strokeWidth: 2,
        label: '',
        ...propOverrides,
      },
    }
  }

  it('keeps primitiveSvgBox contract intact', () => {
    expect(primitiveSvgBox(160, 100, 2, 12)).toEqual({
      svgW: 160,
      svgH: 100,
      sw: 2,
      innerW: 158,
      innerH: 98,
      rx: 12,
      ry: 12,
    })
  })

  it('renders every primitive geometry with expected SVG/DOM structure', () => {
    // rectangle
    renderShape(makeShape('rectangle', { borderRadius: 0, label: 'Rect' }))
    let rect = host.querySelector('svg rect')
    expect(rect).not.toBeNull()
    expect(rect.getAttribute('rx')).toBe('0')
    expect(rect.getAttribute('ry')).toBe('0')
    expect(host.querySelector('.nce-primitive__label')?.textContent).toBe('Rect')

    // rectangle-round (normalized as rectangle + borderRadius: 12, and direct geo fallback)
    renderShape(makeShape('rectangle', { borderRadius: 12 }, { id: 'prim-rectangle-round' }))
    rect = host.querySelector('svg rect')
    expect(rect).not.toBeNull()
    expect(rect.getAttribute('rx')).toBe('12')
    expect(rect.getAttribute('ry')).toBe('12')
    renderShape(makeShape('rectangle-round', { borderRadius: 12 }, { id: 'prim-rectangle-round-raw' }))
    rect = host.querySelector('svg rect')
    expect(rect).not.toBeNull()
    expect(rect.getAttribute('rx')).toBe('12')

    // pill
    renderShape(makeShape('pill', { borderRadius: 0 }, { w: 160, h: 48 }))
    rect = host.querySelector('svg rect')
    expect(rect).not.toBeNull()
    expect(Number(rect.getAttribute('rx'))).toBeCloseTo(pillRadiusFor(160, 48, 2), 4)

    // squircle
    renderShape(makeShape('squircle', { borderRadius: 0 }))
    const squirclePathEl = host.querySelector('svg path')
    expect(squirclePathEl).not.toBeNull()
    expect(squirclePathEl.getAttribute('d')).toContain(' c ')
    expect(squirclePathEl.getAttribute('stroke-linejoin')).toBe('round')

    // ellipse and circle
    for (const geo of ['ellipse', 'circle']) {
      renderShape(makeShape(geo))
      const ellipse = host.querySelector('svg ellipse')
      expect(ellipse).not.toBeNull()
      expect(ellipse.getAttribute('cx')).toBe('80')
      expect(ellipse.getAttribute('cy')).toBe('50')
      expect(ellipse.getAttribute('rx')).toBe('79')
      expect(ellipse.getAttribute('ry')).toBe('49')
    }

    // triangle (also pushes label paddingTop down by h * 0.36)
    renderShape(makeShape('triangle', { label: 'Tri' }))
    const tri = host.querySelector('svg polygon')
    expect(tri).not.toBeNull()
    expect(tri.getAttribute('points')).toBe('80,1 159,99 1,99')
    expect(host.querySelector('.nce-primitive__label-layer').style.paddingTop).toBe('36px')

    // trapezoid
    renderShape(makeShape('trapezoid', { taper: 0.5 }))
    const trap = host.querySelector('svg polygon')
    expect(trap).not.toBeNull()
    expect(trap.getAttribute('stroke-linejoin')).toBe('round')

    // diamond, hexagon, star
    for (const geo of ['diamond', 'hexagon', 'star']) {
      renderShape(makeShape(geo))
      const poly = host.querySelector('svg polygon')
      expect(poly).not.toBeNull()
      expect(poly.getAttribute('points').split(' ').length).toBeGreaterThanOrEqual(4)
    }

    // line: unselected (1 line) and selected (selection halo + stroke = 2 lines)
    renderShape(makeShape('line', { stroke: '#2A2928' }), { selected: false })
    expect(host.querySelectorAll('svg line').length).toBe(1)
    renderShape(makeShape('line', { stroke: '#2A2928' }), { selected: true })
    expect(host.querySelectorAll('svg line').length).toBe(2)

    // icon primitive + labelIcon badge + sketch filter
    renderShape(makeShape('icon', { icon: 'star', fill: 'none', stroke: '#112233' }, { w: 80, h: 80 }))
    expect(host.querySelector('.nce-primitive--icon')).not.toBeNull()
    expect(host.querySelector('.nce-primitive__icon svg')).not.toBeNull()

    renderShape(makeShape('rectangle', { sketch: true, labelIcon: 'lightbulb', label: 'Idea' }))
    expect(host.querySelector('svg filter')).not.toBeNull()
    expect(host.querySelector('svg g[filter]')).not.toBeNull()
    expect(host.querySelector('.nce-primitive__label-icon')).not.toBeNull()
  })

  it('edits and commits primitive labels on Enter, Escape, blur, and hit-surface double-click', () => {
    const shape = makeShape('ellipse', { label: 'Initial' }, { id: 'edit-circle', w: 120, h: 120 })
    act(() => {
      useCanvasStore.getState().addShape(shape)
    })

    // Double-click hit surface selects and sets editingId
    renderShape(useCanvasStore.getState().shapes[shape.id], { isEditing: false })
    const hit = host.querySelector('.nce-primitive__hit-surface')
    expect(hit).not.toBeNull()
    act(() => {
      hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect([...useCanvasStore.getState().selectedIds]).toEqual([shape.id])
    expect(useCanvasStore.getState().editingId).toBe(shape.id)

    // Enter editing mode, change value, press Enter -> commits trimmed label & calls onStopEdit
    const onStopEdit = vi.fn()
    renderShape(useCanvasStore.getState().shapes[shape.id], { isEditing: true, onStopEdit })
    const input = host.querySelector('[data-testid="primitive-label-input"]')
    expect(input).not.toBeNull()
    expect(input.getAttribute('data-font-size')).toBeTruthy()
    expect(document.activeElement).toBe(input)

    const setNativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    act(() => {
      setNativeValue.call(input, '  Updated Label  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(useCanvasStore.getState().shapes[shape.id].props.label).toBe('Updated Label')
    expect(onStopEdit).toHaveBeenCalledTimes(1)

    // Escape also commits edited draft
    const onStopEscape = vi.fn()
    renderShape(useCanvasStore.getState().shapes[shape.id], { isEditing: true, onStopEdit: onStopEscape })
    const input2 = host.querySelector('[data-testid="primitive-label-input"]')
    act(() => {
      setNativeValue.call(input2, 'Second Pass')
      input2.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(useCanvasStore.getState().shapes[shape.id].props.label).toBe('Second Pass')
    expect(onStopEscape).toHaveBeenCalledTimes(1)

    // Blur commits edited draft as well (toggle editing off then back on so focus is freshly attached)
    renderShape(useCanvasStore.getState().shapes[shape.id], { isEditing: false })
    const onStopBlur = vi.fn()
    renderShape(useCanvasStore.getState().shapes[shape.id], { isEditing: true, onStopEdit: onStopBlur })
    const input3 = host.querySelector('[data-testid="primitive-label-input"]')
    expect(document.activeElement).toBe(input3)
    act(() => {
      setNativeValue.call(input3, 'Blur Committed')
      input3.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input3.blur()
    })
    expect(useCanvasStore.getState().shapes[shape.id].props.label).toBe('Blur Committed')
    expect(onStopBlur).toHaveBeenCalledTimes(1)
  })
})
