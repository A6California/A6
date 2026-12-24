// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DocumentScrollChrome } from '../src/components/ui/DocumentScrollChrome.jsx'
import { ExperimentalSettings } from '../src/pages/ExperimentalSettings.jsx'
import { EmBoardAsk } from '../src/pages/EmBoardAsk.jsx'
import { HeaderBoardTitle } from '../src/components/HeaderBoardTitle.jsx'
import { SecretField, SwatchPicker } from '../src/components/settings/controls.jsx'
import { NotesToolbar } from '../src/components/NotesToolbar.jsx'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetOpenBoardForTests, setOpenBoard } from '../src/services/emTurnBoard.js'
import { ensureJournal, findJournalFast, reveal, useNotesPane } from '../src/services/notesPane.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  return {
    host,
    rerender: (next) => {
      act(() => {
        root.render(next)
      })
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
      host.remove()
    },
  }
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let savedResizeObserver
let savedRaf
let savedFetch

beforeEach(() => {
  savedResizeObserver = globalThis.ResizeObserver
  savedRaf = globalThis.requestAnimationFrame
  savedFetch = globalThis.fetch
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.requestAnimationFrame = vi.fn((cb) => {
    cb(0)
    return 1
  })
})

afterEach(() => {
  globalThis.ResizeObserver = savedResizeObserver
  globalThis.requestAnimationFrame = savedRaf
  globalThis.fetch = savedFetch
  __resetOpenBoardForTests()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('UX-142: DocumentScrollChrome', () => {
  function setupScrollMetrics(scrollEl, { clientHeight, scrollHeight, scrollTop = 0, rectHeight = clientHeight }) {
    Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, value: clientHeight })
    Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, value: scrollHeight })
    let currentTop = scrollTop
    Object.defineProperty(scrollEl, 'scrollTop', {
      configurable: true,
      get: () => currentTop,
      set: (value) => { currentTop = value },
    })
    scrollEl.getBoundingClientRect = () => ({
      top: 0,
      left: 0,
      width: 300,
      height: rectHeight,
      right: 300,
      bottom: rectHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
  }

  it('uses a 28px minimum thumb height matching DocumentScrollChrome.css', () => {
    const view = mount(createElement(DocumentScrollChrome, null, createElement('div', null, 'Tall')))
    const scrollEl = view.host.querySelector('.document-scroll-chrome__scroll')
    setupScrollMetrics(scrollEl, { clientHeight: 200, scrollHeight: 10000 })
    view.rerender(createElement(DocumentScrollChrome, null, createElement('div', null, 'Tall updated')))
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    const thumb = view.host.querySelector('.document-scroll-chrome__thumb')
    expect(thumb).not.toBeNull()
    expect(thumb.style.height).toBe('28px')
    view.unmount()
  })

  it('scales rail pointerdown hit-testing accurately under zoom 0.5x and 2x', () => {
    // ch=400, sh=2000, scrollTop=800, insetY=14 => railH=372, scrollRoom=1600
    // thumbH = max(28, (400/2000)*372) = 74.4, thumbTravel = 297.6, thumbTop = 148.8, thumbBottom = 223.2
    const view = mount(createElement(DocumentScrollChrome, null, createElement('div', null, 'Body')))
    const scrollEl = view.host.querySelector('.document-scroll-chrome__scroll')
    setupScrollMetrics(scrollEl, { clientHeight: 400, scrollHeight: 2000, scrollTop: 800, rectHeight: 200 })
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    const railEl = view.host.querySelector('.document-scroll-chrome__rail')
    railEl.getBoundingClientRect = () => ({
      top: 7,
      left: 100,
      width: 12,
      height: 186,
      right: 112,
      bottom: 193,
      x: 100,
      y: 7,
      toJSON: () => ({}),
    })

    // Visual y=130 at scale 0.5 => logical y=260 > 223.2 => jumps down by 340
    act(() => {
      railEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 7 + 130 }))
    })
    expect(scrollEl.scrollTop).toBe(1140)

    // Visual y=90 at scale 0.5 => logical y=180 inside [148.8, 223.2] => no jump
    scrollEl.scrollTop = 800
    act(() => {
      railEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 7 + 90 }))
    })
    expect(scrollEl.scrollTop).toBe(800)

    // Zoom 2x: visual y=250 at scale 2 => logical y=125 < 148.8 => jumps up by 340
    setupScrollMetrics(scrollEl, { clientHeight: 400, scrollHeight: 2000, scrollTop: 800, rectHeight: 800 })
    railEl.getBoundingClientRect = () => ({
      top: 28,
      left: 100,
      width: 24,
      height: 744,
      right: 124,
      bottom: 772,
      x: 100,
      y: 28,
      toJSON: () => ({}),
    })
    act(() => {
      railEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 28 + 250 }))
    })
    expect(scrollEl.scrollTop).toBe(460)
    view.unmount()
  })

  it('attaches non-passive wheel listeners, normalizes deltaMode, avoids double-scroll, and cleans up', () => {
    const wheelRegistrations = []
    const wheelRemovals = []
    const origAdd = EventTarget.prototype.addEventListener
    const origRemove = EventTarget.prototype.removeEventListener
    vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (type, fn, opts) {
      if (type === 'wheel' && this instanceof HTMLElement) {
        wheelRegistrations.push({ target: this, fn, opts })
      }
      return origAdd.call(this, type, fn, opts)
    })
    vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (type, fn, opts) {
      if (type === 'wheel' && this instanceof HTMLElement) {
        wheelRemovals.push({ target: this, fn })
      }
      return origRemove.call(this, type, fn, opts)
    })

    const view = mount(createElement(DocumentScrollChrome, null, createElement('div', null, 'Scrollable')))
    const scrollEl = view.host.querySelector('.document-scroll-chrome__scroll')
    setupScrollMetrics(scrollEl, { clientHeight: 400, scrollHeight: 2000, scrollTop: 0 })
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'))
    })

    const railEl = view.host.querySelector('.document-scroll-chrome__rail')
    const thumbEl = view.host.querySelector('.document-scroll-chrome__thumb')
    expect(wheelRegistrations.some((r) => r.target === railEl && r.opts?.passive === false)).toBe(true)
    expect(wheelRegistrations.some((r) => r.target === thumbEl && r.opts?.passive === false)).toBe(true)

    const lineWheel = new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true })
    act(() => {
      railEl.dispatchEvent(lineWheel)
    })
    expect(lineWheel.defaultPrevented).toBe(true)
    expect(scrollEl.scrollTop).toBe(48)

    const pageWheel = new WheelEvent('wheel', { deltaY: 1, deltaMode: 2, bubbles: true, cancelable: true })
    act(() => {
      thumbEl.dispatchEvent(pageWheel)
    })
    expect(pageWheel.defaultPrevented).toBe(true)
    expect(scrollEl.scrollTop).toBe(448)

    view.unmount()
    expect(wheelRemovals.some((r) => r.target === railEl)).toBe(true)
    expect(wheelRemovals.some((r) => r.target === thumbEl)).toBe(true)
  })
})

