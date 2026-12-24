import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WelcomeCard } from '../src/components/WelcomeCard.jsx'

function createEmitter() {
  const listeners = new Map()
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    once(event, fn) {
      const wrapped = (...args) => {
        const list = listeners.get(event) || []
        listeners.set(event, list.filter((item) => item !== wrapped))
        return fn(...args)
      }
      this.on(event, wrapped)
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) || [])]) fn(...args)
    },
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

function findMenuItem(template, label) {
  for (const menu of template) {
    if (!menu?.submenu) continue
    for (const item of menu.submenu) {
      if (item?.label === label) return item
    }
  }
  return null
}

describe('WelcomeCard focus trap and restoration (UX-86)', () => {
  let dom
  let savedGlobals
  let originalGetClientRects

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>')
    savedGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      HTMLDialogElement: globalThis.HTMLDialogElement,
      KeyboardEvent: globalThis.KeyboardEvent,
      Node: globalThis.Node,
      navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.HTMLDialogElement = dom.window.HTMLDialogElement
    globalThis.KeyboardEvent = dom.window.KeyboardEvent
    globalThis.Node = dom.window.Node
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    originalGetClientRects = dom.window.HTMLElement.prototype.getClientRects
    dom.window.HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true
    }
    dom.window.HTMLDialogElement.prototype.close = function close() {
      this.open = false
    }
    dom.window.HTMLElement.prototype.getClientRects = () => [{}]
  })

  afterEach(() => {
    dom.window.HTMLElement.prototype.getClientRects = originalGetClientRects
    dom.window.close()
    globalThis.window = savedGlobals.window
    globalThis.document = savedGlobals.document
    globalThis.HTMLElement = savedGlobals.HTMLElement
    globalThis.HTMLDialogElement = savedGlobals.HTMLDialogElement
    globalThis.KeyboardEvent = savedGlobals.KeyboardEvent
    globalThis.Node = savedGlobals.Node
    if (savedGlobals.navigator) {
      Object.defineProperty(globalThis, 'navigator', savedGlobals.navigator)
    } else {
      delete globalThis.navigator
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedGlobals.IS_REACT_ACT_ENVIRONMENT
    vi.restoreAllMocks()
  })

  function mountWelcomeCard(props = {}) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => {
      root.render(createElement(WelcomeCard, { mode: 'welcome', onDismiss: vi.fn(), ...props }))
    })
    return {
      host,
      dialog: host.querySelector('[data-testid="welcome-card"]'),
      closeBtn: host.querySelector('[data-testid="welcome-card-close"]'),
      ctaBtn: host.querySelector('[data-testid="welcome-card-cta"]'),
      unmount: () => {
        act(() => root.unmount())
        host.remove()
      },
    }
  }

  it('wraps Shift+Tab from the initially focused dialog to the last control', () => {
    const { dialog, ctaBtn, unmount } = mountWelcomeCard()
    expect(document.activeElement).toBe(dialog)

    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    act(() => {
      dialog.dispatchEvent(event)
    })

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(ctaBtn)
    unmount()
  })

  it('moves Tab from the initially focused dialog to the first control', () => {
    const { dialog, closeBtn, unmount } = mountWelcomeCard()
    expect(document.activeElement).toBe(dialog)

    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
    act(() => {
      dialog.dispatchEvent(event)
    })

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeBtn)
    unmount()
  })

  it('restores focus to the previous element with preventScroll: true on unmount', () => {
    const opener = document.createElement('button')
    opener.textContent = 'Open'
    document.body.appendChild(opener)
    opener.focus()
    const focusSpy = vi.spyOn(opener, 'focus')

    const { unmount } = mountWelcomeCard()
    unmount()

    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
  })
})

