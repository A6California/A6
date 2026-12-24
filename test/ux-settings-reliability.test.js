// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiagnosticsSection } from '../src/pages/DiagnosticsSection.jsx'
import { CloudBackupSection } from '../src/pages/CloudBackupSection.jsx'
import { GeneralSettings } from '../src/pages/GeneralSettings.jsx'
import { EmMemory } from '../src/pages/EmMemory.jsx'
import { CanvasSettings } from '../src/pages/CanvasSettings.jsx'
import { DictationSettings } from '../src/pages/DictationSettings.jsx'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function mount(Component, props = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(createElement(Component, props))
  })
  return {
    host,
    unmount: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

async function flush(turns = 4) {
  await act(async () => {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve()
    }
  })
}

async function click(el) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
  })
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
  setter.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

const byTestId = (host, id) => host.querySelector(`[data-testid="${id}"]`)

let mounted = []
const originalFetch = globalThis.fetch
const originalFileReader = globalThis.FileReader

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  mounted = []
  localStorage.clear()
})

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount()
  globalThis.fetch = originalFetch
  globalThis.FileReader = originalFileReader
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('UX-90: DiagnosticsSection BetaTesterSection preserves state on error', () => {
  it('keeps betaTester checked and lastTrace intact when saveEmKeys returns an error object', async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/diagnostics/status') return jsonResponse({ enabled: false })
      if (url === '/api/cloud/status') return jsonResponse({ connected: true })
      if (url === '/api/muse/status') {
        return jsonResponse({ betaTester: true, lastTrace: { sent: true, steps: 4 } })
      }
      if (url === '/api/muse/keys' && init?.method === 'POST') {
        return jsonResponse({ error: 'Disk full' }, 500)
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DiagnosticsSection)
    mounted.push(view)
    await flush()

    const toggle = byTestId(view.host, 'beta-tester-enabled')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(byTestId(view.host, 'beta-tester-last').textContent).toContain('Last turn sent, 4 steps.')

    await click(toggle)
    await flush()

    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(byTestId(view.host, 'beta-tester-last').textContent).toContain('Last turn sent, 4 steps.')
    const alert = view.host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Disk full')
  })

  it('shows an error with Retry instead of hiding or flipping off when initial status load returns an error', async () => {
    let emCalls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/diagnostics/status') return jsonResponse({ enabled: false })
      if (url === '/api/cloud/status') return jsonResponse({ connected: true })
      if (url === '/api/muse/status') {
        emCalls += 1
        if (emCalls === 1) return jsonResponse({ error: 'Runtime busy' }, 500)
        return jsonResponse({ betaTester: true, lastTrace: null })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DiagnosticsSection)
    mounted.push(view)
    await flush()

    expect(byTestId(view.host, 'beta-tester-enabled')).toBeNull()
    expect(byTestId(view.host, 'beta-tester-error')?.textContent).toContain('Runtime busy')
    const retry = byTestId(view.host, 'beta-tester-retry')
    expect(retry).not.toBeNull()

    await click(retry)
    await flush()

    expect(byTestId(view.host, 'beta-tester-enabled')?.getAttribute('aria-checked')).toBe('true')
    expect(byTestId(view.host, 'beta-tester-error')).toBeNull()
  })
})

