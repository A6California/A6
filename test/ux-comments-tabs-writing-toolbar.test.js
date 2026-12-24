// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import * as placement from '../src/canvas-engine/comments/commentPinCardPlacement.js'
import { CommentPinsLayer } from '../src/canvas-engine/comments/CommentPinsLayer.jsx'
import { CommentPinCard } from '../src/canvas-engine/comments/CommentPinCard.jsx'
import { useCommentPins } from '../src/canvas-engine/comments/commentPinsStore.js'
import * as portalMod from '../src/canvas-engine/shapes/WritingToolbarPortal.jsx'
import { TextFormatToolbar } from '../src/canvas-engine/shapes/toolbar/TextFormatToolbar.jsx'
import { NativePageTabBar } from '../src/canvas-engine/rendering/NativePageTabBar.jsx'

function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  return {
    host,
    rerender(next) {
      act(() => {
        root.render(next)
      })
    },
    unmount() {
      act(() => root.unmount())
      host.remove()
    },
  }
}

function createFakeResizeObserver() {
  const instances = []
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb
      this.targets = new Set()
      this.disconnected = false
      instances.push(this)
    }

    observe(target) {
      this.targets.add(target)
    }

    unobserve(target) {
      this.targets.delete(target)
    }

    disconnect() {
      this.disconnected = true
      this.targets.clear()
    }

    trigger(target) {
      const list = target ? [target] : [...this.targets]
      this.cb(list.map((t) => ({ target: t, contentRect: { width: t.clientWidth || 0, height: t.clientHeight || 0 } })), this)
    }
  }
  return { FakeResizeObserver, instances }
}

function makeRect({ left = 0, top = 0, width = 0, height = 0 }) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() { return this },
  }
}

