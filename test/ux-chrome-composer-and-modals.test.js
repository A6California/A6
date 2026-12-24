// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Profiler, act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pdfMocks = vi.hoisted(() => ({
  render: vi.fn(),
  upload: vi.fn(),
  blobToDataUrl: vi.fn(),
}))

vi.mock('../src/utils/pdfToImages.js', () => ({
  MAX_PAGES: 30,
  MAX_FILE_SIZE_BYTES: 50 * 1024 * 1024,
  pdfFileToImageBlobs: pdfMocks.render,
}))
vi.mock('../src/utils/imageCompression.js', () => ({
  blobToDataUrl: pdfMocks.blobToDataUrl,
}))
vi.mock('../src/canvas-engine/utils/imageUpload.js', () => ({
  uploadAndSwapImageSrc: pdfMocks.upload,
}))

import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useMcpApproval } from '../src/services/mcpApproval.js'
import { useNotesPane } from '../src/services/notesPane.js'
import { McpApprovalCard } from '../src/components/McpApprovalCard.jsx'
import { EmSelectionHint } from '../src/components/EmSelectionHint.jsx'
import { EmComposer } from '../src/components/EmComposer.jsx'
import { CoreIdeaImportModal } from '../src/canvas-engine/rendering/CoreIdeaImportModal.jsx'
import { runPdfImportToNativeCanvas } from '../src/utils/pdfImportNative.js'
import { BoardPicture, boardPictureSvg, pictureCrop } from '../src/components/BoardPicture.jsx'
import { WindowDragHoles } from '../src/components/WindowDragHoles.jsx'
import { useMenuPlacement } from '../src/canvas-engine/rendering/useMenuPlacement.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const originalUserAgent = navigator.userAgent
const originalInnerWidth = window.innerWidth
const originalInnerHeight = window.innerHeight
const originalRaf = window.requestAnimationFrame
const originalCancelRaf = window.cancelAnimationFrame

function makeRect({ left = 0, top = 0, width = 0, height = 0 }) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() { return this },
  }
}

function setElementRect(el, rect) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => makeRect(rect),
  })
}

async function flushFrames() {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolveFrame) => setTimeout(resolveFrame, 0))
    await Promise.resolve()
  })
}

function fireValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function mount(element, container = document.createElement('div')) {
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return {
    container,
    root,
    rerender(next) {
      act(() => { root.render(next) })
    },
    unmount() {
      act(() => { root.unmount() })
      container.remove()
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  useCanvasStore.getState().reset()
  history.clear()
  useMcpApproval.setState({ approval: null })
  useNotesPane.setState({ open: false, side: 'right', focus: false, target: 'journal', board: null })
  pdfMocks.render.mockReset()
  pdfMocks.upload.mockReset()
  pdfMocks.upload.mockResolvedValue(undefined)
  pdfMocks.blobToDataUrl.mockReset()
  pdfMocks.blobToDataUrl.mockResolvedValue('data:image/jpeg;base64,ZmFrZQ==')
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})

afterEach(() => {
  document.body.innerHTML = ''
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight })
  window.requestAnimationFrame = originalRaf
  window.cancelAnimationFrame = originalCancelRaf
})