describe('desktop/main.js window lifecycle guards (UX-81)', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })

  afterEach(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    }
    vi.resetModules()
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  async function bootDesktopMain({ isPackaged = false, shellOpenPathResult = '', downloadImpl = null } = {}) {
    vi.resetModules()
    const windows = []
    const appEmitter = createEmitter()
    let capturedMenuTemplate = null

    const assertAlive = (win) => {
      if (win._state.destroyed) throw new Error('Object has been destroyed')
    }

    class FakeBrowserWindow {
      constructor() {
        const emitter = createEmitter()
        const wcEmitter = createEmitter()
        const state = { destroyed: false, visible: false, minimized: false, fullScreen: false, focused: false }
        this._state = state
        this.on = emitter.on.bind(emitter)
        this.once = emitter.once.bind(emitter)
        this.emit = emitter.emit.bind(emitter)
        this.webContents = {
          on: wcEmitter.on.bind(wcEmitter),
          once: wcEmitter.once.bind(wcEmitter),
          emit: wcEmitter.emit.bind(wcEmitter),
          getUserAgent: vi.fn(() => 'Mozilla/5.0 Electron/45.5.0'),
          setUserAgent: vi.fn(),
          send: vi.fn(() => assertAlive(this)),
        }
        this.setTitle = vi.fn(() => assertAlive(this))
        this.loadURL = vi.fn(() => assertAlive(this))
        this.isDestroyed = vi.fn(() => state.destroyed)
        this.isVisible = vi.fn(() => { assertAlive(this); return state.visible })
        this.isMinimized = vi.fn(() => { assertAlive(this); return state.minimized })
        this.isFullScreen = vi.fn(() => { assertAlive(this); return state.fullScreen })
        this.isFocused = vi.fn(() => { assertAlive(this); return state.focused })
        this.show = vi.fn(() => { assertAlive(this); state.visible = true })
        this.restore = vi.fn(() => { assertAlive(this); state.minimized = false })
        this.focus = vi.fn(() => { assertAlive(this); state.focused = true })
        this.setProgressBar = vi.fn(() => assertAlive(this))
        this.destroy = () => {
          state.destroyed = true
          this.emit('closed')
        }
        windows.push(this)
      }

      static getAllWindows() {
        return windows.filter((w) => !w._state.destroyed)
      }
    }

    const app = {
      name: 'A6',
      isPackaged,
      requestSingleInstanceLock: vi.fn(() => true),
      on: appEmitter.on.bind(appEmitter),
      once: appEmitter.once.bind(appEmitter),
      emit: appEmitter.emit.bind(appEmitter),
      whenReady: vi.fn(() => Promise.resolve()),
      setName: vi.fn(),
      setAboutPanelOptions: vi.fn(),
      getPath: vi.fn((key) => `/tmp/a6-test-${key}`),
      getAppPath: vi.fn(() => '/tmp/a6-test-app'),
      quit: vi.fn(),
      relaunch: vi.fn(),
    }

    const dialog = {
      showErrorBox: vi.fn(),
      showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })),
    }
    const shell = {
      openPath: vi.fn(() => Promise.resolve(shellOpenPathResult)),
      openExternal: vi.fn(() => Promise.resolve()),
    }
    const Menu = {
      buildFromTemplate: vi.fn((template) => {
        capturedMenuTemplate = template
        return { popup: vi.fn() }
      }),
      setApplicationMenu: vi.fn(),
      sendActionToFirstResponder: vi.fn(),
    }
    const recordError = vi.fn()
    const stageAndSwap = vi.fn(() => Promise.resolve())
    const downloadUpdate = vi.fn(downloadImpl || (async (found, opts) => {
      opts.onProgress?.(0.5)
      return { zipPath: '/tmp/a6-update.zip' }
    }))

    vi.doMock('electron', () => ({
      app,
      BrowserWindow: FakeBrowserWindow,
      Menu,
      Notification: Object.assign(vi.fn(), { isSupported: () => false }),
      dialog,
      ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
      session: { defaultSession: {} },
      shell,
      systemPreferences: {},
    }))
    vi.doMock('../src/desktop/stdio.js', () => ({ ignoreBrokenPipe: vi.fn() }))
    vi.doMock('../src/lib/error-journal.js', () => ({ installProcessCapture: vi.fn(), recordError }))
    vi.doMock('../src/commands/init.js', () => ({ initVault: vi.fn(async () => ({ created: false })) }))
    vi.doMock('../src/vault/welcome-board.js', () => ({ seedWelcomeBoard: vi.fn(async () => null) }))
    vi.doMock('../src/desktop/runtime.js', () => ({
      resolveDesktopVault: vi.fn(() => '/tmp/a6-test-vault'),
      connectDesktopRuntime: vi.fn(async () => ({
        mode: 'embedded',
        url: 'http://127.0.0.1:7499/home',
        vaultRoot: '/tmp/a6-test-vault',
        close: vi.fn(async () => {}),
      })),
    }))
    vi.doMock('../src/desktop/job-notify.js', () => ({
      desktopJobNotification: vi.fn(() => null),
      watchRuntimeEvents: vi.fn(() => vi.fn()),
    }))
    vi.doMock('../src/desktop/permissions.js', () => ({ installPermissionHandlers: vi.fn() }))
    vi.doMock('../src/desktop/navigation.js', () => ({ guardWindowNavigation: vi.fn() }))
    vi.doMock('../src/desktop/native-screenshot.js', () => ({
      captureNativeWindow: vi.fn(),
      resolveScreenshotPath: vi.fn(() => ''),
    }))
    vi.doMock('../src/runtime/serve.js', () => ({ startServer: vi.fn() }))
    vi.doMock('../src/desktop/updates.js', () => ({
      appBundlePath: vi.fn(() => '/Applications/A6.app'),
      applyCheckoutUpdate: vi.fn(),
      bundleBlocker: vi.fn(async () => ''),
      checkCheckoutUpdate: vi.fn(async () => ({ kind: 'up-to-date' })),
      checkForAppUpdate: vi.fn(async () => ({
        kind: 'update',
        version: '0.2.0',
        notes: 'Notes',
        zip: { size: 1_000_000, url: 'https://example.invalid/a6.zip' },
      })),
      downloadUpdate,
      stageAndSwap,
    }))

    await import('../desktop/main.js')
    await flushMicrotasks(12)

    return {
      app,
      dialog,
      shell,
      recordError,
      stageAndSwap,
      downloadUpdate,
      windows,
      getMenuTemplate: () => capturedMenuTemplate,
    }
  }

  it('guards Settings… menu click after the main window closes', async () => {
    const ctx = await bootDesktopMain()
    expect(ctx.windows).toHaveLength(1)
    const win = ctx.windows[0]
    win.destroy()

    const settingsItem = findMenuItem(ctx.getMenuTemplate(), 'Settings…')
    expect(settingsItem).toBeTruthy()
    expect(() => settingsItem.click()).not.toThrow()
    expect(win.webContents.send).not.toHaveBeenCalled()
  })

  it('guards publishFullScreen when the window is destroyed', async () => {
    const ctx = await bootDesktopMain()
    const win = ctx.windows[0]
    win._state.destroyed = true

    expect(() => win.emit('enter-full-screen')).not.toThrow()
    expect(win.webContents.send).not.toHaveBeenCalled()
  })

  it('second-instance focuses an alive window and reopens a closed window safely', async () => {
    const ctx = await bootDesktopMain()
    const first = ctx.windows[0]
    first._state.minimized = true

    ctx.app.emit('second-instance')
    expect(first.restore).toHaveBeenCalledTimes(1)
    expect(first.show).toHaveBeenCalledTimes(1)
    expect(first.focus).toHaveBeenCalledTimes(1)

    first.destroy()
    expect(() => ctx.app.emit('second-instance')).not.toThrow()
    expect(ctx.windows).toHaveLength(2)
    expect(ctx.windows[1].loadURL).toHaveBeenCalledWith('http://127.0.0.1:7499/home')
  })

  it('reveals a hidden window and reports main-frame did-fail-load errors (ignoring aborted/subframe)', async () => {
    const ctx = await bootDesktopMain()
    const win = ctx.windows[0]

    // Aborted load (-3) and subframe errors are ignored.
    win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://127.0.0.1:7499/home', true)
    win.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:7499/sub', false)
    expect(win.show).not.toHaveBeenCalled()
    expect(ctx.dialog.showErrorBox).not.toHaveBeenCalled()

    // Real main-frame failure reveals the window, logs error, and shows an error box.
    win.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:7499/home', true)
    expect(win.show).toHaveBeenCalledTimes(1)
    expect(ctx.dialog.showErrorBox).toHaveBeenCalledTimes(1)
    expect(ctx.recordError).toHaveBeenCalledWith(
      '/tmp/a6-test-vault',
      expect.objectContaining({ source: 'window-did-fail-load', name: 'DidFailLoad' }),
      expect.anything(),
    )
  })

  it('logs a warning when shell.openPath returns an error string from the Open Vault menu', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = await bootDesktopMain({ shellOpenPathResult: 'Permission denied' })

    const openVaultItem = findMenuItem(ctx.getMenuTemplate(), 'Open Vault in Finder')
    expect(openVaultItem).toBeTruthy()
    openVaultItem.click()
    await flushMicrotasks(6)

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Permission denied'))
  })

  it('installAndQuit completes and calls app.quit() even if the window closes mid-download', async () => {
    let ctx
    ctx = await bootDesktopMain({
      isPackaged: true,
      downloadImpl: async (_found, opts) => {
        ctx.windows[0].destroy()
        opts.onProgress?.(0.5)
        return { zipPath: '/tmp/a6-update.zip' }
      },
    })

    const updateItem = findMenuItem(ctx.getMenuTemplate(), 'Check for Updates…')
    expect(updateItem).toBeTruthy()
    updateItem.click()
    await flushMicrotasks(20)

    expect(ctx.stageAndSwap).toHaveBeenCalledTimes(1)
    expect(ctx.app.quit).toHaveBeenCalledTimes(1)
    // Only the confirmation dialog ran; no error dialog from setProgressBar on a destroyed window.
    expect(ctx.dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })
})
