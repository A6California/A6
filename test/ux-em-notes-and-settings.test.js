// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EmMessageActions,
  buildReplyClipboardHtml,
  shouldFlipReactionTrayBelow,
  writeClipboardText,
} from '../src/components/MuseTurnExtras.jsx'
import { NotesPane, computeNotesMenuShift } from '../src/components/NotesPane.jsx'
import { PaneResizeHandle, clampPaneWidth } from '../src/components/PaneResizeHandle.jsx'
import { EmPanel } from '../src/components/MusePanel.jsx'
import { EditionsSettings } from '../src/pages/EditionsSettings.jsx'
import { SettingsShell, focusSettingsPane } from '../src/components/settings/SettingsShell.jsx'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { useNotesPane } from '../src/services/notesPane.js'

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
      act(() => root.unmount())
      host.remove()
    },
  }
}

function rect({ left = 0, top = 0, width = 100, height = 40 } = {}) {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }
}

describe('UX-29, UX-40, UX-41, UX-42, UX-43 unit checks', () => {
  let savedActEnv
  let savedResizeObserver
  let savedClipboard
  let savedClipboardItem
  let savedFetch
  let cleanups

  beforeEach(() => {
    savedActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    savedResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    savedClipboardItem = globalThis.ClipboardItem
    savedFetch = globalThis.fetch
    cleanups = []
    localStorage.clear()
  })

  afterEach(() => {
    for (const fn of cleanups.reverse()) fn()
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedActEnv
    globalThis.ResizeObserver = savedResizeObserver
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard)
    else delete navigator.clipboard
    globalThis.ClipboardItem = savedClipboardItem
    globalThis.fetch = savedFetch
    vi.restoreAllMocks()
  })

  function stubClipboard(value) {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value,
    })
  }

  function stubClipboardItem() {
    class MockClipboardItem {
      constructor(items) {
        this.items = items
      }
    }
    globalThis.ClipboardItem = MockClipboardItem
    return MockClipboardItem
  }

  it('UX-29: buildReplyClipboardHtml prefers rendered .chat-markdown DOM and falls back to markdownToRichHtml', () => {
    const container = document.createElement('div')
    container.innerHTML = '<div class="chat-markdown"><h2>Rendered</h2><p><strong>DOM</strong></p></div>'
    expect(buildReplyClipboardHtml('**Ignored**', container)).toBe('<h2>Rendered</h2><p><strong>DOM</strong></p>')

    const fallback = buildReplyClipboardHtml('## Summary\n\n- **Bold** item')
    expect(fallback).toContain('<h2>Summary</h2>')
    expect(fallback).toContain('<strong>Bold</strong>')
    expect(fallback).toContain('<li>')
  })

  function readBlobText(blob) {
    if (typeof blob?.text === 'function') return blob.text()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
  }

  it('UX-29: writeClipboardText writes both text/plain and text/html and falls back to writeText', async () => {
    stubClipboardItem()
    const write = vi.fn(async () => {})
    const writeText = vi.fn(async () => {})
    stubClipboard({ write, writeText })

    expect(await writeClipboardText('**Hi**', { html: '<p><strong>Hi</strong></p>' })).toBe(true)
    expect(write).toHaveBeenCalledTimes(1)
    const [item] = write.mock.calls[0][0]
    expect(await readBlobText(item.items['text/plain'])).toBe('**Hi**')
    expect(await readBlobText(item.items['text/html'])).toBe('<p><strong>Hi</strong></p>')
    expect(writeText).not.toHaveBeenCalled()

    write.mockRejectedValueOnce(new Error('blocked'))
    expect(await writeClipboardText('fallback', { html: '<p>fallback</p>' })).toBe(true)
    expect(writeText).toHaveBeenCalledWith('fallback')

    stubClipboard({ writeText })
    delete globalThis.ClipboardItem
    expect(await writeClipboardText('plain-only', { html: '<p>plain-only</p>' })).toBe(true)
    expect(writeText).toHaveBeenLastCalledWith('plain-only')
  })

  it('UX-29: EmMessageActions copies assistant replies as HTML + plain text and user messages as plain text', async () => {
    stubClipboardItem()
    const write = vi.fn(async () => {})
    const writeText = vi.fn(async () => {})
    stubClipboard({ write, writeText })

    const assistantMounted = mount(
      createElement(
        'div',
        { 'data-testid': 'em-message-assistant' },
        createElement('div', { className: 'chat-markdown', dangerouslySetInnerHTML: { __html: '<p><strong>Hello</strong></p>' } }),
        createElement(EmMessageActions, { message: { role: 'assistant', content: '**Hello**' } }),
      ),
    )
    cleanups.push(assistantMounted.unmount)

    await act(async () => {
      assistantMounted.host.querySelector('[data-testid="em-copy-reply"]').click()
      await Promise.resolve()
    })
    expect(write).toHaveBeenCalledTimes(1)
    const [item] = write.mock.calls[0][0]
    expect(await readBlobText(item.items['text/plain'])).toBe('**Hello**')
    expect(await readBlobText(item.items['text/html'])).toBe('<p><strong>Hello</strong></p>')
    expect(writeText).not.toHaveBeenCalled()

    const userMounted = mount(
      createElement(EmMessageActions, { message: { role: 'user', content: '- keep raw' } }),
    )
    cleanups.push(userMounted.unmount)

    await act(async () => {
      userMounted.host.querySelector('[data-testid="em-copy-reply"]').click()
      await Promise.resolve()
    })
    expect(write).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('- keep raw')
  })

  it('UX-40: computeNotesMenuShift clamps menu within pane bounds', () => {
    const pane = rect({ left: 860, top: 0, width: 420, height: 800 })
    expect(computeNotesMenuShift(rect({ left: 840, width: 160 }), pane, 8)).toBe(28)
    expect(computeNotesMenuShift(rect({ left: 1140, width: 160 }), pane, 8)).toBe(-28)
    expect(computeNotesMenuShift(rect({ left: 900, width: 160 }), pane, 8)).toBe(0)
  })

  it('UX-40: NotesPane MoreMenu closes on Escape without bubbling and dismisses on outside pointerdown', () => {
    useCanvasStore.setState({
      shapes: {
        'doc-1': { id: 'doc-1', type: 'document', x: 0, y: 0, w: 400, h: 400, pageId: 'page-1', props: { title: 'Note', content: '<p>Hi</p>' } },
      },
      currentPageId: 'page-1',
    })
    useNotesPane.setState({ open: true, side: 'right', focus: false, target: 'doc-1', board: 'home' })

    const mounted = mount(createElement(NotesPane))
    cleanups.push(mounted.unmount)

    const more = mounted.host.querySelector('[data-testid="notes-more"]')
    const toolbarProbe = document.createElement('button')
    toolbarProbe.type = 'button'
    toolbarProbe.addEventListener('mousedown', (event) => event.preventDefault())
    document.body.appendChild(toolbarProbe)
    cleanups.push(() => toolbarProbe.remove())

    act(() => more.click())
    expect(mounted.host.querySelector('.notes-pane__menu')).not.toBeNull()

    const windowKey = vi.fn()
    window.addEventListener('keydown', windowKey)
    cleanups.push(() => window.removeEventListener('keydown', windowKey))

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(mounted.host.querySelector('.notes-pane__menu')).toBeNull()
    expect(windowKey).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(more)

    act(() => more.click())
    expect(mounted.host.querySelector('.notes-pane__menu')).not.toBeNull()
    act(() => {
      toolbarProbe.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(mounted.host.querySelector('.notes-pane__menu')).toBeNull()
  })

  it('UX-41: clampPaneWidth and PaneResizeHandle clamp to measured limits when availableMax < min', () => {
    expect(clampPaneWidth(280, { min: 261, max: 261 })).toBe(261)
    expect(clampPaneWidth(240, { min: 261, max: 261 })).toBe(261)
    expect(clampPaneWidth(500, { min: 280, max: 400 })).toBe(400)

    const protoDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.id === 'tight-parent-live' ? 580 : 0
      },
    })
    cleanups.push(() => {
      if (protoDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', protoDesc)
    })

    const onChangeLive = vi.fn()
    const live = mount(
      createElement(
        'div',
        { id: 'tight-parent-live' },
        createElement(
          'aside',
          { id: 'tight-panel-live' },
          createElement(PaneResizeHandle, {
            label: 'Resize Em',
            controls: 'tight-panel-live',
            value: 360,
            onChange: onChangeLive,
            min: 280,
            max: 700,
            defaultWidth: 360,
            direction: -1,
            maxFraction: 0.45,
            testId: 'tight-handle-live',
          }),
        ),
      ),
    )
    cleanups.push(live.unmount)

    const handle = live.host.querySelector('[data-testid="tight-handle-live"]')
    live.host.querySelector('#tight-panel-live').getBoundingClientRect = () => rect({ width: 261 })
    act(() => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(onChangeLive).toHaveBeenCalled()
    for (const [val] of onChangeLive.mock.calls) {
      expect(val).toBeLessThanOrEqual(261)
    }
  })

  it('UX-42: shouldFlipReactionTrayBelow flips near top edge and Escape restores focus', () => {
    const mounted = mount(
      createElement(
        'div',
        { className: 'chat-messages' },
        createElement(EmMessageActions, {
          message: { role: 'assistant', content: 'Hello there' },
          onReact: vi.fn(),
        }),
      ),
    )
    cleanups.push(mounted.unmount)

    const scroller = mounted.host.querySelector('.chat-messages')
    const row = mounted.host.querySelector('[data-testid="em-message-actions"]')
    const trigger = mounted.host.querySelector('[data-testid="em-react-open"]')
    scroller.getBoundingClientRect = () => rect({ top: 100, height: 400 })
    row.getBoundingClientRect = () => rect({ top: 120, height: 22 })
    expect(shouldFlipReactionTrayBelow(row)).toBe(true)

    act(() => trigger.click())
    const tray = mounted.host.querySelector('[data-testid="em-reaction-tray"]')
    expect(tray.className).toContain('em-reaction-tray--below')

    const windowKey = vi.fn()
    window.addEventListener('keydown', windowKey)
    cleanups.push(() => window.removeEventListener('keydown', windowKey))
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(mounted.host.querySelector('[data-testid="em-reaction-tray"]')).toBeNull()
    expect(windowKey).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)

    row.getBoundingClientRect = () => rect({ top: 200, height: 22 })
    expect(shouldFlipReactionTrayBelow(row)).toBe(false)
    act(() => trigger.click())
    expect(mounted.host.querySelector('[data-testid="em-reaction-tray"]').className).not.toContain('em-reaction-tray--below')
  })

  it('UX-42: EmPanel resets downNoteAt when the board thread changes', async () => {
    const convBySurface = {
      home: [{ role: 'assistant', content: 'Home reply', at: Date.now() }],
      'project-other': [{ role: 'assistant', content: 'Other reply', at: Date.now() }],
    }
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url)
      if (s.includes('/api/muse/status')) return { ok: true, json: async () => ({ muse: 'ready' }) }
      if (s.includes('/api/muse/task')) return { ok: true, json: async () => ({ task: null }) }
      if (s.includes('/api/muse/surface-conversation')) {
        const parsed = new URL(s, 'http://127.0.0.1')
        const surfaceId = parsed.searchParams.get('surfaceId') || 'home'
        return { ok: true, json: async () => ({ messages: convBySurface[surfaceId] || [] }) }
      }
      if (s.includes('/api/muse/reaction')) return { ok: true, json: async () => ({ ok: true }) }
      return { ok: true, json: async () => ({}) }
    })

    const mounted = mount(
      createElement(
        MemoryRouter,
        null,
        createElement(EmPanel, { canvasId: 'home', surfaceId: 'home', variant: 'dock', defaultOpen: true }),
      ),
    )
    cleanups.push(mounted.unmount)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    act(() => mounted.host.querySelector('[data-testid="em-react-open"]').click())
    act(() => mounted.host.querySelector('[data-testid="em-react-down"]').click())
    expect(mounted.host.querySelector('[data-testid="em-down-note"]')).not.toBeNull()

    await act(async () => {
      mounted.rerender(
        createElement(
          MemoryRouter,
          null,
          createElement(EmPanel, { canvasId: 'project-other', surfaceId: 'project-other', variant: 'dock', defaultOpen: true }),
        ),
      )
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mounted.host.querySelector('[data-testid="em-down-note"]')).toBeNull()
  })

  it('UX-43: EditionsSettings overflow Escape prevents dialog cancel and restores focus', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        editions: [{
          id: 'ed-1',
          name: 'Morning Brief',
          intent: 'Summary',
          enabled: true,
          scheduled: true,
          schedule: { time: '07:00', days: [1, 2, 3, 4, 5] },
          destination: 'Daily board',
          destinationKind: 'daily',
        }],
        legacySchedules: [],
        pendingRuns: [],
      }),
    }))

    const mounted = mount(
      createElement('dialog', { open: true }, createElement(EditionsSettings)),
    )
    cleanups.push(mounted.unmount)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const more = mounted.host.querySelector('[data-testid="settings-edition-more"]')
    act(() => more.click())
    expect(mounted.host.querySelector('.settings-ed__menu')).not.toBeNull()

    const bubbleSpy = vi.fn()
    mounted.host.addEventListener('keydown', bubbleSpy)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => {
      more.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(bubbleSpy).not.toHaveBeenCalled()
    expect(mounted.host.querySelector('.settings-ed__menu')).toBeNull()
    expect(document.activeElement).toBe(more)
  })

  it('UX-43: focusSettingsPane and SettingsShell search keep focus inside the settings pane', () => {
    const pane = document.createElement('div')
    pane.tabIndex = -1
    const row = document.createElement('div')
    row.dataset.settingId = 'canvas.background'
    const button = document.createElement('button')
    row.appendChild(button)
    pane.appendChild(row)
    document.body.appendChild(pane)
    cleanups.push(() => pane.remove())

    expect(focusSettingsPane(pane, 'canvas.background')).toBe(button)
    expect(document.activeElement).toBe(button)
    expect(focusSettingsPane(pane, 'missing.setting')).toBe(pane)
    expect(document.activeElement).toBe(pane)

    const MockPage = () => createElement(
      'div',
      null,
      createElement('div', { 'data-setting-id': 'canvas.background' }, createElement('button', { type: 'button', 'data-testid': 'bg-control' }, 'Dots')),
    )
    const pages = {
      general: () => createElement('div', null, 'General'),
      canvas: MockPage,
      em: () => createElement('div', null, 'Em'),
      skills: () => createElement('div', null, 'Skills'),
      experimental: () => createElement('div', null, 'Experimental'),
    }

    const mounted = mount(createElement(SettingsShell, { pages, ctx: { desktopApp: false, editionsEnabled: false } }))
    cleanups.push(mounted.unmount)

    const search = mounted.host.querySelector('[data-testid="settings-search"]')
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(search, 'background')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const result = mounted.host.querySelector('[data-testid="settings-result-canvas.background"]')
    expect(result).not.toBeNull()
    act(() => result.click())

    const shell = mounted.host.querySelector('[data-testid="settings-page"]')
    expect(document.activeElement).not.toBe(document.body)
    expect(shell.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(mounted.host.querySelector('[data-testid="bg-control"]'))
  })
})