describe('UX-68: McpApprovalCard centering and stacking', () => {
  it('centers over visible .nce-view, clamps narrow panes, tracks side switches, and falls back to .canvas-view', () => {
    const canvasView = document.createElement('div')
    canvasView.className = 'canvas-view'
    setElementRect(canvasView, { left: 0, top: 0, width: 1280, height: 800 })
    const nceView = document.createElement('div')
    nceView.className = 'nce-view'
    setElementRect(nceView, { left: 420, top: 0, width: 500, height: 800 })
    canvasView.appendChild(nceView)
    document.body.appendChild(canvasView)

    useNotesPane.setState({ open: true, side: 'left', focus: false })
    useMcpApproval.setState({
      approval: {
        approvalId: 'a1',
        surfaceId: 'home',
        agent: 'Planner',
        actions: [{ op: 'delete', count: 3 }],
      },
    })

    const view = mount(createElement(McpApprovalCard, { surfaceId: 'home' }))
    const card = view.container.querySelector('[data-testid="mcp-approval"]')
    expect(card).not.toBeNull()
    expect(card.style.left).toBe('670px')
    expect(card.style.maxWidth).toBe('360px')

    // Narrow canvas region clamps maxWidth so card never overlaps docked panes.
    setElementRect(nceView, { left: 420, top: 0, width: 260, height: 800 })
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(card.style.left).toBe('550px')
    expect(card.style.maxWidth).toBe('236px')

    // Switching Notes to the right side updates the horizontal center.
    setElementRect(nceView, { left: 0, top: 0, width: 860, height: 800 })
    act(() => { useNotesPane.setState({ side: 'right' }) })
    expect(card.style.left).toBe('430px')

    // Hidden .nce-view (Notes focus mode) falls back to .canvas-view center.
    setElementRect(nceView, { left: 0, top: 0, width: 0, height: 0 })
    act(() => { useNotesPane.setState({ focus: true }) })
    expect(card.style.left).toBe('640px')
    view.unmount()
  })

  it('uses position: fixed and z-index cleanly above .a6-notices (80)', () => {
    const css = readFileSync(resolve('src/components/mcp-approval.css'), 'utf8')
    const appCss = readFileSync(resolve('src/App.css'), 'utf8')
    const noticesZ = Number(appCss.match(/\.a6-notices\s*\{[^}]*z-index:\s*(\d+)/s)?.[1])
    const cardZ = Number(css.match(/\.mcp-approval\s*\{[^}]*z-index:\s*(\d+)/s)?.[1])
    expect(css).toMatch(/\.mcp-approval\s*\{[^}]*position:\s*fixed/s)
    expect(cardZ).toBeGreaterThan(noticesZ)
  })
})

describe('UX-63: EmSelectionHint reactive primitive selector', () => {
  it('updates live when selected note content, doc title, or primitive label changes, and ignores unrelated updates', () => {
    const store = useCanvasStore.getState()
    const noteId = store.addShape({ id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { content: 'Before' } })
    const otherId = store.addShape({ id: 'n2', type: 'note', x: 300, y: 0, w: 200, h: 120, props: { content: 'Other' } })
    store.setSelection([noteId])

    const onRender = vi.fn()
    const view = mount(
      createElement(Profiler, { id: 'hint', onRender }, createElement(EmSelectionHint)),
    )
    const hint = () => view.container.querySelector('[data-testid="em-selection-hint"]')?.textContent || ''
    expect(hint()).toContain('note: Before')

    act(() => { useCanvasStore.getState().updateShape(noteId, { props: { content: 'After edit' } }) })
    expect(hint()).toContain('note: After edit')

    const rendersAfterEdit = onRender.mock.calls.length
    act(() => {
      useCanvasStore.getState().setCamera({ x: 50, y: 80, z: 1.5 })
      useCanvasStore.getState().updateShape(noteId, { x: 250, y: 300 })
      useCanvasStore.getState().updateShape(otherId, { props: { content: 'Unrelated change' } })
    })
    expect(onRender.mock.calls.length).toBe(rendersAfterEdit)

    const docId = store.addShape({ id: 'd1', type: 'document', x: 0, y: 0, w: 300, h: 200, props: { title: 'Draft V1', content: '' } })
    act(() => { useCanvasStore.getState().setSelection([docId]) })
    expect(hint()).toContain('document: Draft V1')
    act(() => { useCanvasStore.getState().updateShape(docId, { props: { title: 'Draft V2' } }) })
    expect(hint()).toContain('document: Draft V2')

    const primId = store.addShape({ id: 'p1', type: 'primitive', x: 0, y: 0, w: 120, h: 80, props: { label: 'Start' } })
    act(() => { useCanvasStore.getState().setSelection([primId]) })
    expect(hint()).toContain('primitive: Start')
    act(() => { useCanvasStore.getState().updateShape(primId, { props: { label: 'Finish' } }) })
    expect(hint()).toContain('primitive: Finish')

    view.unmount()
  })
})