describe('UX-96: DiagnosticsSection separates saving from sending and stays visible offline', () => {
  it('does not show Sending… while toggling diagnostics, only while Send now is pending', async () => {
    const toggleReq = deferred()
    const sendReq = deferred()
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/diagnostics/status') {
        return jsonResponse({ enabled: true, origin: 'https://beta.a6.dev', lastRun: null })
      }
      if (url === '/api/cloud/status') return jsonResponse({ connected: true })
      if (url === '/api/muse/status') return jsonResponse({ betaTester: false })
      if (url === '/api/diagnostics/settings' && init?.method === 'POST') return toggleReq.promise
      if (url === '/api/diagnostics/send-now' && init?.method === 'POST') return sendReq.promise
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DiagnosticsSection)
    mounted.push(view)
    await flush()

    const toggle = byTestId(view.host, 'diagnostics-enabled')
    const sendBtn = byTestId(view.host, 'diagnostics-send-now')
    expect(sendBtn.textContent).toBe('Send now')

    await click(toggle)
    expect(sendBtn.disabled).toBe(true)
    expect(sendBtn.textContent).toBe('Send now')

    await act(async () => {
      toggleReq.resolve(jsonResponse({ enabled: true, origin: 'https://beta.a6.dev', lastRun: null }))
    })
    await flush()
    expect(sendBtn.disabled).toBe(false)

    await click(sendBtn)
    expect(sendBtn.disabled).toBe(true)
    expect(sendBtn.textContent).toBe('Sending…')

    await act(async () => {
      sendReq.resolve(jsonResponse({ sent: 1, lastRun: null }))
    })
    await flush()
    expect(sendBtn.textContent).toBe('Send now')
  })

  it('keeps Help improve A6 visible with an error and Retry button when status load fails', async () => {
    let diagCalls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/diagnostics/status') {
        diagCalls += 1
        if (diagCalls === 1) return jsonResponse({ error: 'Diagnostics offline' }, 500)
        return jsonResponse({ enabled: false, origin: 'https://beta.a6.dev', lastRun: null })
      }
      if (url === '/api/cloud/status') return jsonResponse({ connected: true })
      if (url === '/api/muse/status') return jsonResponse({ betaTester: false })
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DiagnosticsSection)
    mounted.push(view)
    await flush()

    expect(view.host.textContent).toContain('Help improve A6')
    expect(byTestId(view.host, 'diagnostics-load-error')?.textContent).toContain('Diagnostics offline')
    const retry = byTestId(view.host, 'diagnostics-retry')
    expect(retry).not.toBeNull()

    await click(retry)
    await flush()

    expect(byTestId(view.host, 'diagnostics-enabled')).not.toBeNull()
    expect(byTestId(view.host, 'diagnostics-load-error')).toBeNull()
  })
})

describe('UX-91: CloudBackupSection preserves status on transient poll failure and guards Disconnect', () => {
  it('keeps progress visible, shows Retry error, continues polling, and disables Disconnect while running', async () => {
    vi.useFakeTimers()
    let calls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/cloud/status') {
        calls += 1
        if (calls === 1) {
          return jsonResponse({
            connected: true,
            running: true,
            nightly: true,
            progress: { done: 2, total: 5, current: 'Home' },
          })
        }
        if (calls === 2) return jsonResponse({ error: 'Temporary hiccup' }, 500)
        if (calls === 3) {
          return jsonResponse({
            connected: true,
            running: true,
            nightly: true,
            progress: { done: 4, total: 5, current: 'Notes' },
          })
        }
        return jsonResponse({
          connected: true,
          running: false,
          nightly: true,
          progress: null,
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(CloudBackupSection)
    mounted.push(view)
    await flush()

    expect(byTestId(view.host, 'cloud-progress')).not.toBeNull()
    const disconnectBtn = byTestId(view.host, 'cloud-disconnect')
    expect(disconnectBtn.disabled).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await flush()

    expect(byTestId(view.host, 'cloud-progress')).not.toBeNull()
    expect(byTestId(view.host, 'cloud-status-error')?.textContent).toContain('Temporary hiccup')
    expect(byTestId(view.host, 'cloud-retry')).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await flush()

    expect(view.host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('4')
    expect(byTestId(view.host, 'cloud-status-error')).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    await flush()

    expect(byTestId(view.host, 'cloud-disconnect').disabled).toBe(false)
  })
})

describe('UX-92: GeneralSettings avoids stale name clobber and surfaces errors', () => {
  it('sends only avatarDataUrl patch when FileReader finishes after a concurrent name save', async () => {
    const readers = []
    globalThis.FileReader = class MockFileReader {
      constructor() {
        this.result = null
        this.onload = null
        this.onerror = null
        readers.push(this)
      }
      readAsDataURL() {}
    }

    const posts = []
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/profile' && !init?.method) {
        return jsonResponse({ name: 'OldName', customName: true, avatarUrl: null })
      }
      if (url === '/api/profile' && init?.method === 'POST') {
        const body = JSON.parse(init.body)
        posts.push(body)
        return jsonResponse({
          ok: true,
          name: body.name ?? 'NewName',
          customName: true,
          avatarUrl: body.avatarDataUrl ? '/a6-asset/abc' : null,
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(GeneralSettings)
    mounted.push(view)
    await flush()

    const fileInput = byTestId(view.host, 'settings-avatar-input')
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['img'], 'avatar.png', { type: 'image/png' })],
    })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(readers).toHaveLength(1)

    const nameInput = byTestId(view.host, 'settings-display-name')
    await act(async () => {
      nameInput.focus()
      setInputValue(nameInput, 'NewName')
      nameInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
      nameInput.blur()
    })
    await flush()

    expect(posts[0]).toEqual({ name: 'NewName' })
    expect(nameInput.value).toBe('NewName')

    await act(async () => {
      readers[0].result = 'data:image/png;base64,AAAA'
      readers[0].onload()
    })
    await flush()

    expect(posts[1]).toEqual({ avatarDataUrl: 'data:image/png;base64,AAAA' })
    expect(posts[1].name).toBeUndefined()
    expect(nameInput.value).toBe('NewName')
  })

  it('shows an error alert when FileReader fails', async () => {
    const readers = []
    globalThis.FileReader = class MockFileReader {
      constructor() {
        this.onload = null
        this.onerror = null
        readers.push(this)
      }
      readAsDataURL() {}
    }

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/profile') return jsonResponse({ name: 'Espen', customName: true, avatarUrl: null })
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(GeneralSettings)
    mounted.push(view)
    await flush()

    const fileInput = byTestId(view.host, 'settings-avatar-input')
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['img'], 'bad.png', { type: 'image/png' })],
    })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      readers[0].onerror()
    })
    await flush()

    expect(view.host.querySelector('[role="alert"]')?.textContent).toMatch(/could not read/i)
  })

  it('surfaces an error when initial GET /api/profile returns non-OK', async () => {
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/profile') return jsonResponse({ error: 'Profile unreadable' }, 500)
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(GeneralSettings)
    mounted.push(view)
    await flush()

    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Profile unreadable')
  })
})

