// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const runtimeMocks = vi.hoisted(() => ({
  fetchBoardJobs: vi.fn(),
  fetchReadyBoards: vi.fn(),
  ackJobOps: vi.fn(),
  discardJob: vi.fn(),
  emit: null,
  subscribeEmEvents: vi.fn(),
}))

const executorMocks = vi.hoisted(() => ({
  executeEmCanvasAction: vi.fn(),
}))

const clientMocks = vi.hoisted(() => ({
  startChatGptSignIn: vi.fn(),
  fetchEmStatus: vi.fn(),
  saveEmKeys: vi.fn(),
  streamEm: vi.fn(),
  stopEmTurn: vi.fn(),
  answerApproval: vi.fn(),
  collectCanvasContext: vi.fn(() => ({ shapes: [], selectedIds: [], viewport: null })),
}))

const toastMocks = vi.hoisted(() => ({
  showToast: vi.fn(),
}))

const frameMocks = vi.hoisted(() => ({
  frameShapeIdsInVisibleCanvas: vi.fn(() => ({ framed: true })),
}))

vi.mock('../src/services/museRuntimeEvents.js', () => ({
  fetchBoardJobs: runtimeMocks.fetchBoardJobs,
  fetchReadyBoards: runtimeMocks.fetchReadyBoards,
  ackJobOps: runtimeMocks.ackJobOps,
  discardJob: runtimeMocks.discardJob,
  subscribeEmEvents: (listener) => {
    runtimeMocks.emit = listener
    return runtimeMocks.subscribeEmEvents(listener)
  },
}))

vi.mock('../src/services/museCanvasActionExecutor.js', () => ({
  executeEmCanvasAction: executorMocks.executeEmCanvasAction,
}))

vi.mock('../src/services/museVisibleViewport.js', () => ({
  frameShapeIdsInVisibleCanvas: frameMocks.frameShapeIdsInVisibleCanvas,
}))

vi.mock('../src/services/museLocalClient.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    startChatGptSignIn: clientMocks.startChatGptSignIn,
    fetchEmStatus: clientMocks.fetchEmStatus,
    saveEmKeys: clientMocks.saveEmKeys,
    streamEm: clientMocks.streamEm,
    stopEmTurn: clientMocks.stopEmTurn,
    answerApproval: clientMocks.answerApproval,
    collectCanvasContext: clientMocks.collectCanvasContext,
  }
})

vi.mock('../src/contexts/ToastContext.jsx', () => ({
  useToast: () => ({ showToast: toastMocks.showToast }),
}))

import { pinThreadSurfaceId } from '../shared/commentPins.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { frameWhenPlaced, useEmJobDelivery } from '../src/hooks/useMuseJobDelivery.js'
import { arrivalLine, upsertArrival } from '../src/services/museJobDelivery.js'
import { createTurnEventHandler } from '../src/services/emTurnEvents.js'
import {
  __resetThreadTurnsForTests,
  beginChatTurn,
  beginThreadTurn,
  nextTurnRowId,
  threadRows,
} from '../src/services/emTurnThreads.js'
import { runPinTurn } from '../src/services/emPinTurn.js'
import { EmConnectPanel, EmKeyField } from '../src/components/EmConnect.jsx'
import { EmJobArrivals, EmTaskChecklist } from '../src/components/MuseTaskChecklist.jsx'
import { EmMessageRow } from '../src/components/EmMessageRow.jsx'
import { useJobArrivalShell } from '../src/hooks/useJobArrivalShell.js'
import { EmTanks } from '../src/components/EmTanks.jsx'
import { __resetBoardActivityForTests } from '../src/services/emBoardActivity.js'
import * as tanksPhysics from '../shared/emTanks.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function memoryStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  }
}

async function flushMicrotasks(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function mountHelper() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  return {
    host,
    render: (el) => act(() => { root.render(el) }),
    unmount: () => {
      act(() => { root.unmount() })
      host.remove()
    },
  }
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: async () => ({}) })))
  window.__NCE_EDITOR__ = { id: 'fake-editor' }
  useCanvasStore.getState().reset()
  __resetThreadTurnsForTests()
  __resetBoardActivityForTests()
  runtimeMocks.subscribeEmEvents.mockImplementation(() => () => {})
  runtimeMocks.fetchReadyBoards.mockResolvedValue({ boards: [], reminder: null })
  runtimeMocks.fetchBoardJobs.mockResolvedValue({ running: [], ready: [] })
  runtimeMocks.ackJobOps.mockResolvedValue({ ok: true })
  runtimeMocks.discardJob.mockResolvedValue({ ok: true })
  executorMocks.executeEmCanvasAction.mockResolvedValue({ success: true })
  clientMocks.collectCanvasContext.mockImplementation(() => ({
    shapes: Object.values(useCanvasStore.getState().shapes || {}),
    selectedIds: [],
    viewport: null,
  }))
})