describe('Bonus: EmComposer overlay blank submit guard', () => {
  it('disables submit button for empty and whitespace-only drafts in overlay mode', () => {
    const inputRef = createRef()
    const onSend = vi.fn()
    const view = mount(createElement(EmComposer, {
      inputRef,
      thread: 'test:blank',
      docked: false,
      needsKey: false,
      anyBusy: false,
      chatBusy: false,
      threadPin: null,
      messageCount: 0,
      panelWidth: 360,
      open: true,
      onSend,
      onStop: vi.fn(),
    }))
    const button = () => view.container.querySelector('.em-panel__send')
    const textarea = () => view.container.querySelector('[data-testid="em-input"]')

    expect(button().disabled).toBe(true)
    act(() => { fireValue(textarea(), '   \n  ') })
    expect(button().disabled).toBe(true)
    act(() => { fireValue(textarea(), 'hello') })
    expect(button().disabled).toBe(false)
    view.unmount()
  })
})

describe('UX-75: CoreIdeaImportModal isolation, focus trap, restore, and empty validation', () => {
  it('uses dialog[open], disables empty submit, isolates keys, traps Tab, and restores focus with preventScroll', async () => {
    const trigger = document.createElement('button')
    trigger.textContent = 'Open'
    document.body.appendChild(trigger)
    trigger.focus()
    const focusSpy = vi.spyOn(trigger, 'focus')

    const onClose = vi.fn()
    const onConfirm = vi.fn()
    const bubbled = []
    const onWinKey = (event) => {
      if (['Escape', ' ', 'Delete', 'Backspace'].includes(event.key) || event.code === 'Space') {
        bubbled.push(event.key)
      }
    }
    window.addEventListener('keydown', onWinKey)

    const rafQueue = []
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    window.cancelAnimationFrame = () => {}

    const view = mount(createElement(CoreIdeaImportModal, { open: false, onClose, onConfirm }))
    view.rerender(createElement(CoreIdeaImportModal, { open: true, onClose, onConfirm }))
    act(() => { while (rafQueue.length) rafQueue.shift()() })

    const modal = document.querySelector('[data-testid="native-core-idea-modal"]')
    expect(modal?.tagName).toBe('DIALOG')
    expect(document.querySelector('dialog[open]')).toBe(modal)

    const textarea = document.querySelector('[data-testid="native-core-idea-textarea"]')
    const cancelBtn = [...modal.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    const submitBtn = document.querySelector('[data-testid="native-core-idea-submit"]')

    // Empty / whitespace submit disabled and guarded.
    expect(submitBtn.disabled).toBe(true)
    act(() => { submitBtn.click() })
    expect(onConfirm).not.toHaveBeenCalled()
    act(() => { fireValue(textarea, '   \n  ') })
    expect(submitBtn.disabled).toBe(true)

    // Focus trap when submit is disabled: Cancel -> textarea, textarea -> Cancel.
    cancelBtn.focus()
    act(() => { cancelBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(textarea)
    act(() => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(cancelBtn)

    // Keyboard isolation on Cancel and textarea for Space/Delete/Backspace.
    for (const init of [
      { key: 'Delete', code: 'Delete' },
      { key: 'Backspace', code: 'Backspace' },
      { key: ' ', code: 'Space' },
    ]) {
      act(() => { cancelBtn.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })) })
      act(() => { textarea.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })) })
    }
    expect(bubbled).toEqual([])

    // Enable submit and test focus trap wrapping between Submit and textarea.
    act(() => { fireValue(textarea, 'North star seed') })
    expect(submitBtn.disabled).toBe(false)
    submitBtn.focus()
    act(() => { submitBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(textarea)
    act(() => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(submitBtn)

    // Escape closes modal without bubbling to window.
    act(() => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(bubbled).toEqual([])

    // Closing restores focus to trigger with preventScroll: true.
    view.rerender(createElement(CoreIdeaImportModal, { open: false, onClose, onConfirm }))
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })

    window.removeEventListener('keydown', onWinKey)
    view.unmount()
    trigger.remove()
  })
})