describe('UX-93: EmMemory distinguishes load failure from empty and tracks concurrent deletes', () => {
  it('shows error with Retry instead of Nothing saved when initial load fails', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/memory?kind=facts') {
        calls += 1
        if (calls === 1) return jsonResponse({ error: 'Store down' }, 500)
        return jsonResponse({ items: [] })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(EmMemory)
    mounted.push(view)
    await flush()

    expect(view.host.textContent).not.toContain('Nothing saved.')
    expect(byTestId(view.host, 'settings-memory-error')).not.toBeNull()
    const retry = byTestId(view.host, 'settings-memory-retry')
    expect(retry).not.toBeNull()

    await click(retry)
    await flush()

    expect(byTestId(view.host, 'settings-memory-error')).toBeNull()
    expect(view.host.textContent).toContain('Nothing saved.')
  })

  it('keeps Fact B delete disabled when Fact A delete settles first', async () => {
    const d1 = deferred()
    const d2 = deferred()
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/memory?kind=facts') {
        return jsonResponse({
          items: [
            { id: 'm1', content: 'Fact A', createdAt: '2026-10-01T00:00:00Z' },
            { id: 'm2', content: 'Fact B', createdAt: '2026-10-02T00:00:00Z' },
          ],
        })
      }
      if (url === '/api/memory/m1' && init?.method === 'DELETE') return d1.promise
      if (url === '/api/memory/m2' && init?.method === 'DELETE') return d2.promise
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(EmMemory)
    mounted.push(view)
    await flush()

    const buttons = () => view.host.querySelectorAll('[data-testid="settings-memory-delete"]')
    expect(buttons()).toHaveLength(2)

    await click(buttons()[0])
    await click(buttons()[1])
    expect(buttons()[0].disabled).toBe(true)
    expect(buttons()[0].textContent).toBe('Deleting…')
    expect(buttons()[1].disabled).toBe(true)
    expect(buttons()[1].textContent).toBe('Deleting…')

    await act(async () => {
      d1.resolve(jsonResponse({ ok: true }))
    })
    await flush()

    expect(buttons()).toHaveLength(1)
    expect(buttons()[0].disabled).toBe(true)
    expect(buttons()[0].textContent).toBe('Deleting…')

    await act(async () => {
      d2.resolve(jsonResponse({ ok: true }))
    })
    await flush()

    expect(buttons()).toHaveLength(0)
  })
})

