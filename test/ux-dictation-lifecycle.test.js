// @vitest-environment jsdom
import { act, createElement, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 A6Desktop/1.0.0'
Object.defineProperty(globalThis.navigator, 'userAgent', { value: DESKTOP_UA, configurable: true })

const captureMock = vi.hoisted(() => ({
  impl: null,
  actual: null,
}))

vi.mock('../src/dictation/capture.js', async (importOriginal) => {
  const actual = await importOriginal()
  captureMock.actual = actual
  return {
    ...actual,
    startCapture: vi.fn((opts) => (captureMock.impl ? captureMock.impl(opts) : actual.startCapture(opts))),
  }
})

const { dictationApi } = await import('../src/dictation/api.js')
const { startCapture: mockStartCapture } = await import('../src/dictation/capture.js')
const {
  cancel,
  dismiss,
  download,
  start,
  stop,
  useDictation,
} = await import('../src/dictation/controller.js')
const {
  ops,
  registerTarget,
  targetById,
  useTextDictationTarget,
} = await import('../src/dictation/targets.js')
const { DictationPill } = await import('../src/components/DictationPill.jsx')

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeTextareaTarget(id = 'em:unit', value = '') {
  const el = document.body.appendChild(document.createElement('textarea'))
  el.value = value
  el.setSelectionRange(value.length, value.length)
  const target = {
    id,
    kind: 'text',
    label: 'Em',
    getElement: () => el,
    setValue: vi.fn((next) => { el.value = next }),
  }
  const unregister = registerTarget(target)
  return { el, target, unregister }
}

function flushMicrotasks() {
  return new Promise((resolve) => { queueMicrotask(() => queueMicrotask(resolve)) })
}

let cleanups = []
let root = null
let host = null
let origRaf = globalThis.requestAnimationFrame
let origExecCommand = document.execCommand

beforeEach(() => {
  cleanups = []
  captureMock.impl = () => Promise.resolve({ stop: vi.fn(() => Promise.resolve()) })
  mockStartCapture.mockClear()
  vi.restoreAllMocks()
  document.execCommand = undefined
  useDictation.setState({
    status: { enabled: true, model: { state: 'ready', receivedBytes: 1, totalBytes: 1 } },
    phase: 'idle',
    error: '',
    notice: '',
    level: 0,
    hold: false,
    target: null,
    live: null,
    last: null,
    rescued: '',
  })
})

afterEach(async () => {
  await cancel().catch(() => {})
  if (root) {
    await act(async () => {
      dismiss()
      root.unmount()
    })
    root = null
  } else {
    dismiss()
  }
  host?.remove()
  host = null
  while (cleanups.length) cleanups.pop()()
  document.body.innerHTML = ''
  globalThis.requestAnimationFrame = origRaf
  document.execCommand = origExecCommand
  vi.useRealTimers()
})

describe('UX-118: dictation controller lifecycle', () => {
  it('ignores double-Escape and double-stop while finishing and preserves the transcript', async () => {
    const { el, target, unregister } = makeTextareaTarget('em:finish')
    cleanups.push(unregister)
    const cleanupGate = deferred()

    vi.spyOn(dictationApi, 'status').mockResolvedValue({ enabled: true, model: { state: 'ready' } })
    vi.spyOn(dictationApi, 'start').mockResolvedValue({ id: 'sess-1' })
    const stopSpy = vi.spyOn(dictationApi, 'stop').mockResolvedValue({ text: 'um hello' })
    const cancelSpy = vi.spyOn(dictationApi, 'cancel').mockResolvedValue({})
    vi.spyOn(dictationApi, 'cleanup').mockReturnValue(cleanupGate.promise)

    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length }

    await start(target)
    expect(useDictation.getState().phase).toBe('listening')

    const bubbleSpy = vi.fn()
    window.addEventListener('keydown', bubbleSpy)
    cleanups.push(() => window.removeEventListener('keydown', bubbleSpy))

    const esc1 = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
    window.dispatchEvent(esc1)
    expect(esc1.defaultPrevented).toBe(true)

    await flushMicrotasks()
    await flushMicrotasks()
    expect(useDictation.getState().phase).toBe('finishing')
    expect(stopSpy).toHaveBeenCalledTimes(1)

    const esc2 = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
    window.dispatchEvent(esc2)
    const secondStop = stop()
    await flushMicrotasks()

    expect(esc2.defaultPrevented).toBe(true)
    expect(bubbleSpy).not.toHaveBeenCalled()
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(useDictation.getState().phase).toBe('finishing')

    cleanupGate.resolve({ text: 'Hello.', raw: 'um hello', via: 'em' })
    await secondStop
    await vi.waitFor(() => expect(rafQueue.length).toBeGreaterThan(0))
    while (rafQueue.length) rafQueue.shift()()
    await vi.waitFor(() => expect(useDictation.getState().phase).toBe('idle'))

    expect(el.value).toBe('Hello.')
  })

  it('ignores double-stop while start() is still initializing', async () => {
    const { target, unregister } = makeTextareaTarget('em:starting')
    cleanups.push(unregister)
    const startGate = deferred()

    vi.spyOn(dictationApi, 'status').mockResolvedValue({ enabled: true, model: { state: 'ready' } })
    vi.spyOn(dictationApi, 'start').mockReturnValue(startGate.promise)
    const stopSpy = vi.spyOn(dictationApi, 'stop').mockResolvedValue({ text: '' })

    const starting = start(target)
    await flushMicrotasks()
    const s1 = stop()
    const s2 = stop()

    startGate.resolve({ id: 'sess-early' })
    await Promise.all([starting, s1, s2])

    expect(stopSpy).toHaveBeenCalledTimes(1)
  })

  it('does not clobber a back-to-back recording when the previous insert finishes after rAF', async () => {
    const { target: t1, unregister: unreg1 } = makeTextareaTarget('em:r1', '')
    const { target: t2, unregister: unreg2 } = makeTextareaTarget('em:r2', '')
    cleanups.push(unreg1, unreg2)

    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length }

    vi.spyOn(dictationApi, 'status').mockResolvedValue({ enabled: true, model: { state: 'ready' } })
    vi.spyOn(dictationApi, 'start')
      .mockResolvedValueOnce({ id: 'sess-r1' })
      .mockResolvedValueOnce({ id: 'sess-r2' })
    vi.spyOn(dictationApi, 'stop').mockResolvedValue({ text: 'um one' })
    vi.spyOn(dictationApi, 'cleanup').mockResolvedValue({ text: 'One.', raw: 'um one', via: 'em' })

    await start(t1)
    const stop1 = stop()
    await vi.waitFor(() => expect(rafQueue.length).toBeGreaterThan(0))

    await start(t2)
    expect(useDictation.getState().phase).toBe('listening')
    expect(useDictation.getState().target).toBe(t2)

    while (rafQueue.length) rafQueue.shift()()
    await stop1

    expect(useDictation.getState().phase).toBe('listening')
    expect(useDictation.getState().target).toBe(t2)
  })

  it('dismisses consent, error, rescue, and active notice on Escape when no run is active', () => {
    const bubbleSpy = vi.fn()
    window.addEventListener('keydown', bubbleSpy)
    cleanups.push(() => window.removeEventListener('keydown', bubbleSpy))

    const cases = [
      { phase: 'consent' },
      { phase: 'error', error: 'Mic failed' },
      { phase: 'rescue', rescued: 'Kept words' },
      { phase: 'idle', notice: 'Click into a note, sticky, text box, or Em first.' },
    ]
    for (const patch of cases) {
      bubbleSpy.mockClear()
      useDictation.setState({ phase: 'idle', error: '', notice: '', rescued: '', ...patch })
      const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
      window.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      expect(bubbleSpy).not.toHaveBeenCalled()
      expect(useDictation.getState()).toMatchObject({ phase: 'idle', error: '', notice: '', rescued: '' })
    }

    bubbleSpy.mockClear()
    const idleEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
    window.dispatchEvent(idleEsc)
    expect(idleEsc.defaultPrevented).toBe(false)
    expect(bubbleSpy).toHaveBeenCalledTimes(1)
  })

  it('treats transient null from refresh() during pollDownload as a no-op', async () => {
    vi.useFakeTimers()
    vi.spyOn(dictationApi, 'download').mockResolvedValue({
      enabled: true,
      model: { state: 'downloading', receivedBytes: 100, totalBytes: 1000 },
    })
    const statusSpy = vi.spyOn(dictationApi, 'status')
      .mockRejectedValueOnce(new Error('transient timeout'))
      .mockResolvedValueOnce({
        enabled: true,
        model: { state: 'ready', receivedBytes: 1000, totalBytes: 1000 },
      })

    await download()
    expect(useDictation.getState().phase).toBe('downloading')

    await vi.advanceTimersByTimeAsync(400)
    expect(statusSpy).toHaveBeenCalledTimes(1)
    expect(useDictation.getState().phase).toBe('downloading')

    await vi.advanceTimersByTimeAsync(400)
    expect(statusSpy).toHaveBeenCalledTimes(2)
    expect(useDictation.getState().phase).toBe('idle')
    expect(useDictation.getState().notice).toContain('Speech model ready')
  })
})