describe('UX-143: ExperimentalSettings', () => {
  it('checks next.error before calling setStatus/onEditionsChange and offers Retry on load error', async () => {
    const onEditionsChange = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'Runtime unavailable' }, { ok: false, status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ dreaming: false, editions: true, capturePages: false }))
    globalThis.fetch = fetchMock

    const view = mount(createElement(ExperimentalSettings, { ctx: { onEditionsChange } }))
    await flushPromises()

    expect(onEditionsChange).not.toHaveBeenCalled()
    expect(view.host.querySelector('[data-testid="settings-experimental-error"]').textContent).toContain('Runtime unavailable')
    for (const id of ['experimental-dreaming', 'experimental-editions', 'experimental-capture-pages']) {
      expect(view.host.querySelector(`[data-testid="${id}"]`).disabled).toBe(true)
    }

    const retryBtn = view.host.querySelector('[data-testid="settings-experimental-retry"]')
    expect(retryBtn).not.toBeNull()
    act(() => {
      retryBtn.click()
    })
    await flushPromises()

    expect(view.host.querySelector('[data-testid="settings-experimental-error"]')).toBeNull()
    expect(view.host.querySelector('[data-testid="settings-experimental-retry"]')).toBeNull()
    expect(view.host.querySelector('[data-testid="experimental-editions"]').disabled).toBe(false)
    expect(view.host.querySelector('[data-testid="experimental-editions"]').getAttribute('aria-checked')).toBe('true')
    expect(onEditionsChange).toHaveBeenCalledWith(true)
    view.unmount()
  })

  it('recovers from a network rejection via Retry', async () => {
    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce(jsonResponse({ dreaming: true, editions: false, capturePages: false }))

    const view = mount(createElement(ExperimentalSettings, { ctx: {} }))
    await flushPromises()

    expect(view.host.querySelector('[data-testid="settings-experimental-error"]').textContent).toContain('Network down')
    act(() => {
      view.host.querySelector('[data-testid="settings-experimental-retry"]').click()
    })
    await flushPromises()

    expect(view.host.querySelector('[data-testid="experimental-dreaming"]').disabled).toBe(false)
    expect(view.host.querySelector('[data-testid="experimental-dreaming"]').getAttribute('aria-checked')).toBe('true')
    view.unmount()
  })
})