describe('UX-76: pdfImportNative history, pageId capture, orphan cleanup, and stagger', () => {
  it('wraps imported pages in one undoable history step that preserves swapped uploaded src on redo', async () => {
    pdfMocks.render.mockResolvedValue({
      numPages: 2,
      pages: [
        { blob: {}, w: 200, h: 300 },
        { blob: {}, w: 200, h: 300 },
      ],
    })
    pdfMocks.upload.mockImplementation(async (getState, id) => {
      getState().updateShape(id, { props: { src: `a6-asset://uploaded-${id}.jpg` } })
    })

    const result = await runPdfImportToNativeCanvas({ name: 'deck.pdf', size: 100 }, {
      canvasId: 'home',
      startPoint: { x: 500, y: 100 },
      getState: useCanvasStore.getState,
      historyManager: history,
    })
    expect(result).toEqual({ added: 2, totalPages: 2 })
    expect(Object.keys(useCanvasStore.getState().shapes)).toHaveLength(2)
    expect(history.canUndo()).toBe(true)

    history.undo()
    expect(Object.keys(useCanvasStore.getState().shapes)).toHaveLength(0)

    history.redo()
    const restored = Object.values(useCanvasStore.getState().shapes)
    expect(restored).toHaveLength(2)
    expect(restored.every((s) => s.props.src.startsWith('a6-asset://uploaded-'))).toBe(true)
  })

  it('captures target pageId before async rendering so tab switches mid-import do not split pages', async () => {
    const store = useCanvasStore.getState()
    const page2 = store.addPage('Page 2')
    let resolveRender
    pdfMocks.render.mockReturnValue(new Promise((resolvePromise) => { resolveRender = resolvePromise }))

    const pending = runPdfImportToNativeCanvas({ name: 'tab.pdf', size: 100 }, {
      canvasId: 'home',
      isDemo: true,
      startPoint: { x: 400, y: 100 },
      getState: useCanvasStore.getState,
      historyManager: history,
    })
    useCanvasStore.getState().setCurrentPage(page2)
    resolveRender({
      numPages: 2,
      pages: [
        { blob: {}, w: 200, h: 250 },
        { blob: {}, w: 200, h: 250 },
      ],
    })
    await pending

    const shapes = Object.values(useCanvasStore.getState().shapes)
    expect(shapes).toHaveLength(2)
    expect(shapes.every((s) => s.pageId === 'page-1')).toBe(true)
  })

  it('deletes orphan shapes and leaves history clean when a later page fails mid-import', async () => {
    pdfMocks.render.mockResolvedValue({
      numPages: 2,
      pages: [
        { blob: {}, w: 200, h: 250 },
        { blob: {}, w: 200, h: 250 },
      ],
    })
    pdfMocks.blobToDataUrl
      .mockResolvedValueOnce('data:image/jpeg;base64,ZmFrZQ==')
      .mockRejectedValueOnce(new Error('encode failed'))

    const result = await runPdfImportToNativeCanvas({ name: 'broken.pdf', size: 100 }, {
      canvasId: 'home',
      isDemo: true,
      startPoint: { x: 400, y: 100 },
      getState: useCanvasStore.getState,
      historyManager: history,
    })
    expect(result.added).toBe(0)
    expect(result.error).toMatch(/encode failed/)
    expect(Object.keys(useCanvasStore.getState().shapes)).toHaveLength(0)
    expect(history.canUndo()).toBe(false)
  })

  it('staggers consecutive PDF drops at the same startPoint so columns do not overlap', async () => {
    pdfMocks.render.mockResolvedValue({
      numPages: 1,
      pages: [{ blob: {}, w: 300, h: 400 }],
    })
    await runPdfImportToNativeCanvas({ name: 'one.pdf', size: 100 }, {
      canvasId: 'home',
      isDemo: true,
      startPoint: { x: 500, y: 100 },
      getState: useCanvasStore.getState,
      historyManager: history,
    })
    await runPdfImportToNativeCanvas({ name: 'two.pdf', size: 100 }, {
      canvasId: 'home',
      isDemo: true,
      startPoint: { x: 500, y: 100 },
      getState: useCanvasStore.getState,
      historyManager: history,
    })
    const shapes = Object.values(useCanvasStore.getState().shapes).sort((a, b) => a.x - b.x)
    expect(shapes).toHaveLength(2)
    expect(shapes[1].x).toBeGreaterThanOrEqual(shapes[0].x + shapes[0].w + 40)
  })
})