describe('UX-119: startCapture mic and AudioContext cleanup on error', () => {
  function setupMediaMocks({
    audioContextImpl,
    addModuleImpl = () => Promise.resolve(),
    workletNodeImpl,
    resumeImpl = () => Promise.resolve(),
    closeImpl = () => Promise.resolve(),
    contextState = 'running',
  }) {
    const track1 = { stop: vi.fn() }
    const track2 = { stop: vi.fn() }
    const stream = { getTracks: () => [track1, track2] }
    const sourceDisconnect = vi.fn()
    const nodeDisconnect = vi.fn()
    const source = { connect: vi.fn(), disconnect: sourceDisconnect }
    const node = { port: { onmessage: null }, connect: vi.fn(), disconnect: nodeDisconnect }
    const close = vi.fn(closeImpl)
    const addModule = vi.fn(addModuleImpl)
    const resume = vi.fn(resumeImpl)
    const createObjectURL = vi.fn(() => 'blob:a6-capture')
    const revokeObjectURL = vi.fn()

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(() => Promise.resolve(stream)) },
      configurable: true,
    })
    globalThis.URL.createObjectURL = createObjectURL
    globalThis.URL.revokeObjectURL = revokeObjectURL
    globalThis.AudioContext = vi.fn(audioContextImpl || function MockAudioContext() {
      this.sampleRate = 16000
      this.state = contextState
      this.destination = {}
      this.audioWorklet = { addModule }
      this.createMediaStreamSource = vi.fn(() => source)
      this.resume = resume
      this.close = close
    })
    globalThis.AudioWorkletNode = vi.fn(workletNodeImpl || function MockWorkletNode() {
      return node
    })

    return { track1, track2, sourceDisconnect, nodeDisconnect, close, addModule, resume, revokeObjectURL }
  }

  it('stops all tracks if AudioContext construction throws', async () => {
    const boom = new Error('AudioContext unsupported')
    const mocks = setupMediaMocks({
      audioContextImpl: () => { throw boom },
    })

    await expect(captureMock.actual.startCapture({ onChunk: vi.fn() })).rejects.toBe(boom)
    expect(mocks.track1.stop).toHaveBeenCalledTimes(1)
    expect(mocks.track2.stop).toHaveBeenCalledTimes(1)
  })

  it('stops all tracks, revokes object URL, and closes AudioContext when addModule rejects', async () => {
    const boom = new Error('worklet load failed')
    const mocks = setupMediaMocks({
      addModuleImpl: () => Promise.reject(boom),
    })

    await expect(captureMock.actual.startCapture({ onChunk: vi.fn() })).rejects.toBe(boom)
    expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:a6-capture')
    expect(mocks.track1.stop).toHaveBeenCalledTimes(1)
    expect(mocks.track2.stop).toHaveBeenCalledTimes(1)
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  it('disconnects source, stops tracks, and closes AudioContext when AudioWorkletNode throws', async () => {
    const boom = new Error('worklet node failed')
    const mocks = setupMediaMocks({
      workletNodeImpl: () => { throw boom },
    })

    await expect(captureMock.actual.startCapture({ onChunk: vi.fn() })).rejects.toBe(boom)
    expect(mocks.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(mocks.track1.stop).toHaveBeenCalledTimes(1)
    expect(mocks.track2.stop).toHaveBeenCalledTimes(1)
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  it('cleans up and swallows close() errors when context.resume() rejects', async () => {
    const boom = new Error('resume blocked')
    const mocks = setupMediaMocks({
      contextState: 'suspended',
      resumeImpl: () => Promise.reject(boom),
      closeImpl: () => Promise.reject(new Error('close failed')),
    })

    await expect(captureMock.actual.startCapture({ onChunk: vi.fn() })).rejects.toBe(boom)
    expect(mocks.nodeDisconnect).toHaveBeenCalledTimes(1)
    expect(mocks.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(mocks.track1.stop).toHaveBeenCalledTimes(1)
    expect(mocks.track2.stop).toHaveBeenCalledTimes(1)
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })
})

describe('UX-120: live textarea offset tracking in targets.js', () => {
  it('tracks typing and deletions during live recording instead of splicing at stale offset', async () => {
    const { el, target, unregister } = makeTextareaTarget('em:type', 'Draft:')
    cleanups.push(unregister)
    el.focus()
    el.setSelectionRange(6, 6)
    ops(target).begin(target)

    el.value = 'Draft: extra'
    el.setSelectionRange(12, 12)
    el.dispatchEvent(new Event('input', { bubbles: true }))

    await ops(target).insert(target, { raw: 'Ship it.', cleaned: 'Ship it.', via: 'local' })
    expect(el.value).toBe('Draft: extra ship it.')

    el.value = 'Hello world!'
    el.setSelectionRange(12, 12)
    ops(target).begin(target)

    el.value = 'Hi!'
    el.setSelectionRange(2, 2)
    el.dispatchEvent(new Event('input', { bubbles: true }))

    await ops(target).insert(target, { raw: 'there', cleaned: 'there', via: 'local' })
    expect(el.value).toBe('Hi there!')
  })

  it('tracks selection changes during live recording and detaches listeners on insert/clear/unregister', async () => {
    const { el, target, unregister } = makeTextareaTarget('em:sel', 'Pick ONE item')
    cleanups.push(unregister)
    const removeEl = vi.spyOn(el, 'removeEventListener')
    const removeDoc = vi.spyOn(document, 'removeEventListener')

    el.focus()
    el.setSelectionRange(0, 0)
    ops(target).begin(target)

    el.setSelectionRange(5, 8)
    document.dispatchEvent(new Event('selectionchange'))

    await ops(target).insert(target, { raw: 'TWO', cleaned: 'TWO', via: 'local' })
    expect(el.value).toBe('Pick TWO item')
    expect(removeEl).toHaveBeenCalledWith('input', expect.any(Function))
    expect(removeDoc).toHaveBeenCalledWith('selectionchange', expect.any(Function))

    removeEl.mockClear()
    removeDoc.mockClear()
    ops(target).begin(target)
    ops(target).clear(target)
    expect(removeEl).toHaveBeenCalledWith('input', expect.any(Function))
    expect(removeDoc).toHaveBeenCalledWith('selectionchange', expect.any(Function))

    removeEl.mockClear()
    removeDoc.mockClear()
    ops(target).begin(target)
    unregister()
    expect(removeEl).toHaveBeenCalledWith('input', expect.any(Function))
    expect(removeDoc).toHaveBeenCalledWith('selectionchange', expect.any(Function))
  })
})

describe('UX-121: DictationPill clears stale DoneText and dismisses cards on Escape', () => {
  it('clears "Tidied by Em · Show original" when controlled textarea resets programmatically', async () => {
    let externalSetDraft
    const targetId = 'em:pill-test'

    function Harness() {
      const ref = useRef(null)
      const [draft, setDraft] = useState('Note: ')
      externalSetDraft = setDraft
      useTextDictationTarget(ref, setDraft, { id: targetId, label: 'Em' })
      return createElement(
        'div',
        null,
        createElement('textarea', {
          ref,
          value: draft,
          onChange: (e) => setDraft(e.target.value),
        }),
        createElement(DictationPill),
      )
    }

    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => { root.render(createElement(Harness)) })

    const target = targetById(targetId)
    expect(target).toBeTruthy()
    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length }

    let insertPromise
    await act(async () => {
      ops(target).begin(target)
      insertPromise = ops(target).insert(target, { raw: 'um ship it', cleaned: 'Ship it.', via: 'em' })
      await flushMicrotasks()
    })
    await act(async () => {
      while (rafQueue.length) rafQueue.shift()()
      await insertPromise
    })
    await act(async () => {
      useDictation.setState({ phase: 'idle', last: target })
    })

    const done = host.querySelector('[data-testid="dictation-done"]')
    expect(done?.textContent).toContain('Tidied by Em')
    expect(done?.textContent).toContain('Show original')

    await act(async () => { externalSetDraft('') })
    expect(host.querySelector('[data-testid="dictation-done"]')).toBeNull()

    await act(async () => { externalSetDraft('Note: Ship it.') })
    expect(host.querySelector('[data-testid="dictation-done"]')).toBeNull()
  })

  it('dismisses rendered consent, error, and rescue cards on Escape', async () => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => { root.render(createElement(DictationPill)) })

    const cards = [
      { patch: { phase: 'consent' }, testid: 'dictation-consent' },
      { patch: { phase: 'error', error: 'Mic blocked' }, testid: 'dictation-error' },
      { patch: { phase: 'rescue', rescued: 'Saved words' }, testid: 'dictation-rescue' },
    ]
    for (const { patch, testid } of cards) {
      await act(async () => { useDictation.setState({ phase: 'idle', error: '', rescued: '', ...patch }) })
      expect(host.querySelector(`[data-testid="${testid}"]`)).not.toBeNull()
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }))
      })
      expect(host.querySelector(`[data-testid="${testid}"]`)).toBeNull()
      expect(useDictation.getState().phase).toBe('idle')
    }
  })
})