describe('UX-144: EmBoardAsk', () => {
  it('shows "Could not load." on initial failure, disables select, and recovers with Retry', async () => {
    setOpenBoard('project-demo')
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({}, { ok: false, status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ choice: 'several' }))

    const view = mount(createElement(EmBoardAsk))
    await flushPromises()

    expect(view.host.querySelector('[data-testid="em-board-ask-error"]').textContent).toBe('Could not load.')
    expect(view.host.querySelector('[data-testid="em-board-ask"]').disabled).toBe(true)

    const retry = view.host.querySelector('[data-testid="em-board-ask-retry"]')
    expect(retry).not.toBeNull()
    act(() => {
      retry.click()
    })
    await flushPromises()

    expect(view.host.querySelector('[data-testid="em-board-ask-error"]')).toBeNull()
    expect(view.host.querySelector('[data-testid="em-board-ask-retry"]')).toBeNull()
    expect(view.host.querySelector('[data-testid="em-board-ask"]').disabled).toBe(false)
    view.unmount()
  })

  it('shows "Could not save." on POST failure and reverts to the confirmed choice', async () => {
    setOpenBoard('project-demo')
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ choice: 'several' }))
      .mockResolvedValueOnce(jsonResponse({}, { ok: false, status: 500 }))

    const view = mount(createElement(EmBoardAsk))
    await flushPromises()

    const select = view.host.querySelector('[data-testid="em-board-ask"]')
    act(() => {
      select.value = 'never'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushPromises()

    expect(select.value).toBe('several')
    expect(view.host.querySelector('[data-testid="em-board-ask-error"]').textContent).toBe('Could not save.')
    view.unmount()
  })

  it('ignores stale out-of-order pick() failures and unmounted GET responses', async () => {
    setOpenBoard('project-demo')
    const post1 = deferred()
    const post2 = deferred()
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ choice: 'several' }))
      .mockReturnValueOnce(post1.promise)
      .mockReturnValueOnce(post2.promise)

    const view = mount(createElement(EmBoardAsk))
    await flushPromises()

    const select = view.host.querySelector('[data-testid="em-board-ask"]')
    act(() => {
      select.value = 'undo'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => {
      select.value = 'never'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    post2.resolve(jsonResponse({ choice: 'never' }))
    await flushPromises()
    post1.resolve(jsonResponse({ error: 'Stale error' }, { ok: false, status: 500 }))
    await flushPromises()

    expect(select.value).toBe('never')
    expect(view.host.querySelector('[data-testid="em-board-ask-error"]')).toBeNull()
    view.unmount()

    const slowGet = deferred()
    globalThis.fetch = vi.fn().mockReturnValueOnce(slowGet.promise)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const view2 = mount(createElement(EmBoardAsk))
    view2.unmount()
    slowGet.resolve(jsonResponse({ choice: 'undo' }))
    await flushPromises()
    expect(errSpy).not.toHaveBeenCalled()
  })
})