describe('UX-94: CanvasSettings rolls back colorPicker localStorage and checks GET status', () => {
  it('rolls back localStorage colorPicker mode when POST /api/canvas/defaults fails', async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/canvas/defaults' && !init?.method) return jsonResponse({ defaults: {} })
      if (url === '/api/canvas/defaults' && init?.method === 'POST') {
        return jsonResponse({ error: 'Save failed' }, 500)
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(CanvasSettings)
    mounted.push(view)
    await flush()

    const picker = byTestId(view.host, 'canvas-default-color-picker')
    expect(picker.value).toBe('grid')
    expect(localStorage.getItem('a6:color-picker-mode:v1')).toBe('grid')

    await act(async () => {
      setSelectValue(picker, 'sliders')
    })
    await flush()

    expect(picker.value).toBe('grid')
    expect(localStorage.getItem('a6:color-picker-mode:v1')).toBe('grid')
    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Save failed')
  })

  it('does not reset UI or localStorage to built-in defaults when initial GET returns 500', async () => {
    localStorage.setItem('a6:color-picker-mode:v1', 'sliders')
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/canvas/defaults') return jsonResponse({ error: 'Config unreadable' }, 500)
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(CanvasSettings)
    mounted.push(view)
    await flush()

    expect(byTestId(view.host, 'canvas-default-color-picker')).toBeNull()
    expect(localStorage.getItem('a6:color-picker-mode:v1')).toBe('sliders')
    expect(byTestId(view.host, 'canvas-defaults-error')?.textContent).toContain('Config unreadable')
    expect(byTestId(view.host, 'canvas-defaults-retry')).not.toBeNull()
  })

  it('preserves last confirmed defaults when both POST and rollback GET fail with 500', async () => {
    let getCalls = 0
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/canvas/defaults' && !init?.method) {
        getCalls += 1
        if (getCalls === 1) {
          return jsonResponse({ defaults: { arrow: { routing: 'elbow' }, board: { colorPicker: 'sliders' } } })
        }
        return jsonResponse({ error: 'Read failed' }, 500)
      }
      if (url === '/api/canvas/defaults' && init?.method === 'POST') {
        return jsonResponse({ error: 'Save failed' }, 500)
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(CanvasSettings)
    mounted.push(view)
    await flush()

    const picker = byTestId(view.host, 'canvas-default-color-picker')
    const routing = byTestId(view.host, 'canvas-default-arrow-path')
    expect(picker.value).toBe('sliders')
    expect(routing.value).toBe('elbow')

    await act(async () => {
      setSelectValue(picker, 'grid')
    })
    await flush()

    expect(routing.value).toBe('elbow')
    expect(picker.value).toBe('sliders')
    expect(localStorage.getItem('a6:color-picker-mode:v1')).toBe('sliders')
  })
})