describe('UX-85: BoardPicture bounds for arrows/lines and scoped clipPath IDs', () => {
  it('computes non-null bounds and SVG markup for arrow-only and line-only boards', () => {
    const arrow = {
      id: 'a1',
      type: 'arrow',
      x: 100,
      y: 120,
      w: 0,
      h: 0,
      props: { startX: 0, startY: 0, endX: 240, endY: 80, color: '#222', strokeWidth: 2 },
    }
    const arrowCrop = pictureCrop([arrow], 16 / 10)
    expect(arrowCrop).not.toBeNull()
    expect(arrowCrop.x).toBeLessThanOrEqual(100)
    expect(arrowCrop.x + arrowCrop.w).toBeGreaterThanOrEqual(340)
    const arrowSvg = boardPictureSvg([arrow])
    expect(arrowSvg).toMatch(/^<svg[\s\S]*<path/)

    const line = {
      id: 'l1',
      type: 'line',
      x: 50,
      y: 60,
      w: 0,
      h: 0,
      props: { points: [{ x: 0, y: 0 }, { x: 300, y: 150 }], color: '#222', strokeWidth: 2 },
    }
    const lineCrop = pictureCrop([line], 16 / 10)
    expect(lineCrop).not.toBeNull()
    expect(lineCrop.x).toBeLessThanOrEqual(50)
    expect(lineCrop.x + lineCrop.w).toBeGreaterThanOrEqual(350)
    const lineSvg = boardPictureSvg([line])
    expect(lineSvg).toMatch(/^<svg[\s\S]*<path/)
  })

  it('scopes clipPath IDs uniquely via useId() across sibling BoardPicture instances', () => {
    const shapes = [{
      id: 'img-1',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 150,
      props: { src: 'data:image/png;base64,AA==', naturalW: 400, naturalH: 300, fit: 'cover' },
    }]
    const view = mount(createElement('div', null,
      createElement(BoardPicture, { shapes }),
      createElement(BoardPicture, { shapes }),
    ))
    const clips = [...view.container.querySelectorAll('clipPath')]
    expect(clips).toHaveLength(2)
    const id0 = clips[0].getAttribute('id')
    const id1 = clips[1].getAttribute('id')
    expect(id0).toBeTruthy()
    expect(id1).toBeTruthy()
    expect(id0).not.toBe(id1)
    expect(view.container.querySelector(`[clip-path="url(#${id0})"]`)).not.toBeNull()
    expect(view.container.querySelector(`[clip-path="url(#${id1})"]`)).not.toBeNull()
    view.unmount()
  })
})