describe('UX-145: HeaderBoardTitle', () => {
  it('exposes button role and rename aria-label on renamable title', () => {
    const view = mount(createElement(HeaderBoardTitle, {
      title: 'Roadmap',
      hint: 'Roadmap',
      board: { canvasId: 'project-roadmap' },
    }))
    const el = view.host.querySelector('[data-testid="canvas-place"]')
    expect(el.getAttribute('role')).toBe('button')
    expect(el.getAttribute('aria-label')).toBe('Roadmap, rename board')
    view.unmount()
  })

  it('prevents double-POST on Enter followed by blur and restores focus to the title', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }))
    globalThis.fetch = fetchMock
    const view = mount(createElement(HeaderBoardTitle, {
      title: 'Roadmap',
      hint: 'Roadmap',
      board: { canvasId: 'project-roadmap' },
    }))

    act(() => {
      view.host.querySelector('[data-testid="canvas-place"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const input = view.host.querySelector('[data-testid="canvas-place-input"]')
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'Roadmap v2')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      input.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
    })
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(view.host.querySelector('[data-testid="canvas-place"]'))
    view.unmount()
  })

  it('never POSTs on Escape followed by blur and restores focus to the title', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock
    const view = mount(createElement(HeaderBoardTitle, {
      title: 'Roadmap',
      hint: 'Roadmap',
      board: { canvasId: 'project-roadmap' },
    }))

    act(() => {
      view.host.querySelector('[data-testid="canvas-place"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const input = view.host.querySelector('[data-testid="canvas-place-input"]')
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'Cancelled')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      input.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
    })
    await flushPromises()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(view.host.querySelector('[data-testid="canvas-place"]'))
    view.unmount()
  })

  it('dispatches an error toast and projects-refresh on HTTP error or network throw', async () => {
    const toasts = []
    let refreshes = 0
    const onToast = (e) => toasts.push(e.detail)
    const onRefresh = () => { refreshes += 1 }
    window.addEventListener('a6:toast', onToast)
    window.addEventListener('projects-refresh', onRefresh)

    try {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'Invalid title' }, { ok: false, status: 400 }))
      const view = mount(createElement(HeaderBoardTitle, {
        title: 'Roadmap',
        hint: 'Roadmap',
        board: { canvasId: 'project-roadmap' },
      }))
      act(() => {
        view.host.querySelector('[data-testid="canvas-place"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      const input = view.host.querySelector('[data-testid="canvas-place-input"]')
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, 'Bad!')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushPromises()

      expect(toasts).toHaveLength(1)
      expect(toasts[0]).toMatchObject({ variant: 'error', title: 'Could not rename board.', message: 'Invalid title' })
      expect(refreshes).toBe(1)

      globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error('Offline'))
      act(() => {
        view.host.querySelector('[data-testid="canvas-place"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      const input2 = view.host.querySelector('[data-testid="canvas-place-input"]')
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input2, 'Retry Name')
        input2.dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => {
        input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushPromises()

      expect(toasts).toHaveLength(2)
      expect(toasts[1]).toMatchObject({ variant: 'error', title: 'Could not rename board.', message: 'Offline' })
      expect(refreshes).toBe(2)
      view.unmount()
    } finally {
      window.removeEventListener('a6:toast', onToast)
      window.removeEventListener('projects-refresh', onRefresh)
    }
  })
})