describe('Wave 6 Cluster 17 regressions (UX-46, UX-47, UX-45)', () => {
  let savedReactActEnv
  let savedResizeObserver
  let savedFetch
  let cleanups = []

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    savedResizeObserver = globalThis.ResizeObserver
    savedFetch = globalThis.fetch
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ pins: [], messages: [], status: 'ready', muse: 'ready' }),
    }))
    useCanvasStore.getState().reset()
    useCommentPins.setState({
      board: null,
      pins: [],
      loaded: false,
      activePinId: null,
      activeSurface: null,
      showResolved: false,
      composer: null,
      pendingSend: null,
    })
  })

  afterEach(() => {
    for (const fn of cleanups.splice(0)) fn()
    globalThis.ResizeObserver = savedResizeObserver
    globalThis.fetch = savedFetch
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
    vi.restoreAllMocks()
  })

  // ── UX-46a ──────────────────────────────────────────────────────────────────
  it('UX-46a: placeCommentComposer defaults right, flips left near right edge, and clamps inside viewport', () => {
    expect(typeof placement.placeCommentComposer).toBe('function')

    const normal = placement.placeCommentComposer({
      pinLeft: 200,
      pinTop: 200,
      viewportW: 1200,
      viewportH: 800,
      composerW: 298,
      composerH: 140,
    })
    expect(normal.left).toBeGreaterThan(200)
    expect(normal.top).toBe(172)

    const nearRight = placement.placeCommentComposer({
      pinLeft: 1120,
      pinTop: 200,
      viewportW: 1200,
      viewportH: 800,
      composerW: 298,
      composerH: 140,
    })
    expect(nearRight.left + 298 + 12).toBeLessThanOrEqual(1200)
    expect(nearRight.left).toBeLessThan(1120)

    const nearBottom = placement.placeCommentComposer({
      pinLeft: 200,
      pinTop: 760,
      viewportW: 1200,
      viewportH: 800,
      composerW: 298,
      composerH: 140,
    })
    expect(nearBottom.top + 140 + 12).toBeLessThanOrEqual(800)

    const nearTopLeft = placement.placeCommentComposer({
      pinLeft: -40,
      pinTop: -20,
      viewportW: 1200,
      viewportH: 800,
      composerW: 298,
      composerH: 140,
    })
    expect(nearTopLeft.left).toBeGreaterThanOrEqual(12)
    expect(nearTopLeft.top).toBeGreaterThanOrEqual(12)
  })

  // ── UX-46b ──────────────────────────────────────────────────────────────────
  it('UX-46b: CommentComposer stays clamped inside viewport bounds with zero left margin offset', () => {
    useCommentPins.setState({
      board: 'b1',
      pins: [],
      composer: { x: 760, y: 560, shapeId: null, dx: 0, dy: 0, pageId: 'p1', label: 'Edge' },
      activePinId: null,
      activeSurface: null,
    })

    const mounted = mount(createElement(CommentPinsLayer, {
      boardId: 'b1',
      camera: { x: 0, y: 0, z: 1 },
      shapesMap: {},
      currentPageId: 'p1',
      viewportW: 800,
      viewportH: 600,
    }))
    cleanups.push(mounted.unmount)

    const form = mounted.host.querySelector('[data-testid="comment-composer"]')
    expect(form).not.toBeNull()
    const left = parseFloat(form.style.left)
    const top = parseFloat(form.style.top)
    expect(left).toBeGreaterThanOrEqual(12)
    expect(top).toBeGreaterThanOrEqual(12)
    expect(left + 298).toBeLessThanOrEqual(800)
    expect(top + 140).toBeLessThanOrEqual(600)
    expect(form.style.marginLeft).toBe('0px')
  })

  // ── UX-46c ──────────────────────────────────────────────────────────────────
  it('UX-46c: CommentPinCard includes live resized and measured cardH in its vertical clamp', () => {
    const ro = createFakeResizeObserver()
    globalThis.ResizeObserver = ro.FakeResizeObserver

    const pin = { id: 'pin-edge', x: 200, y: 550, text: 'Tall comment', resolved: false }
    const mounted = mount(createElement(CommentPinCard, {
      boardId: 'b1',
      pin,
      pinNumber: 1,
      position: { x: 200, y: 550 },
      camera: { x: 0, y: 0, z: 1 },
      viewportW: 1000,
      viewportH: 600,
      shapesMap: {},
    }))
    cleanups.push(mounted.unmount)

    const card = mounted.host.querySelector('[data-testid="comment-card"]')
    const grip = mounted.host.querySelector('[data-testid="comment-card-resize"]')
    expect(card).not.toBeNull()
    expect(grip).not.toBeNull()

    // Simulate dragging the resize handle downward so size.h grows well past 300.
    act(() => {
      grip.dispatchEvent(new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 500,
        clientY: 400,
      }))
      window.dispatchEvent(new MouseEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        clientX: 580,
        clientY: 740,
      }))
      window.dispatchEvent(new MouseEvent('pointerup', {
        bubbles: true,
        cancelable: true,
      }))
    })

    // Must shift higher than static 600 - 300 - 12 = 288.
    expect(parseFloat(card.style.top)).toBeLessThan(600 - 300 - 12)

    // Also test live measured offsetHeight via ResizeObserver.
    Object.defineProperty(card, 'offsetHeight', { configurable: true, get: () => 480 })
    Object.defineProperty(card, 'offsetWidth', { configurable: true, get: () => 340 })
    act(() => {
      for (const inst of ro.instances) {
        if (inst.targets.has(card)) inst.trigger(card)
      }
    })
    expect(parseFloat(card.style.top)).toBeLessThanOrEqual(600 - 480 - 12)
  })

  // ── UX-47a ──────────────────────────────────────────────────────────────────
  it('UX-47a: WritingToolbarPortal re-clamps on container ResizeObserver and window resize', () => {
    const ro = createFakeResizeObserver()
    globalThis.ResizeObserver = ro.FakeResizeObserver

    const container = document.createElement('div')
    let cw = 1200
    let ch = 800
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => cw })
    Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => ch })
    const toolbarRoot = document.createElement('div')
    container.appendChild(toolbarRoot)
    document.body.appendChild(container)
    cleanups.push(() => container.remove())

    const mounted = mount(createElement(portalMod.WritingToolbarPortal, {
      toolbarRoot,
      idealLeft: 900,
      idealTop: 100,
      shapeScreenTop: 120,
      shapeScreenBottom: 200,
    }, createElement('div', null, 'bar')))
    cleanups.push(mounted.unmount)

    const wrap = toolbarRoot.querySelector('[data-testid="nce-writing-toolbar"]')
    expect(wrap).not.toBeNull()
    expect(parseFloat(wrap.style.left)).toBe(900)
    expect(ro.instances.some((inst) => inst.targets.has(container))).toBe(true)

    cw = 700
    act(() => {
      for (const inst of ro.instances) {
        if (inst.targets.has(container)) inst.trigger(container)
      }
    })
    expect(parseFloat(wrap.style.left)).toBeLessThanOrEqual(700 - 8 - 140)

    cw = 600
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(parseFloat(wrap.style.left)).toBeLessThanOrEqual(600 - 8 - 140)
  })

  // ── UX-47b ──────────────────────────────────────────────────────────────────
  it('UX-47b: computeDropdownClamp and DOM clamp keep .nce-rtb__dropdown inside viewport bounds', () => {
    expect(typeof portalMod.computeDropdownClamp).toBe('function')

    const vp = makeRect({ left: 0, top: 0, width: 800, height: 600 })
    const rightOverflow = portalMod.computeDropdownClamp(
      makeRect({ left: 680, top: 150, width: 200, height: 120 }),
      makeRect({ left: 550, top: 100, width: 240, height: 40 }),
      vp,
    )
    expect(rightOverflow.dx).toBeLessThan(0)
    expect(680 + 200 + rightOverflow.dx).toBeLessThanOrEqual(800 - 8)

    const leftOverflow = portalMod.computeDropdownClamp(
      makeRect({ left: -20, top: 150, width: 200, height: 120 }),
      makeRect({ left: 10, top: 100, width: 240, height: 40 }),
      vp,
    )
    expect(leftOverflow.dx).toBeGreaterThan(0)
    expect(-20 + leftOverflow.dx).toBeGreaterThanOrEqual(8)

    const bottomFlip = portalMod.computeDropdownClamp(
      makeRect({ left: 300, top: 530, width: 180, height: 180 }),
      makeRect({ left: 260, top: 480, width: 240, height: 40 }),
      vp,
    )
    expect(bottomFlip.flipAbove).toBe(true)

    const shortVp = portalMod.computeDropdownClamp(
      makeRect({ left: 200, top: 140, width: 180, height: 400 }),
      makeRect({ left: 180, top: 90, width: 240, height: 40 }),
      makeRect({ left: 0, top: 0, width: 800, height: 240 }),
    )
    expect(shortVp.maxHeight).toBeGreaterThanOrEqual(80)
    expect(shortVp.maxHeight).toBeLessThan(400)

    // DOM clamp check
    const container = document.createElement('div')
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => 600 })
    container.getBoundingClientRect = () => makeRect({ left: 0, top: 0, width: 800, height: 600 })
    const toolbarRoot = document.createElement('div')
    container.appendChild(toolbarRoot)
    document.body.appendChild(container)
    cleanups.push(() => container.remove())

    const mounted = mount(createElement(portalMod.WritingToolbarPortal, {
      toolbarRoot,
      idealLeft: 700,
      idealTop: 520,
      shapeScreenTop: 540,
      shapeScreenBottom: 590,
    }, createElement('div', { className: 'nce-rich-text-toolbar' },
      createElement('div', { className: 'nce-rtb__dropdown', role: 'menu' }, 'menu'))))
    cleanups.push(mounted.unmount)

    const wrap = toolbarRoot.querySelector('[data-testid="nce-writing-toolbar"]')
    const dropdown = toolbarRoot.querySelector('.nce-rtb__dropdown')
    wrap.getBoundingClientRect = () => makeRect({ left: 560, top: 520, width: 220, height: 40 })
    dropdown.getBoundingClientRect = () => makeRect({ left: 660, top: 568, width: 200, height: 180 })

    // Trigger resize re-clamp after setting rects.
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })

    expect(dropdown.style.transform).toMatch(/^translate\(-\d+px, 0px\)$/)
    expect(dropdown.style.top).toBe('auto')
    expect(dropdown.style.bottom).toBe('calc(100% + var(--space-2))')
  })

  // ── UX-47c ──────────────────────────────────────────────────────────────────
  it('UX-47c: Escape closes an open .nce-rtb__dropdown without clearing canvas selection', () => {
    const store = useCanvasStore.getState()
    const shape = {
      id: 'n1',
      type: 'note',
      x: 100,
      y: 100,
      w: 220,
      h: 120,
      props: { content: 'Hello', fontFamily: 'sans', fontSize: 18, color: '#F5CA49' },
    }
    store.addShape(shape)
    store.setSelection(['n1'])

    const container = document.createElement('div')
    Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => 1000 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => 700 })
    const toolbarRoot = document.createElement('div')
    container.appendChild(toolbarRoot)
    document.body.appendChild(container)
    cleanups.push(() => container.remove())

    const mounted = mount(createElement(portalMod.WritingToolbarPortal, {
      toolbarRoot,
      idealLeft: 300,
      idealTop: 100,
      shapeScreenTop: 140,
      shapeScreenBottom: 260,
    }, createElement(TextFormatToolbar, { shapeId: 'n1', shape: store.shapes.n1, isInline: true })))
    cleanups.push(mounted.unmount)

    const fontBtn = toolbarRoot.querySelector('button[title="Font family"]')
    expect(fontBtn).not.toBeNull()
    act(() => fontBtn.click())
    expect(toolbarRoot.querySelector('.nce-rtb__dropdown')).not.toBeNull()

    const canvasEscapeSpy = vi.fn()
    window.addEventListener('keydown', canvasEscapeSpy, true)
    cleanups.push(() => window.removeEventListener('keydown', canvasEscapeSpy, true))

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })

    expect(toolbarRoot.querySelector('.nce-rtb__dropdown')).toBeNull()
    expect(canvasEscapeSpy).not.toHaveBeenCalled()
    expect([...useCanvasStore.getState().selectedIds]).toEqual(['n1'])
  })

  // ── UX-45a ──────────────────────────────────────────────────────────────────
  it('UX-45a: NativePageTabBar passes clicks through empty space and allows double-click rename', () => {
    const store = useCanvasStore.getState()
    store.addPage('Page 2')

    const mounted = mount(createElement(NativePageTabBar))
    cleanups.push(mounted.unmount)

    const bar = mounted.host.querySelector('.nce-page-tabs')
    const strip = mounted.host.querySelector('.nce-page-tabs__strip')
    const name = mounted.host.querySelector('.nce-page-tab__name')
    expect(bar).not.toBeNull()
    expect(bar.style.pointerEvents).toBe('none')
    expect(strip.style.pointerEvents).toBe('auto')
    expect(name.style.pointerEvents).toBe('auto')

    act(() => {
      name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    const input = mounted.host.querySelector('.nce-page-tab__input')
    expect(input).not.toBeNull()

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'Roadmap')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    const pages = Object.values(useCanvasStore.getState().pages).sort((a, b) => a.index - b.index)
    expect(pages[0].name).toBe('Roadmap')
  })

  // ── UX-45b ──────────────────────────────────────────────────────────────────
  it('UX-45b: NativePageTabBar closes menu on Escape, restores focus to chevron, and stops canvas Escape', () => {
    const store = useCanvasStore.getState()
    store.addPage('Page 2')

    const mounted = mount(createElement(NativePageTabBar))
    cleanups.push(mounted.unmount)

    const chevron = mounted.host.querySelector('.nce-page-tab__chevron')
    expect(chevron).not.toBeNull()
    act(() => chevron.click())

    const menu = document.body.querySelector('.nce-page-tab__menu')
    expect(menu).not.toBeNull()
    expect(chevron.getAttribute('aria-expanded')).toBe('true')

    const renameBtn = menu.querySelector('.nce-page-tab__menu-item')
    expect(renameBtn).not.toBeNull()
    renameBtn.focus()

    const canvasEscapeSpy = vi.fn()
    window.addEventListener('keydown', canvasEscapeSpy, true)
    cleanups.push(() => window.removeEventListener('keydown', canvasEscapeSpy, true))

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })

    expect(document.body.querySelector('.nce-page-tab__menu')).toBeNull()
    expect(chevron.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(chevron)
    expect(canvasEscapeSpy).not.toHaveBeenCalled()
  })
})
