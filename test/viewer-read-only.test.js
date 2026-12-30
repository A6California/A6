/**
 * @vitest-environment jsdom
 *
 * The read-only board viewer (src/viewer): it draws every kind of item with
 * the canvas engine's own layers, asks no server for anything, saves nothing,
 * and lets no edit through.
 */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import { mountViewer } from '../src/viewer/index.js'
import { cameraToFit, prepareViewerSnapshot } from '../src/viewer/viewerDocument.js'
import { VAULT_IMAGE_SRC, VIEWER_CARD_TYPES, VIEWER_PIXELS, viewerBoardDocument } from './fixtures/viewer-board.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const HOSTED_IMAGE = 'https://files.example.test/board/picture.png'
const state = () => useCanvasStore.getState()

let host = null
let viewer = null
let fetchSpy = null
let setItemSpy = null
let openSpy = null

function mount(options = {}) {
  host = document.createElement('div')
  document.body.appendChild(host)
  act(() => {
    viewer = mountViewer(host, { document: viewerBoardDocument(), ...options })
  })
  return host.querySelector('.a6-viewer__canvas')
}

const card = (id) => host.querySelector(`.nce-shape[data-id="${id}"]`)

function fire(target, type, init = {}, Ctor = Event) {
  const event = new Ctor(type, { bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

const key = (target, name, init = {}) => fire(target, 'keydown', { key: name, ...init }, KeyboardEvent)
const mouse = (target, type, init = {}) => fire(target, type, { clientX: 120, clientY: 160, button: 0, ...init }, MouseEvent)

beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.reject(new Error('the viewer must not fetch')))
  vi.stubGlobal('fetch', fetchSpy)
  // jsdom has no ResizeObserver; the document card's scroll rail needs one.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
})