describe('UX-146: notesPane createJournal and reveal bounds', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset?.()
    useCanvasStore.setState({ shapes: {}, selectedIds: new Set(), currentPageId: 'page-1', camera: { x: 0, y: 0, z: 1 } })
    useNotesPane.setState({ open: false, side: 'right', focus: false, target: 'journal', board: 'project-legacy' })
  })

  it('does not create a blank journal on 5xx or network error, allowing legacy notes to load on retry', async () => {
    const err500 = vi.fn(async () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }))
    expect(await ensureJournal('project-legacy', { fetchImpl: err500 })).toBeNull()
    expect(findJournalFast(useCanvasStore.getState().shapes)).toBeNull()

    const errNet = vi.fn(async () => { throw new Error('ECONNRESET') })
    expect(await ensureJournal('project-legacy', { fetchImpl: errNet })).toBeNull()
    expect(findJournalFast(useCanvasStore.getState().shapes)).toBeNull()

    const recovered = vi.fn(async () => jsonResponse({ board: 'project-legacy', content: '# Legacy notes' }))
    const id = await ensureJournal('project-legacy', { fetchImpl: recovered })
    expect(id).toBeTruthy()
    expect(useCanvasStore.getState().shapes[id].props.content).toContain('<h1>Legacy notes</h1>')
  })

  it('creates a blank journal when /api/notes returns 404 or 200 empty', async () => {
    const notFound = vi.fn(async () => jsonResponse({ error: 'not found' }, { ok: false, status: 404 }))
    const id = await ensureJournal('project-legacy', { fetchImpl: notFound })
    expect(id).toBeTruthy()
    expect(useCanvasStore.getState().shapes[id].props.content).toBe('')

    useCanvasStore.setState({ shapes: {} })
    useNotesPane.setState({ board: 'project-empty' })
    const okEmpty = vi.fn(async () => jsonResponse({ board: 'project-empty', content: '' }))
    const id2 = await ensureJournal('project-empty', { fetchImpl: okEmpty })
    expect(id2).toBeTruthy()
    expect(useCanvasStore.getState().shapes[id2].props.content).toBe('')
  })

  it('guards reveal() against tiny viewports and degenerate boxes, and clamps zoom positive', () => {
    const store = useCanvasStore.getState()
    const animateSpy = vi.spyOn(store, 'animateToViewportRect').mockImplementation(() => {})
    store.addShape({ id: 'far-doc', type: 'document', x: 50000, y: 40000, w: 400, h: 500, pageId: 'page-1', props: {} })

    reveal('far-doc', { w: 120, h: 800 })
    reveal('far-doc', { w: 1200, h: 100 })
    expect(animateSpy).not.toHaveBeenCalled()

    store.addShape({ id: 'zero-doc', type: 'document', x: 2000, y: 2000, w: 0, h: 0, pageId: 'page-1', props: {} })
    const getViewportSpy = vi.spyOn(useCanvasStore.getState(), 'getViewport').mockReturnValueOnce({ x: 3000, y: 3000, w: -1000, h: -1000 })
    useCanvasStore.setState({ getViewport: getViewportSpy })
    reveal('zero-doc', { w: 1200, h: 800 })
    useCanvasStore.setState({ getViewport: store.getViewport })
    expect(getViewportSpy).toHaveBeenCalledTimes(1)
    expect(animateSpy).not.toHaveBeenCalled()

    reveal('far-doc', { w: 1200, h: 800 })
    expect(animateSpy).toHaveBeenCalledTimes(1)
    const [, , z] = animateSpy.mock.calls[0]
    expect(Number.isFinite(z)).toBe(true)
    expect(z).toBeGreaterThanOrEqual(0.05)
  })
})