describe('UX-95: DictationSettings clears error on poll recovery, sequences polls, and clamps pct', () => {
  it('clears error once a subsequent refresh poll succeeds', async () => {
    vi.useFakeTimers()
    let calls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/dictation/status') {
        calls += 1
        if (calls === 1) {
          return jsonResponse({
            enabled: true,
            model: { state: 'downloading', receivedBytes: 100, totalBytes: 1000, source: 'HF' },
            settings: { cleanup: true },
          })
        }
        if (calls === 2) return jsonResponse({ error: 'Status hiccup' }, 500)
        return jsonResponse({
          enabled: true,
          model: { state: 'downloading', receivedBytes: 500, totalBytes: 1000, source: 'HF' },
          settings: { cleanup: true },
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DictationSettings)
    mounted.push(view)
    await flush()

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    await flush()
    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Status hiccup')

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    await flush()
    expect(view.host.querySelector('[role="alert"]')).toBeNull()
  })

  it('ignores an older in-flight poll after Cancel so state stays missing', async () => {
    vi.useFakeTimers()
    const stalePoll = deferred()
    let statusCalls = 0
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/dictation/status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return jsonResponse({
            enabled: true,
            model: { state: 'downloading', receivedBytes: 200, totalBytes: 1000, source: 'HF' },
            settings: { cleanup: true },
          })
        }
        if (statusCalls === 2) return stalePoll.promise
        return jsonResponse({
          enabled: true,
          model: { state: 'missing', receivedBytes: 0, totalBytes: 1000, source: 'HF' },
          settings: { cleanup: true },
        })
      }
      if (url === '/api/dictation/model/cancel' && init?.method === 'POST') {
        return jsonResponse({
          enabled: true,
          model: { state: 'missing', receivedBytes: 0, totalBytes: 1000, source: 'HF' },
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DictationSettings)
    mounted.push(view)
    await flush()

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    await flush()

    const cancelBtn = [...view.host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    expect(cancelBtn).toBeDefined()
    await click(cancelBtn)
    await flush()
    expect(byTestId(view.host, 'dictation-model-status').textContent).toContain('Not downloaded')

    await act(async () => {
      stalePoll.resolve(jsonResponse({
        enabled: true,
        model: { state: 'downloading', receivedBytes: 900, totalBytes: 1000, source: 'HF' },
        settings: { cleanup: true },
      }))
    })
    await flush()

    expect(byTestId(view.host, 'dictation-model-status').textContent).toContain('Not downloaded')
  })

  it('ignores an older in-flight refresh after Remove so state stays missing', async () => {
    const staleReady = deferred()
    let statusCalls = 0
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/dictation/status') {
        statusCalls += 1
        if (statusCalls === 1) {
          return jsonResponse({
            enabled: true,
            model: { state: 'ready', receivedBytes: 1000, totalBytes: 1000, source: 'HF' },
            settings: { cleanup: true },
          })
        }
        if (statusCalls === 2) return staleReady.promise
        return jsonResponse({
          enabled: true,
          model: { state: 'missing', receivedBytes: 0, totalBytes: 1000, source: 'HF' },
          settings: { cleanup: false },
        })
      }
      if (url === '/api/dictation/settings' && init?.method === 'POST') {
        return jsonResponse({ cleanup: false })
      }
      if (url === '/api/dictation/model' && init?.method === 'DELETE') {
        return jsonResponse({
          enabled: true,
          model: { state: 'missing', receivedBytes: 0, totalBytes: 1000, source: 'HF' },
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    const view = mount(DictationSettings)
    mounted.push(view)
    await flush()

    // Trigger an in-flight status refresh before clicking Remove.
    await click(byTestId(view.host, 'dictation-cleanup'))
    await flush()
    expect(statusCalls).toBe(2)

    await click(byTestId(view.host, 'dictation-remove'))
    await flush()
    expect(byTestId(view.host, 'dictation-model-status').textContent).toContain('Not downloaded')

    await act(async () => {
      staleReady.resolve(jsonResponse({
        enabled: true,
        model: { state: 'ready', receivedBytes: 1000, totalBytes: 1000, source: 'HF' },
        settings: { cleanup: false },
      }))
    })
    await flush()

    expect(byTestId(view.host, 'dictation-model-status').textContent).toContain('Not downloaded')
  })

  it('clamps progress bar width and aria-valuenow to [0, 100]', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({
      enabled: true,
      model: { state: 'downloading', receivedBytes: 1500, totalBytes: 1000, source: 'HF' },
      settings: { cleanup: true },
    }))

    const overView = mount(DictationSettings)
    mounted.push(overView)
    await flush()

    expect(overView.host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('100')
    expect(overView.host.querySelector('.settings-progress__fill')?.style.width).toBe('100%')

    globalThis.fetch = vi.fn(async () => jsonResponse({
      enabled: true,
      model: { state: 'downloading', receivedBytes: -50, totalBytes: 1000, source: 'HF' },
      settings: { cleanup: true },
    }))

    const underView = mount(DictationSettings)
    mounted.push(underView)
    await flush()

    expect(underView.host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0')
    expect(underView.host.querySelector('.settings-progress__fill')?.style.width).toBe('0%')
  })
})