afterEach(() => {
  act(() => { viewer?.unmount() })
  viewer = null
  host?.remove()
  host = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('board viewer: drawing', () => {
  it('draws every kind of item on the page', () => {
    mount()
    for (const type of VIEWER_CARD_TYPES) {
      expect(host.querySelector(`.nce-shape[data-type="${type}"]`), type).not.toBeNull()
    }
    expect(host.querySelector('.nce-arrow-layer .nce-arrow'), 'arrow').not.toBeNull()
    expect(host.querySelector('.nce-line-slot[data-line-id="line-1"] .nce-line'), 'line').not.toBeNull()
    expect(card('note-1').textContent).toContain('Yellow note')
    expect(card('doc-1').textContent).toContain('Planning')
    expect(card('mind-a').textContent).toContain('First branch')
    expect(card('portal-1').textContent).toContain('Sprint board')
    expect(card('computed-1').querySelector('[data-testid="computed-output"]')).not.toBeNull()
    expect(card('draw-1').querySelector('svg path, canvas, svg')).not.toBeNull()
  })

  it('shows one page at a time and switches with the page tabs', () => {
    mount()
    expect(card('p2-note')).toBeNull()
    const tabs = [...host.querySelectorAll('.a6-viewer__pages button')]
    expect(tabs.map((t) => t.textContent)).toEqual(['Idea', 'Second'])
    act(() => { tabs[1].click() })
    expect(card('p2-note').textContent).toContain('Only on page two')
    expect(card('note-1')).toBeNull()
    expect(tabs[1].getAttribute('aria-current')).toBe('page')
  })

  it('mounts no editing chrome', () => {
    mount()
    for (const selector of ['.nce-toolbar', '.nce-context-menu', '.nce-selection-layer', '#nce-writing-toolbar-root',
      '[contenteditable="true"]', 'textarea', '.nce-comment-pins-layer']) {
      expect(host.querySelector(selector), selector).toBeNull()
    }
    expect(state().readonly).toBe(true)
  })
})

describe('board viewer: images', () => {
  it('maps a vault image address through the host, and leaves other addresses alone', () => {
    const resolveAssetSrc = vi.fn((src) => (src === VAULT_IMAGE_SRC ? HOSTED_IMAGE : null))
    mount({ resolveAssetSrc })
    expect(state().shapes['image-2'].props.src).toBe(HOSTED_IMAGE)
    expect(state().shapes['image-1'].props.src).toBe(VIEWER_PIXELS)
    expect(card('image-2').innerHTML).toContain(HOSTED_IMAGE)
  })

  it('drops a vault address nobody mapped, so nothing is asked of the host origin', () => {
    mount()
    expect(state().shapes['image-2'].props.src).toBe('')
    expect(host.innerHTML).not.toContain('a6-asset')
  })

  it('maps vault addresses inside written content too', () => {
    const doc = viewerBoardDocument()
    doc.shapes['doc-1'].props.content = `<p><img src="${VAULT_IMAGE_SRC}"></p>`
    const snapshot = prepareViewerSnapshot(doc, () => HOSTED_IMAGE)
    expect(snapshot.shapes['doc-1'].props.content).toBe(`<p><img src="${HOSTED_IMAGE}"></p>`)
    expect(doc.shapes['doc-1'].props.content).toContain('a6-asset://')
  })
})

describe('board viewer: nothing edits the board', () => {
  it('ignores double-click, keys, paste, drop and the context menu', () => {
    const canvas = mount()
    const before = state().shapes
    const note = card('note-1')
    const inside = note.querySelector('.nce-note__body') || note

    mouse(inside, 'pointerdown')
    mouse(inside, 'mousedown')
    mouse(inside, 'mouseup')
    mouse(inside, 'click')
    mouse(inside, 'dblclick')
    mouse(card('doc-1'), 'dblclick')
    mouse(card('frame-1'), 'dblclick')
    mouse(card('mind-a'), 'dblclick')
    for (const name of ['Enter', 'Delete', 'Backspace', 'a', 'Tab', 'Escape']) {
      key(inside, name)
      key(canvas, name)
      key(window, name)
    }
    key(canvas, 'z', { metaKey: true })
    key(canvas, 'v', { metaKey: true })
    key(canvas, 'd', { metaKey: true })
    key(canvas, 'a', { metaKey: true })
    const paste = fire(inside, 'paste')
    const drop = fire(inside, 'drop')
    const menu = mouse(inside, 'contextmenu')

    expect(state().shapes).toBe(before)
    expect(state().editingId).toBeNull()
    expect(state().selectedIds.size).toBe(0)
    expect(state().currentPageId).toBe('page-1')
    expect(history.canUndo()).toBe(false)
    expect(paste.defaultPrevented).toBe(true)
    expect(drop.defaultPrevented).toBe(true)
    expect(menu.defaultPrevented).toBe(true)
    expect(host.querySelector('[contenteditable="true"], textarea, input:not([type="checkbox"])')).toBeNull()
  })

  it('pans on drag and scroll, zooms on ⌘-scroll, and moves no card', () => {
    const canvas = mount()
    const before = state().shapes
    const start = state().camera

    mouse(card('note-1'), 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 })
    mouse(canvas, 'pointermove', { pointerId: 1, clientX: 160, clientY: 130 })
    mouse(canvas, 'pointerup', { pointerId: 1, clientX: 160, clientY: 130 })
    const dragged = state().camera
    expect(dragged.x).toBeCloseTo(start.x + 60 / start.z)
    expect(dragged.y).toBeCloseTo(start.y + 30 / start.z)

    const wheel = fire(canvas, 'wheel', { deltaX: 0, deltaY: 40 }, WheelEvent)
    expect(wheel.defaultPrevented).toBe(true)
    expect(state().camera.y).toBeCloseTo(dragged.y - 40 / dragged.z)

    act(() => { host.querySelector('[aria-label="Zoom in"]').click() })
    expect(state().camera.z).toBeGreaterThan(dragged.z)
    act(() => { host.querySelector('[aria-label="Fit board"]').click() })
    expect(state().camera).toEqual(start)

    expect(state().shapes).toBe(before)
    expect(state().selectedIds.size).toBe(0)
  })

  it('opens a web link in a new tab and stays put', () => {
    mount()
    const link = card('doc-1').querySelector('a[href^="https://example.com"]')
    expect(link).not.toBeNull()
    const click = mouse(link, 'click')
    expect(click.defaultPrevented).toBe(true)
    expect(openSpy).toHaveBeenCalledWith('https://example.com/spec', '_blank', 'noopener,noreferrer')
  })
})

describe('board viewer: no requests, nothing saved', () => {
  it('never fetches and never writes browser storage', async () => {
    const canvas = mount()
    mouse(card('note-1'), 'dblclick')
    key(canvas, 'Delete')
    act(() => { host.querySelectorAll('.a6-viewer__pages button')[1].click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItemSpy).not.toHaveBeenCalled()
  })

  it('unmount clears the board, and a second viewer replaces the first', () => {
    mount()
    const first = viewer
    const firstHost = host
    mount()
    expect(firstHost.querySelector('.a6-viewer')).toBeNull()
    expect(host.querySelectorAll('.a6-viewer').length).toBe(1)
    act(() => { first.unmount() })
    expect(Object.keys(state().shapes).length).toBeGreaterThan(0)
    act(() => { viewer.unmount() })
    expect(state().shapes).toEqual({})
    expect(host.querySelector('.a6-viewer')).toBeNull()
    firstHost.remove()
  })
})

describe('board viewer: fitting a page', () => {
  it('centres the content and never enlarges it', () => {
    expect(cameraToFit({ x: 0, y: 0, w: 2000, h: 1000 }, 1000, 800, 0)).toEqual({ x: 0, y: 300, z: 0.5 })
    expect(cameraToFit({ x: 100, y: 100, w: 200, h: 100 }, 1000, 800).z).toBe(1)
    expect(cameraToFit(null, 1000, 800)).toEqual({ x: 0, y: 0, z: 1 })
  })
})