afterEach(() => {
  delete window.__NCE_EDITOR__
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('UX-99, UX-100, UX-101: job delivery and arrival helpers', () => {
  it('omits action: show when placed shapeIds is empty or null, preserves undefined and non-empty', () => {
    const base = { jobId: 'j1', surfaceId: 'home', topic: 'solar sails', state: 'placed' }
    expect(arrivalLine({ ...base, shapeIds: [] }, 'home').action).toBeNull()
    expect(arrivalLine({ ...base, shapeIds: null }, 'home').action).toBeNull()
    expect(arrivalLine({ ...base, shapeIds: ['s1'] }, 'home').action).toBe('show')
    expect(arrivalLine(base, 'home').action).toBe('show')

    const recipe = { ...base, jobType: 'recipe', title: 'Digest' }
    expect(arrivalLine({ ...recipe, shapeIds: [] }, 'home').action).toBeNull()
    expect(arrivalLine({ ...recipe, shapeIds: ['s1'] }, 'home').action).toBe('show')

    const capture = { ...base, jobType: 'capture', title: 'Notes' }
    expect(arrivalLine({ ...capture, shapeIds: [] }, 'home').action).toBeNull()
    expect(arrivalLine({ ...capture, shapeIds: ['s1'] }, 'home').action).toBe('show')
  })

  it('preserves unplaced ready and failed arrivals over older placed ones when trimming', () => {
    const a1 = { jobId: 'j1', state: 'ready' }
    const a2 = { jobId: 'j2', state: 'placed' }
    const a3 = { jobId: 'j3', state: 'failed' }
    const a4 = { jobId: 'j4', state: 'ready' }
    const out = upsertArrival([a1, a2, a3], a4)
    expect(out.map((item) => item.jobId)).toEqual(['j1', 'j3', 'j4'])
  })

  it('aborts approval on surface switch without executing ops or acking', async () => {
    const job = {
      jobId: 'mj_switch',
      surfaceId: 'board-a',
      title: 'Update note',
      ops: [{ opId: 'op-1', actionType: 'update', params: { id: 'n1', content: 'new' } }],
    }
    runtimeMocks.fetchBoardJobs.mockImplementation(async (surfaceId) => (
      surfaceId === 'board-a' ? { running: [], ready: [job] } : { running: [], ready: [] }
    ))

    let api
    function Probe({ surface, boardReady = true, busy = false }) {
      api = useEmJobDelivery({ surface, boardReady, busy, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe, { surface: 'board-a' }))
    await flushMicrotasks()
    expect(api.approval?.approvalId).toBe('mj_switch')

    mounted.render(createElement(Probe, { surface: 'board-b' }))
    await flushMicrotasks()
    expect(api.approval).toBeNull()
    expect(executorMocks.executeEmCanvasAction).not.toHaveBeenCalled()
    expect(runtimeMocks.ackJobOps).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('does not leak arrival or frame result into the new board on mid-placement surface switch', async () => {
    const execGate = deferred()
    const job = {
      jobId: 'mj_mid',
      surfaceId: 'board-a',
      title: 'Add note',
      ops: [{ opId: 'op-1', actionType: 'create', params: { type: 'note', config: { id: 'n1', content: 'hi' } } }],
    }
    runtimeMocks.fetchBoardJobs.mockImplementation(async (surfaceId) => (
      surfaceId === 'board-a' ? { running: [], ready: [job] } : { running: [], ready: [] }
    ))
    executorMocks.executeEmCanvasAction.mockImplementation(async () => {
      useCanvasStore.getState().addShape({ id: 'n1', type: 'note', x: 10, y: 10, w: 100, h: 100, props: { content: 'hi' } })
      await execGate.promise
      return { success: true }
    })
    frameWhenPlaced('mj_mid')

    let api
    function Probe({ surface }) {
      api = useEmJobDelivery({ surface, boardReady: true, busy: false, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe, { surface: 'board-a' }))
    await flushMicrotasks()
    mounted.render(createElement(Probe, { surface: 'board-b' }))
    execGate.resolve()
    await flushMicrotasks(8)

    expect(api.arrivals).toEqual([])
    expect(frameMocks.frameShapeIdsInVisibleCanvas).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('aborts placement if busy flips true or boardReady flips false while approval is open', async () => {
    const job = {
      jobId: 'mj_busy',
      surfaceId: 'board-a',
      title: 'Update note',
      ops: [{ opId: 'op-1', actionType: 'update', params: { id: 'n1', content: 'changed' } }],
    }
    runtimeMocks.fetchBoardJobs.mockResolvedValue({ running: [], ready: [job] })

    let api
    function Probe({ boardReady, busy }) {
      api = useEmJobDelivery({ surface: 'board-a', boardReady, busy, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe, { boardReady: true, busy: false }))
    await flushMicrotasks()
    expect(api.approval?.approvalId).toBe('mj_busy')

    mounted.render(createElement(Probe, { boardReady: true, busy: true }))
    await act(async () => { api.answerApproval(true) })
    await flushMicrotasks()
    expect(executorMocks.executeEmCanvasAction).not.toHaveBeenCalled()
    expect(runtimeMocks.ackJobOps).not.toHaveBeenCalled()

    mounted.render(createElement(Probe, { boardReady: false, busy: false }))
    await act(async () => { api.deliver() })
    await flushMicrotasks()
    mounted.render(createElement(Probe, { boardReady: true, busy: false }))
    await flushMicrotasks()
    expect(api.approval?.approvalId).toBe('mj_busy')
    mounted.render(createElement(Probe, { boardReady: false, busy: false }))
    await act(async () => { api.answerApproval(true) })
    await flushMicrotasks()
    expect(executorMocks.executeEmCanvasAction).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('UX-100: continues deliver loop to fetch queued deliverAgain board after stale fetch resolves', async () => {
    const fetchA = deferred()
    const fetchB = deferred()
    runtimeMocks.fetchBoardJobs.mockImplementation((surfaceId) => {
      if (surfaceId === 'board-a') return fetchA.promise
      return fetchB.promise
    })

    function Probe({ surface }) {
      useEmJobDelivery({ surface, boardReady: true, busy: false, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe, { surface: 'board-a' }))
    await flushMicrotasks()
    expect(runtimeMocks.fetchBoardJobs).toHaveBeenCalledWith('board-a')

    mounted.render(createElement(Probe, { surface: 'board-b' }))
    await flushMicrotasks()
    fetchA.resolve({ running: [], ready: [] })
    await flushMicrotasks()
    fetchB.resolve({ running: [], ready: [] })
    await flushMicrotasks()

    expect(runtimeMocks.fetchBoardJobs).toHaveBeenCalledWith('board-b')
    mounted.unmount()
  })

  it('UX-101: falls back to partial.shapes keys, removes declined change-only arrival, and reconciles progress', async () => {
    useCanvasStore.getState().addShape({ id: 'existing-1', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'old' } })
    const updateJob = {
      jobId: 'mj_upd',
      surfaceId: 'board-a',
      title: 'Update existing',
      ops: [{ opId: 'op-u1', actionType: 'update', params: { id: 'existing-1', content: 'new' } }],
    }
    runtimeMocks.fetchBoardJobs.mockResolvedValueOnce({
      running: [{ jobId: 'mj_old_run', status: 'running', percent: 45, label: 'Reading' }],
      ready: [updateJob],
    })
    executorMocks.executeEmCanvasAction.mockImplementationOnce(async () => {
      useCanvasStore.getState().updateShape('existing-1', { props: { content: 'new' } })
      return { success: true }
    })

    let api
    function Probe({ surface }) {
      api = useEmJobDelivery({ surface, boardReady: true, busy: false, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe, { surface: 'board-a' }))
    await flushMicrotasks()
    expect(api.progress.mj_old_run?.percent).toBe(45)

    await act(async () => { api.answerApproval(true) })
    await flushMicrotasks(6)
    expect(api.arrivals.find((item) => item.jobId === 'mj_upd')).toMatchObject({
      state: 'placed',
      shapeIds: ['existing-1'],
    })

    runtimeMocks.fetchBoardJobs.mockResolvedValueOnce({ running: [], ready: [updateJob] })
    await act(async () => { api.deliver() })
    await flushMicrotasks()
    expect(api.progress.mj_old_run).toBeUndefined()
    expect(api.approval?.approvalId).toBe('mj_upd')

    await act(async () => { api.answerApproval(false) })
    await flushMicrotasks()
    expect(runtimeMocks.ackJobOps).toHaveBeenCalledWith('mj_upd', ['op-u1'])
    expect(api.arrivals.find((item) => item.jobId === 'mj_upd')).toBeUndefined()
    mounted.unmount()
  })

  it('UX-101: discardArrival clears approval, resolves null, and restores + toasts on server error', async () => {
    const job = {
      jobId: 'mj_disc',
      surfaceId: 'board-a',
      title: 'Change note',
      ops: [{ opId: 'op-d1', actionType: 'update', params: { id: 'n1', content: 'x' } }],
    }
    runtimeMocks.fetchBoardJobs.mockResolvedValue({ running: [], ready: [job] })
    const discardGate = deferred()
    runtimeMocks.discardJob.mockReturnValueOnce(discardGate.promise)
    const toasts = []
    const onToast = (e) => toasts.push(e.detail)
    window.addEventListener('a6:toast', onToast)

    let api
    function Probe() {
      api = useEmJobDelivery({ surface: 'board-a', boardReady: true, busy: false, onTask: () => {} })
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(Probe))
    await flushMicrotasks()
    expect(api.approval?.approvalId).toBe('mj_disc')

    await act(async () => { api.discardArrival('mj_disc') })
    expect(api.approval).toBeNull()
    expect(api.arrivals).toEqual([])
    expect(executorMocks.executeEmCanvasAction).not.toHaveBeenCalled()
    expect(runtimeMocks.ackJobOps).not.toHaveBeenCalled()

    discardGate.resolve({ error: 'Disk locked' })
    await flushMicrotasks()
    expect(api.arrivals.some((item) => item.jobId === 'mj_disc')).toBe(true)
    expect(toasts.some((t) => t.variant === 'error')).toBe(true)

    window.removeEventListener('a6:toast', onToast)
    mounted.unmount()
  })
})

describe('UX-102: turn event anchoring, detach openingText, and pin turn errors', () => {
  it('anchors mid-turn rows, glance, and reactions to the owning turn on a shared Work+Chat timeline', () => {
    const u1 = { role: 'user', content: 'Work ask', at: 1 }
    const a1 = { role: 'assistant', content: '', _rowId: 'work-1' }
    const u2 = { role: 'user', content: 'Chat ask', at: 2 }
    const a2 = { role: 'assistant', content: '', _rowId: 'chat-1' }
    let rows = [u1, a1, u2, a2]
    const update = (updater) => { rows = updater(rows) }
    const patchAssistant = (updater) => update((prev) => prev.map((r) => (r._rowId === 'work-1' ? updater(r) : r)))
    const ui = { setTask: vi.fn(), setQueue: vi.fn(), setApproval: vi.fn(), clearApproval: vi.fn(), onDone: vi.fn() }
    const pacer = { push: vi.fn(), set: vi.fn() }
    const handler = createTurnEventHandler({ rows: update, patchAssistant, pacer, ui, assistantRowId: 'work-1', userRow: u1 })

    handler.onEvent({ type: 'glance', looked: 'Looked at board' })
    expect(rows[0].looked).toBe('Looked at board')
    expect(rows[2].looked).toBeUndefined()

    handler.onEvent({ type: 'em_reaction', on: 'user', reaction: 'heart' })
    expect(rows[0].reactions).toEqual([{ id: 'heart', by: 'em' }])
    expect(rows[2].reactions).toBeUndefined()

    handler.onEvent({ type: 'turn_messages', messages: [{ id: 'q1', text: 'Work mid-turn', at: 3 }] })
    expect(rows.map((r) => r.content)).toEqual(['Work ask', 'Work mid-turn', '', 'Chat ask', ''])

    handler.onEvent({ type: 'em_reaction', on: 'user', reaction: 'done' })
    expect(rows[1].reactions).toEqual([{ id: 'done', by: 'em' }])
    expect(rows[3].reactions).toBeUndefined()
  })

  it('anchors detached Work turn events right after the owning user row', () => {
    const u1 = { role: 'user', content: 'Work ask', at: 1 }
    const u2 = { role: 'user', content: 'Chat ask', at: 2 }
    const a2 = { role: 'assistant', content: '', _rowId: 'chat-1' }
    let rows = [u1, u2, a2]
    const update = (updater) => { rows = updater(rows) }
    const handler = createTurnEventHandler({
      rows: update,
      patchAssistant: vi.fn(),
      pacer: { push: vi.fn(), set: vi.fn() },
      ui: { setTask: vi.fn(), setQueue: vi.fn(), setApproval: vi.fn(), clearApproval: vi.fn(), onDone: vi.fn() },
      userRow: u1,
    })

    handler.onEvent({ type: 'turn_messages', messages: [{ id: 'q1', text: 'Detached note', at: 3 }] })
    expect(rows.map((r) => r.content)).toEqual(['Work ask', 'Detached note', 'Chat ask', ''])
    handler.onEvent({ type: 'em_reaction', on: 'user', reaction: 'done' })
    expect(rows[1].reactions).toEqual([{ id: 'done', by: 'em' }])
    expect(rows[2].reactions).toBeUndefined()
  })

  it('stores openingText alongside openingLength in detachWorkRow', () => {
    const workRowId = nextTurnRowId('work')
    const work = beginThreadTurn('board-open', {
      userMessage: 'Sort notes',
      assistantRowId: workRowId,
      rows: [
        { role: 'user', content: 'Sort notes' },
        { role: 'assistant', content: 'Starting now.', _rowId: workRowId },
      ],
    })
    beginChatTurn('board-open', {
      userRow: { role: 'user', content: 'Side question' },
      assistantRow: { role: 'assistant', content: '', _rowId: nextTurnRowId('chat') },
    })
    expect(work.openingLength).toBe('Starting now.'.length)
    expect(work.openingText).toBe('Starting now.')
  })

  it('preserves row metadata on non-abort error in runPinTurn', async () => {
    clientMocks.streamEm.mockImplementationOnce(async ({ onEvent }) => {
      onEvent({ type: 'thinking', text: 'Reading pin', state: 'working' })
      onEvent({ type: 'board_check', attempted: 2, landed: 1, missing: [{ text: 'Note', reason: 'timeout' }] })
      throw new Error('Upstream unavailable')
    })

    const rows = await runPinTurn({
      boardId: 'board-p',
      pinId: 'pin-1',
      text: 'Fix this',
      baseRows: [],
      firstInThread: true,
    })
    const reply = rows.at(-1)
    expect(reply.content).toBe('Upstream unavailable')
    expect(reply.traces).toEqual(['Reading pin'])
    expect(reply.boardCheck).toEqual({ attempted: 2, landed: 1, missing: [{ text: 'Note', reason: 'timeout' }] })
    expect(reply.activity).toBeUndefined()
    expect(typeof reply.durationMs).toBe('number')
    expect(threadRows(pinThreadSurfaceId('board-p', 'pin-1')).at(-1).traces).toEqual(['Reading pin'])
  })
})

describe('UX-103: EmConnect OAuth lifecycle and autofill key submit', () => {
  it('guards rapid double-click, unmounts cleanly, skips overlapping polls, stops before onStatus, and clears stale URL', async () => {
    vi.useFakeTimers()
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const startGate = deferred()
    clientMocks.startChatGptSignIn.mockReturnValueOnce(startGate.promise)
    const onStatus = vi.fn()

    const mounted = mountHelper()
    mounted.render(createElement(EmConnectPanel, { status: { chatGpt: { signedIn: false } }, greet: true, onStatus, onOpenLocal: () => {} }))
    const btn = mounted.host.querySelector('[data-testid="em-connect-chatgpt"]')

    await act(async () => {
      btn.click()
      btn.click()
    })
    expect(clientMocks.startChatGptSignIn).toHaveBeenCalledTimes(1)
    expect(btn.disabled).toBe(true)

    // Unmount before startChatGptSignIn resolves: no window.open or polling interval.
    mounted.unmount()
    startGate.resolve({ url: 'https://auth.example.com/1' })
    await flushMicrotasks()
    expect(openSpy).not.toHaveBeenCalled()

    // Remount: test poll overlap guard and stop-before-onStatus.
    clientMocks.startChatGptSignIn.mockResolvedValueOnce({ url: 'https://auth.example.com/2' })
    const poll1 = deferred()
    clientMocks.fetchEmStatus.mockImplementationOnce(() => poll1.promise)
    let timerClearedBeforeCallback = false
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    onStatus.mockImplementation(() => {
      timerClearedBeforeCallback = clearSpy.mock.calls.length > 0
    })

    const m2 = mountHelper()
    m2.render(createElement(EmConnectPanel, { status: { chatGpt: { signedIn: false } }, greet: true, onStatus, onOpenLocal: () => {} }))
    await act(async () => { m2.host.querySelector('[data-testid="em-connect-chatgpt"]').click() })
    await flushMicrotasks()
    expect(m2.host.querySelector('a[href="https://auth.example.com/2"]')).not.toBeNull()

    await act(async () => { vi.advanceTimersByTime(2000) })
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(clientMocks.fetchEmStatus).toHaveBeenCalledTimes(1)

    poll1.resolve({ chatGpt: { signedIn: true } })
    await flushMicrotasks()
    expect(onStatus).toHaveBeenCalledTimes(1)
    expect(timerClearedBeforeCallback).toBe(true)

    // Failed retry clears stale signInUrl.
    clientMocks.startChatGptSignIn.mockResolvedValueOnce({ url: 'https://auth.example.com/stale' })
    await act(async () => { m2.host.querySelector('[data-testid="em-connect-chatgpt"]').click() })
    await flushMicrotasks()
    expect(m2.host.querySelector('a[href="https://auth.example.com/stale"]')).not.toBeNull()

    clientMocks.startChatGptSignIn.mockResolvedValueOnce({ error: 'OAuth down' })
    await act(async () => { m2.host.querySelector('[data-testid="em-connect-chatgpt"]').click() })
    await flushMicrotasks()
    expect(m2.host.querySelector('a[href="https://auth.example.com/stale"]')).toBeNull()
    expect(m2.host.querySelector('[data-testid="em-connect-error"]')?.textContent).toContain('OAuth down')

    // Typing in EmKeyField must not clear a ChatGPT error.
    const input = m2.host.querySelector('[data-testid="em-connect-key"]')
    await act(async () => {
      setInputValue(input, 'sk-abc')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(m2.host.querySelector('[data-testid="em-connect-error"]')?.textContent).toContain('OAuth down')
    m2.unmount()
  })

  it('reads autofilled DOM input value via secretFromForm on EmKeyField submit', async () => {
    clientMocks.saveEmKeys.mockResolvedValueOnce({ provider: 'openai' })
    const onConnected = vi.fn()
    const mounted = mountHelper()
    mounted.render(createElement(EmKeyField, { onConnected, onError: vi.fn() }))

    const input = mounted.host.querySelector('[data-testid="em-connect-key"]')
    const form = mounted.host.querySelector('[data-testid="em-connect-key-form"]')
    setInputValue(input, 'sk-autofilled-123')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(clientMocks.saveEmKeys).toHaveBeenCalledWith({ openai: 'sk-autofilled-123' })
    expect(onConnected).toHaveBeenCalledWith({ provider: 'openai' })
    mounted.unmount()
  })
})

describe('UX-104: Task checklist queued state, skip guard, and ARIA', () => {
  it('shows CirclePause and Stop for queued job step, guards double-click Skip, and sets ARIA attributes', async () => {
    const skipGate = deferred()
    const onSkip = vi.fn(() => skipGate.promise)
    const queuedTask = {
      taskId: 't-q',
      title: 'Research queue',
      goal: 'Research two topics',
      status: 'active',
      steps: [{ description: 'Ion thrusters', status: 'waiting', jobId: 'mj_q', note: 'Up next' }],
    }
    const mounted = mountHelper()
    mounted.render(createElement(EmTaskChecklist, {
      task: queuedTask,
      busy: true,
      jobProgress: { mj_q: { jobId: 'mj_q', status: 'queued', phase: 'queued', label: 'Up next', queued: true } },
      onSkip,
      onStop: vi.fn(),
      onDismiss: vi.fn(),
    }))

    expect(mounted.host.querySelector('.em-task__spin')).toBeNull()
    expect(mounted.host.querySelector('[data-testid="em-task-stop"]')).not.toBeNull()
    const toggle = mounted.host.querySelector('[data-testid="em-task-toggle"]')
    expect(toggle.getAttribute('aria-label')).toBeNull()
    expect(toggle.textContent).toContain('Research queue')

    await act(async () => { toggle.click() })
    const list = mounted.host.querySelector('[data-testid="em-task-steps"]')
    expect(toggle.getAttribute('aria-controls')).toBe(list.id)
    expect(list.id).toBeTruthy()

    // Active non-job step: double-click Skip invokes onSkip once.
    const stepTask = {
      taskId: 't-s',
      title: 'Tidy board',
      goal: 'Tidy board',
      status: 'active',
      steps: [{ description: 'Group notes', status: 'in_progress' }, { description: 'Add titles', status: 'pending' }],
    }
    mounted.render(createElement(EmTaskChecklist, { task: stepTask, busy: false, onSkip, onStop: vi.fn(), onDismiss: vi.fn() }))
    await act(async () => { mounted.host.querySelector('[data-testid="em-task-toggle"]').click() })
    const skipBtn = mounted.host.querySelector('[data-testid="em-task-skip"]')
    await act(async () => {
      skipBtn.click()
      skipBtn.click()
    })
    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(skipBtn.disabled).toBe(true)
    skipGate.resolve()
    await flushMicrotasks()
    expect(skipBtn.disabled).toBe(false)

    // Done task and arrivals have qualified Dismiss aria-labels.
    mounted.render(createElement(EmTaskChecklist, {
      task: { taskId: 't-d', title: 'Tidy board', status: 'done', steps: [{ description: 'Done', status: 'done' }] },
      busy: false,
      onDismiss: vi.fn(),
    }))
    expect(mounted.host.querySelector('.em-task__icon-button').getAttribute('aria-label')).toBe('Dismiss task')

    mounted.render(createElement(EmJobArrivals, {
      arrivals: [{ jobId: 'j1', surfaceId: 'home', topic: 'solar sails', state: 'placed', shapeIds: [] }],
      surface: 'home',
      onDismiss: vi.fn(),
      onShow: vi.fn(),
    }))
    expect(mounted.host.querySelector('[data-testid="em-job-show"]')).toBeNull()
    expect(mounted.host.querySelector('.em-task__icon-button').getAttribute('aria-label')).toContain('Dismiss result:')
    mounted.unmount()
  })
})

describe('UX-105: EmMessageRow live traces ARIA and expandable missed edits', () => {
  it('hides elapsed timer from live region, links aria-controls, and expands missed edits without summary', async () => {
    const mounted = mountHelper()
    mounted.render(createElement(EmMessageRow, {
      msg: { role: 'assistant', content: '', traces: ['Reading board'], activity: 'Grouping notes' },
      index: 0,
      docked: false,
      isLive: true,
      rowStartedAt: Date.now() - 5000,
      onReact: vi.fn(),
    }))
    const liveUl = mounted.host.querySelector('[data-testid="em-board-actions"]')
    expect(liveUl.getAttribute('aria-live')).toBeNull()
    expect(mounted.host.querySelector('.em-traces__prev .em-traces__text').getAttribute('aria-live')).toBeNull()
    expect(mounted.host.querySelector('.em-traces__live .em-traces__text').getAttribute('aria-live')).toBe('polite')
    const elapsed = mounted.host.querySelector('[data-testid="em-trace-elapsed"]')
    expect(elapsed.closest('[aria-hidden="true"]')).not.toBeNull()

    mounted.render(createElement(EmMessageRow, {
      msg: {
        role: 'assistant',
        content: 'Done.',
        traces: ['Adding shapes'],
        boardCheck: { attempted: 2, landed: 1, missing: [{ text: '"Timeline" not added', reason: 'timed out' }] },
      },
      index: 0,
      docked: false,
      isLive: false,
      onReact: vi.fn(),
    }))
    const toggle = mounted.host.querySelector('[data-testid="em-trace-toggle"]')
    await act(async () => { toggle.click() })
    const list = mounted.host.querySelector('.em-traces__list')
    expect(toggle.getAttribute('aria-controls')).toBe(list.id)
    expect(list.id).toBeTruthy()

    // Without summary, missed edits render an accessible expandable disclosure button.
    mounted.render(createElement(EmMessageRow, {
      key: 'missed-only',
      msg: {
        role: 'assistant',
        content: 'Could not add it.',
        traces: [],
        boardCheck: { attempted: 1, landed: 0, missing: [{ text: '"Budget" not added', reason: 'timed out' }] },
      },
      index: 0,
      docked: false,
      isLive: false,
      onReact: vi.fn(),
    }))
    const missedToggle = mounted.host.querySelector('[data-testid="em-trace-missed"]')
    expect(missedToggle.tagName).toBe('BUTTON')
    expect(missedToggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { missedToggle.click() })
    expect(missedToggle.getAttribute('aria-expanded')).toBe('true')
    const missedList = mounted.host.querySelector('[data-testid="em-trace-missed-list"]')
    expect(missedToggle.getAttribute('aria-controls')).toBe(missedList.id)
    expect(missedList.textContent).toContain('"Budget" not added (timed out)')
    mounted.unmount()
  })
})

describe('UX-106: useJobArrivalShell tag clearing and turn_done dedupe', () => {
  it('clears announced tags on turn_attention_cleared and deduplicates turn_done by id or cooldown', async () => {
    vi.useFakeTimers()
    function ShellProbe() {
      useJobArrivalShell()
      return null
    }
    const mounted = mountHelper()
    mounted.render(createElement(MemoryRouter, { initialEntries: ['/home'] }, createElement(ShellProbe)))
    await flushMicrotasks()

    act(() => {
      runtimeMocks.emit({ type: 'turn_attention', reason: 'approval', surfaceId: 'project-a', boardTitle: 'A' })
      runtimeMocks.emit({ type: 'turn_attention', reason: 'board_wait', surfaceId: 'project-a', boardTitle: 'A' })
      runtimeMocks.emit({ type: 'turn_attention', reason: 'approval', surfaceId: 'project-a', boardTitle: 'A' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(2)

    // Clearing only 'approval' allows a new approval notice while 'board_wait' stays deduped.
    act(() => {
      runtimeMocks.emit({ type: 'turn_attention_cleared', reason: 'approval', surfaceId: 'project-a' })
      runtimeMocks.emit({ type: 'turn_attention', reason: 'approval', surfaceId: 'project-a', boardTitle: 'A' })
      runtimeMocks.emit({ type: 'turn_attention', reason: 'board_wait', surfaceId: 'project-a', boardTitle: 'A' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(3)

    // Distinct turnId notifies without visiting board; duplicate turnId is suppressed.
    act(() => {
      runtimeMocks.emit({ type: 'turn_done', turnId: 't1', surfaceId: 'project-a', boardTitle: 'A' })
      runtimeMocks.emit({ type: 'turn_done', turnId: 't1', surfaceId: 'project-a', boardTitle: 'A' })
      runtimeMocks.emit({ type: 'turn_done', turnId: 't2', surfaceId: 'project-a', boardTitle: 'A' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(5)

    // Without an id, short cooldown suppresses rapid repeat then allows later notice.
    act(() => {
      runtimeMocks.emit({ type: 'turn_done', surfaceId: 'project-b', boardTitle: 'B' })
      runtimeMocks.emit({ type: 'turn_done', surfaceId: 'project-b', boardTitle: 'B' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(6)

    vi.advanceTimersByTime(6000)
    act(() => {
      runtimeMocks.emit({ type: 'turn_done', surfaceId: 'project-b', boardTitle: 'B' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(7)

    // Clearing without reason removes all tags for that surface.
    act(() => {
      runtimeMocks.emit({ type: 'turn_attention_cleared', surfaceId: 'project-a' })
      runtimeMocks.emit({ type: 'turn_attention', reason: 'board_wait', surfaceId: 'project-a', boardTitle: 'A' })
    })
    expect(toastMocks.showToast).toHaveBeenCalledTimes(8)
    mounted.unmount()
  })
})

describe('EmTanks keyboard focus and rAF lifecycle', () => {
  it('keeps arrow aiming and Escape working after clicking buttons, restores focus on Fire, and stops rAF on winner', async () => {
    const rafCallbacks = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const onClose = vi.fn()

    const mounted = mountHelper()
    mounted.render(createElement(EmTanks, { onClose }))

    const container = mounted.host.querySelector('[data-testid="em-play"]')
    const aimBtn = mounted.host.querySelector('button[aria-label="Aim higher left"]')
    const fireBtn = mounted.host.querySelector('[data-testid="em-play-fire"]')
    const readout = () => mounted.host.querySelector('.em-play__readout').textContent

    const initialAngle = readout()
    await act(async () => { aimBtn.click() })
    aimBtn.focus()
    const afterClickAngle = readout()
    expect(afterClickAngle).not.toBe(initialAngle)

    await act(async () => {
      aimBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(readout()).not.toBe(afterClickAngle)

    await act(async () => { fireBtn.click() })
    expect(document.activeElement).toBe(container)

    await act(async () => {
      container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Force a win via step spy and ensure rAF stops scheduling new frames.
    const stepSpy = vi.spyOn(tanksPhysics, 'step').mockImplementation((g) => {
      g.shell = null
      g.winner = 0
      return g
    })
    const beforeLen = rafCallbacks.length
    const latestCb = rafCallbacks.at(-1)
    await act(async () => { latestCb(100) })
    expect(rafCallbacks.length).toBe(beforeLen)
    stepSpy.mockRestore()

    // Play again restarts the rAF loop.
    const againBtn = mounted.host.querySelector('[data-testid="em-play-again"]')
    expect(againBtn).not.toBeNull()
    await act(async () => { againBtn.click() })
    expect(rafCallbacks.length).toBe(beforeLen + 1)
    mounted.unmount()
  })
})