describe('UX-98: WindowDragHoles capture scroll and data-drag-hole attribute mutations', () => {
  it('tracks data-drag-hole attribute toggles and non-bubbling scroll events', async () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 Electron/36 A6Desktop/1' })
    const rafs = []
    window.requestAnimationFrame = (cb) => {
      const id = rafs.length + 1
      rafs.push(cb)
      return id
    }
    window.cancelAnimationFrame = () => {}
    const drainRaf = () => {
      act(() => {
        while (rafs.length) rafs.shift()()
      })
    }

    const header = document.createElement('header')
    setElementRect(header, { left: 0, top: 0, width: 1280, height: 44 })
    document.body.appendChild(header)
    const headerRef = { current: header }

    const view = mount(createElement(WindowDragHoles, { headerRef }))
    drainRaf()

    // Attribute toggle on an existing overlapping element.
    const dynamicEl = document.createElement('div')
    setElementRect(dynamicEl, { left: 100, top: 8, width: 120, height: 30 })
    document.body.appendChild(dynamicEl)
    await flushFrames()
    drainRaf()
    expect(view.container.querySelectorAll('[data-testid="window-drag-hole"]')).toHaveLength(0)

    dynamicEl.setAttribute('data-drag-hole', 'dyn')
    await flushFrames()
    drainRaf()
    expect(view.container.querySelectorAll('[data-testid="window-drag-hole"]')).toHaveLength(1)

    dynamicEl.removeAttribute('data-drag-hole')
    await flushFrames()
    drainRaf()
    expect(view.container.querySelectorAll('[data-testid="window-drag-hole"]')).toHaveLength(0)

    // Non-bubbling scroll event inside a scrollable container.
    const scroller = document.createElement('div')
    const item = document.createElement('div')
    item.setAttribute('data-drag-hole', 'scroller')
    setElementRect(item, { left: 200, top: 80, width: 100, height: 40 })
    scroller.appendChild(item)
    document.body.appendChild(scroller)
    await flushFrames()
    drainRaf()
    expect(view.container.querySelectorAll('[data-testid="window-drag-hole"]')).toHaveLength(0)

    setElementRect(item, { left: 200, top: 10, width: 100, height: 40 })
    scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
    drainRaf()
    const holes = view.container.querySelectorAll('[data-testid="window-drag-hole"]')
    expect(holes).toHaveLength(1)
    expect(holes[0].style.top).toBe('10px')
    expect(holes[0].style.height).toBe('34px')

    view.unmount()
  })
})

describe('Bonus: useMenuPlacement border accounting and resize re-measure', () => {
  it('accounts for vertical borders and re-measures on window resize', () => {
    let lastStyle = null
    function Probe({ x, y }) {
      const { ref, style } = useMenuPlacement(x, y)
      lastStyle = style
      return createElement('div', { ref, style, 'data-testid': 'probe-menu' })
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const originalGcr = Element.prototype.getBoundingClientRect
    const originalScrollH = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
    const originalOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    const originalClientH = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')

    Element.prototype.getBoundingClientRect = () => makeRect({ left: 0, top: 0, width: 200, height: 302 })
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => 300 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 302 })
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 300 })

    try {
      act(() => { root.render(createElement(Probe, { x: 100, y: 500 })) })
      // 500 + 302 = 802 > 792, so flip above cursor: 500 - 302 = 198 (not 200).
      expect(lastStyle.top).toBe(198)
      expect(lastStyle.boxSizing).toBe('border-box')

      act(() => { root.render(createElement(Probe, { x: 100, y: 350 })) })
      expect(lastStyle.top).toBe(350)
      expect(lastStyle.maxHeight).toBe(784)

      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 })
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(lastStyle.top).toBeLessThanOrEqual(192)
      expect(lastStyle.maxHeight).toBe(484)
    } finally {
      act(() => { root.unmount() })
      container.remove()
      Element.prototype.getBoundingClientRect = originalGcr
      if (originalScrollH) Object.defineProperty(Element.prototype, 'scrollHeight', originalScrollH)
      if (originalOffsetH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetH)
      if (originalClientH) Object.defineProperty(Element.prototype, 'clientHeight', originalClientH)
    }
  })
})