describe('UX-147: SwatchPicker and SecretField', () => {
  it('keeps the first swatch tabbable when value is a custom hex not in colors', () => {
    const colors = ['#111111', '#222222', '#333333']
    const view = mount(createElement(SwatchPicker, {
      value: '#123456',
      colors,
      label: 'Color',
      testId: 'picker',
      onChange: () => {},
    }))
    const buttons = [...view.host.querySelectorAll('.settings-swatch')]
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1])

    view.rerender(createElement(SwatchPicker, {
      value: '#222222',
      colors,
      label: 'Color',
      testId: 'picker',
      onChange: () => {},
    }))
    expect(buttons.map((b) => b.tabIndex)).toEqual([-1, 0, -1])
    expect(buttons[1].getAttribute('aria-checked')).toBe('true')
    view.unmount()
  })

  it('disables input and Cancel while busy and restores focus to Replace on Escape or Cancel', () => {
    const queued = []
    globalThis.requestAnimationFrame = vi.fn((cb) => {
      queued.push(cb)
      return queued.length
    })
    const flushRaf = () => act(() => {
      while (queued.length) queued.shift()(0)
    })
    const view = mount(createElement(SecretField, {
      saved: true,
      busy: false,
      label: 'API key',
      testId: 'secret-input',
      formTestId: 'secret-form',
      saveTestId: 'secret-save',
      onSave: async () => true,
    }))

    act(() => {
      view.host.querySelector('button').click()
    })
    flushRaf()
    view.rerender(createElement(SecretField, {
      saved: true,
      busy: true,
      label: 'API key',
      testId: 'secret-input',
      formTestId: 'secret-form',
      saveTestId: 'secret-save',
      onSave: async () => true,
    }))

    expect(view.host.querySelector('[data-testid="secret-input"]').disabled).toBe(true)
    const cancelBusy = [...view.host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    expect(cancelBusy.disabled).toBe(true)
    expect(view.host.querySelector('[data-testid="secret-save"]').disabled).toBe(true)

    view.rerender(createElement(SecretField, {
      saved: true,
      busy: false,
      label: 'API key',
      testId: 'secret-input',
      formTestId: 'secret-form',
      saveTestId: 'secret-save',
      onSave: async () => true,
    }))

    act(() => {
      view.host.querySelector('[data-testid="secret-input"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    flushRaf()
    expect(document.activeElement?.tagName).toBe('BUTTON')
    expect(document.activeElement?.textContent).toBe('Replace')

    act(() => {
      view.host.querySelector('button').click()
    })
    flushRaf()
    const cancelBtn = [...view.host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    act(() => {
      cancelBtn.click()
    })
    flushRaf()
    expect(document.activeElement?.tagName).toBe('BUTTON')
    expect(document.activeElement?.textContent).toBe('Replace')
    view.unmount()
  })
})

describe('UX-148: NotesToolbar', () => {
  it('displays accurate Mono label/state and cycles sans -> serif -> mono -> sans', () => {
    const onFont = vi.fn()
    const view = mount(createElement(NotesToolbar, { editor: null, dictationId: null, font: 'mono', onFont }))
    const btn = view.host.querySelector('[data-testid="notes-tool-font"]')
    expect(btn.dataset.font).toBe('mono')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('title')).toBe('Mono (click for Sans)')
    expect(btn.getAttribute('aria-label')).toBe('Font: Mono (click for Sans)')

    act(() => { btn.click() })
    expect(onFont).toHaveBeenLastCalledWith('sans')

    view.rerender(createElement(NotesToolbar, { editor: null, dictationId: null, font: 'sans', onFont }))
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.getAttribute('title')).toBe('Sans (click for Serif)')
    act(() => { btn.click() })
    expect(onFont).toHaveBeenLastCalledWith('serif')

    view.rerender(createElement(NotesToolbar, { editor: null, dictationId: null, font: 'serif', onFont }))
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('title')).toBe('Serif (click for Mono)')
    act(() => { btn.click() })
    expect(onFont).toHaveBeenLastCalledWith('mono')
    view.unmount()
  })

  it('supports roving arrow-key navigation with wrap-around, Home, and End', () => {
    const view = mount(createElement(NotesToolbar, { editor: null, dictationId: null, font: 'sans', onFont: () => {} }))
    const toolbar = view.host.querySelector('[data-testid="notes-toolbar"]')
    const buttons = [...toolbar.querySelectorAll('button')]
    expect(buttons[0].tabIndex).toBe(0)
    expect(buttons.slice(1).every((b) => b.tabIndex === -1)).toBe(true)

    buttons[0].focus()
    act(() => {
      buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[1])
    expect(buttons[1].tabIndex).toBe(0)
    expect(buttons[0].tabIndex).toBe(-1)

    act(() => {
      buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[0])

    act(() => {
      buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[buttons.length - 1])

    act(() => {
      buttons[buttons.length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[0])

    act(() => {
      buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    view.unmount()
  })
})
