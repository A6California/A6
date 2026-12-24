// @vitest-environment jsdom
import { createElement, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageBody } from '../src/components/chatMessageBody.jsx'
import { DRAFT_DEBOUNCE_MS, createDebouncedDraftWriter } from '../src/components/EmComposer.jsx'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { HIDDEN_PAGE_ID, JOURNAL_KIND } from '../src/canvas-engine/utils/writtenShapes.js'
import {
  __resetThreadTurnsForTests,
  boardTask,
  isChatBusy,
  isThreadBusy,
  setBoardTask,
  threadRows,
  threadTurn,
} from '../src/services/emTurnThreads.js'
import {
  CONVERSATION_WRITE_THROTTLE_MS,
  applyDetachedWorkPatch,
  buildDetachedWorkReply,
  buildTurnUi,
  commentFor,
  createThrottledConversationWriter,
  runEmTurn,
  runningWorkSummary,
  shortWorkTitle,
  stripRowId,
  takeNextQueueItem,
} from '../src/services/emTurnRunner.js'
import { __resetOpenBoardForTests, setOpenBoard } from '../src/services/emTurnBoard.js'
import { __resetBoardActivityForTests, getBoardAttentionSnapshot } from '../src/services/emBoardActivity.js'
import { useNotesPane, useOpenNoteTitle } from '../src/services/notesPane.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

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

function createImmediatePacer({ onText }) {
  let text = ''
  return {
    push(next) {
      text = String(next || '')
      onText(text)
    },
    set(next) {
      text = String(next || '')
      onText(text)
    },
    flush() {},
    drain: () => Promise.resolve(),
    shownText: () => text,
  }
}

describe('emTurnRunner pure helpers', () => {
  it('shortens titles and formats detached running work summary', () => {
    expect(shortWorkTitle('   ')).toBe('Working on the board')
    expect(shortWorkTitle('Short task')).toBe('Short task')
    expect(shortWorkTitle('A'.repeat(50))).toBe(`${'A'.repeat(41)}…`)

    expect(runningWorkSummary(null, null)).toBeNull()
    expect(runningWorkSummary({ detached: false, userMessage: 'x' }, null)).toBeNull()
    expect(runningWorkSummary({ detached: true, userMessage: 'x' }, { steps: [{ description: 'Step 1' }] })).toBeNull()
    expect(runningWorkSummary({
      detached: true,
      userMessage: 'Organize sticky notes',
      activity: 'Grouping notes',
      waitingForBoard: true,
    }, null)).toEqual({
      title: 'Organize sticky notes',
      goal: 'Organize sticky notes',
      activity: 'Grouping notes',
      waitingForBoard: true,
    })
  })

  it('picks next queue item respecting work/chat lanes and readiness', () => {
    const q = [
      { id: 'q1', text: 'Followup', kind: 'work_followup' },
      { id: 'q2', text: 'Side question' },
    ]
    expect(takeNextQueueItem(q, { workBusy: false, chatBusy: false, ready: false })).toEqual({
      next: null,
      lane: null,
      rest: q,
    })
    expect(takeNextQueueItem(q, { workBusy: true, chatBusy: false, ready: true })).toEqual({
      next: { id: 'q2', text: 'Side question' },
      lane: 'chat',
      rest: [{ id: 'q1', text: 'Followup', kind: 'work_followup' }],
    })
    expect(takeNextQueueItem(q, { workBusy: false, chatBusy: false, ready: true })).toEqual({
      next: { id: 'q1', text: 'Followup', kind: 'work_followup' },
      lane: 'work',
      rest: [{ id: 'q2', text: 'Side question' }],
    })
    expect(takeNextQueueItem([{ id: 'q2', text: 'x' }], { workBusy: true, chatBusy: true, ready: true })).toEqual({
      next: null,
      lane: null,
      rest: [{ id: 'q2', text: 'x' }],
    })
  })

  it('builds detached work replies, strips _rowId, patches detached metadata, and formats comments', () => {
    expect(stripRowId({ role: 'assistant', content: 'hi', _rowId: 'r1' })).toEqual({ role: 'assistant', content: 'hi' })
    expect(stripRowId({ role: 'assistant', content: 'hi' })).toEqual({ role: 'assistant', content: 'hi' })

    const turn = { detachedTraces: ['Reading'], activity: 'Working' }
    const meta = {}
    applyDetachedWorkPatch(turn, meta, (draft) => ({
      ...draft,
      traces: [...draft.traces, 'Writing'],
      boardCheck: { attempted: 1, landed: 1, missing: [] },
      model: 'openai/gpt-5',
      effort: 'high',
      effortOverride: 'high',
    }))
    expect(turn.detachedTraces).toEqual(['Reading', 'Writing'])
    expect(meta).toEqual({
      boardCheck: { attempted: 1, landed: 1, missing: [] },
      model: 'openai/gpt-5',
      effort: 'high',
      effortOverride: 'high',
    })

    const reply = buildDetachedWorkReply({
      text: 'Opening sentence. Final result.',
      openingLength: 'Opening sentence.'.length,
      traces: turn.detachedTraces,
      meta,
      workLabel: 'Clean board',
      durationMs: 1200,
      at: 99,
    })
    expect(reply).toEqual({
      role: 'assistant',
      content: 'Final result.',
      traces: ['Reading', 'Writing'],
      workLabel: 'Clean board',
      boardCheck: { attempted: 1, landed: 1, missing: [] },
      model: 'openai/gpt-5',
      effort: 'high',
      effortOverride: 'high',
      durationMs: 1200,
      at: 99,
    })

    const errored = buildDetachedWorkReply({
      text: 'Partial',
      openingLength: 0,
      traces: [],
      meta: {},
      workLabel: 'Clean board',
      durationMs: 500,
      errorText: 'Connection timed out',
      at: 100,
    })
    expect(errored.content).toBe('Connection timed out')

    expect(commentFor('missing-pin', true, { getPins: () => [], getShapes: () => ({}) })).toEqual({ pinId: 'missing-pin' })
    const pin = { id: 'p1', shapeId: 's1', dx: 10, dy: 20, x: 0, y: 0 }
    const shape = { id: 's1', x: 100, y: 200, w: 50, h: 50 }
    expect(commentFor('p1', true, { getPins: () => [pin], getShapes: () => ({ s1: shape }) })).toEqual({
      pinId: 'p1',
      x: 110,
      y: 220,
      shapeId: 's1',
      glance: true,
    })
  })
})

describe('runEmTurn unified work and chat runner', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    __resetThreadTurnsForTests()
    __resetOpenBoardForTests()
    __resetBoardActivityForTests()
    setOpenBoard('other-board')
  })

  afterEach(() => {
    __resetBoardActivityForTests()
    __resetOpenBoardForTests()
    vi.unstubAllGlobals()
  })

  it('streams a work turn, drains pacer, strips _rowId, marks pin read/unread, and settles rows', async () => {
    const settledCalls = []
    let workBusyDuringSettle = null
    let tick = 1000
    const refreshTask = vi.fn()
    const noteReply = vi.fn()
    const streamCalls = []

    await runEmTurn({
      lane: 'work',
      text: 'Summarize board',
      thread: 'board-1:pin:p1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      pinId: 'p1',
      settledRows: [{ role: 'user', content: 'Earlier', at: 500 }],
      hasShell: true,
      isShowing: () => true,
      onSettled: (rows) => {
        workBusyDuringSettle = isThreadBusy('board-1:pin:p1')
        settledCalls.push(rows)
      },
      onRefreshTask: refreshTask,
      deps: {
        now: () => {
          tick += 250
          return tick
        },
        notesForEm: () => ({ open: false, openId: null, journalId: null }),
        commentFor: (pinId, firstInThread) => ({ pinId, glance: firstInThread }),
        createTextPacer: createImmediatePacer,
        getPinsStore: () => ({ activePinId: 'p2', noteReply }),
        isDocumentHidden: () => false,
        streamEm: async (params) => {
          streamCalls.push(params)
          params.onEvent({ type: 'thinking', text: 'Reading board', state: 'working' })
          params.onEvent({ type: 'content', content: 'Here is ' })
          params.onEvent({ type: 'content', content: 'the summary.' })
          params.onEvent({ type: 'done', conversationPersisted: true, model: 'openai/gpt-5', effort: 'high' })
        },
      },
    })

    expect(streamCalls).toHaveLength(1)
    expect(streamCalls[0].lane).toBeUndefined()
    expect(streamCalls[0].comment).toEqual({ pinId: 'p1', glance: false })
    expect(workBusyDuringSettle).toBe(true)
    expect(isThreadBusy('board-1:pin:p1')).toBe(false)
    expect(refreshTask).toHaveBeenCalledTimes(1)
    expect(noteReply).toHaveBeenCalledWith('p1', { read: false })
    expect(getBoardAttentionSnapshot().get('board-1')?.reason).toBe('done')

    expect(settledCalls).toHaveLength(1)
    const lastRow = settledCalls[0].at(-1)
    expect(lastRow._rowId).toBeUndefined()
    expect(lastRow).toMatchObject({
      role: 'assistant',
      content: 'Here is the summary.',
      traces: ['Reading board'],
      model: 'openai/gpt-5',
      effort: 'high',
      durationMs: 250,
    })
  })

  it('marks pin reply read when looking at the same active pin and marks Stopped on abort', async () => {
    setOpenBoard('board-1')
    const noteReply = vi.fn()
    const ui = buildTurnUi({
      turnThread: 'board-1:pin:p1',
      turnSurface: 'board-1',
      pinId: 'p1',
      isChat: false,
      isShowing: () => true,
      getPinsStore: () => ({ activePinId: 'p1', noteReply }),
      isDocumentHidden: () => false,
    })
    ui.onDone({ conversationPersisted: true })
    expect(noteReply).toHaveBeenCalledWith('p1', { read: true })

    const settledCalls = []
    await runEmTurn({
      lane: 'work',
      text: 'Long job',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => settledCalls.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async ({ signal }) => {
          const turn = threadTurn('board-1')
          turn.controller.abort()
          expect(signal.aborted).toBe(true)
          throw new DOMException('Aborted', 'AbortError')
        },
      },
    })

    expect(settledCalls[0].at(-1).traces).toEqual(['Stopped'])
    expect(getBoardAttentionSnapshot().get('board-1')).toBeUndefined()
  })

  it('detaches running work during concurrent chat turn and appends detached work reply on completion', async () => {
    let releaseWork
    const workStarted = new Promise((resolve) => {
      releaseWork = resolve
    })
    let finishWork
    const workGate = new Promise((resolve) => {
      finishWork = resolve
    })

    setBoardTask('board-1', { title: 'Timeline layout', steps: [] })
    const settledSnapshots = []

    const workPromise = runEmTurn({
      lane: 'work',
      text: 'Build a visual timeline',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => settledSnapshots.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async ({ onEvent }) => {
          onEvent({ type: 'thinking', text: 'Scanning cards', state: 'working' })
          releaseWork()
          await workGate
          onEvent({ type: 'thinking', text: 'Placing timeline', state: 'working' })
          onEvent({ type: 'content', content: 'Timeline placed.' })
          onEvent({ type: 'done', model: 'anthropic/claude-sonnet' })
        },
      },
    })

    await workStarted
    expect(isThreadBusy('board-1')).toBe(true)

    const chatStreamParams = []
    await runEmTurn({
      lane: 'chat',
      text: 'What is tracking?',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => settledSnapshots.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async (params) => {
          chatStreamParams.push(params)
          params.onEvent({ type: 'content', content: 'Uniform letter spacing.' })
          params.onEvent({ type: 'done' })
        },
      },
    })

    expect(chatStreamParams[0].lane).toBe('chat')
    expect(isChatBusy('board-1')).toBe(false)
    expect(isThreadBusy('board-1')).toBe(true)
    // Chat finished while work is still busy, so onSettled must not overwrite live work state.
    expect(settledSnapshots).toHaveLength(0)

    finishWork()
    await workPromise

    expect(isThreadBusy('board-1')).toBe(false)
    expect(boardTask('board-1')?.title).toBe('Timeline layout')
    expect(settledSnapshots).toHaveLength(1)
    expect(settledSnapshots[0].map((r) => [r.role, r.content])).toEqual([
      ['user', 'Build a visual timeline'],
      ['user', 'What is tracking?'],
      ['assistant', 'Uniform letter spacing.'],
      ['assistant', 'Timeline placed.'],
    ])
    expect(settledSnapshots[0].at(-1)).toMatchObject({
      workLabel: 'Timeline layout',
      traces: ['Scanning cards', 'Placing timeline'],
      model: 'anthropic/claude-sonnet',
    })
  })

  it('formats errors for work, detached work, and chat turns', async () => {
    const workSettled = []
    await runEmTurn({
      lane: 'work',
      text: 'Fail work',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => workSettled.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async () => { throw new Error('Network down') },
      },
    })
    expect(workSettled[0].at(-1).content).toBe('Network down')

    const chatSettled = []
    await runEmTurn({
      lane: 'chat',
      text: 'Fail chat',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => chatSettled.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async () => { throw new Error('Rate limited') },
      },
    })
    expect(chatSettled[0].at(-1).content).toBe('Rate limited')

    let releaseWork
    const started = new Promise((r) => { releaseWork = r })
    let failWork
    const gate = new Promise((r) => { failWork = r })
    const detachedSettled = []

    const p = runEmTurn({
      lane: 'work',
      text: 'Detached fail',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      onSettled: (rows) => detachedSettled.push(rows),
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async () => {
          releaseWork()
          await gate
          throw new Error('Provider unreachable')
        },
      },
    })
    await started
    await runEmTurn({
      lane: 'chat',
      text: 'Ping',
      thread: 'board-1',
      surface: 'board-1',
      requestSurfaceId: 'board-1',
      canvasId: 'board-1',
      settledRows: [],
      hasShell: false,
      isShowing: () => true,
      deps: {
        createTextPacer: createImmediatePacer,
        streamEm: async ({ onEvent }) => {
          onEvent({ type: 'content', content: 'Pong' })
          onEvent({ type: 'done' })
        },
      },
    })
    failWork()
    await p
    expect(detachedSettled[0].at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Provider unreachable',
      workLabel: 'Detached fail',
    })
    expect(threadRows('board-1').at(-1).content).toBe('Provider unreachable')
  })
})

describe('ChatMessageBody memoized stability', () => {
  let host
  let root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('exports a React.memo component and keeps DOM stable across parent re-renders', () => {
    expect(ChatMessageBody.$$typeof).toBe(Symbol.for('react.memo'))
    const assetPath = `/a6-asset/${'a'.repeat(64)}.png`
    const mdText = `**Bold** [ext](https://example.com) ![vault](${assetPath}) ![remote](https://evil.test/x.png)`

    let bumpParent
    function Harness() {
      const [tick, setTick] = useState(0)
      bumpParent = () => setTick((t) => t + 1)
      return createElement('div', { 'data-tick': tick }, createElement(ChatMessageBody, {
        docked: true,
        role: 'assistant',
        text: mdText,
      }))
    }

    act(() => root.render(createElement(Harness)))
    const mdNode = host.querySelector('.chat-markdown')
    expect(mdNode).not.toBeNull()
    expect(host.querySelector(`img[src="${assetPath}"]`)).not.toBeNull()
    expect(host.querySelector('img[src="https://evil.test/x.png"]')).toBeNull()
    expect(host.querySelector('a[href="https://evil.test/x.png"]')?.textContent).toBe('remote')

    mdNode.dataset.stableMarker = 'preserved'
    act(() => bumpParent())
    expect(host.querySelector('.chat-markdown')).toBe(mdNode)
    expect(host.querySelector('.chat-markdown')?.dataset.stableMarker).toBe('preserved')
  })
})

describe('useOpenNoteTitle O(1) selector behavior', () => {
  let host
  let root

  beforeEach(() => {
    useCanvasStore.getState().reset()
    useNotesPane.setState({ open: false, side: 'right', focus: false, target: 'journal', board: 'b1' })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    act(() => root.unmount())
    host.remove()
  })

  it('returns null without scanning shapes when closed or on list, and uses O(1) lookup when open', () => {
    let renderCount = 0
    let latestTitle = null
    function Probe() {
      renderCount += 1
      latestTitle = useOpenNoteTitle()
      return createElement('span', null, latestTitle || '')
    }

    act(() => {
      useCanvasStore.getState().addShape({
        id: 'doc-1',
        type: 'document',
        x: 0,
        y: 0,
        w: 300,
        h: 400,
        props: { title: 'Plan', content: '<p>Hi</p>' },
      })
      useCanvasStore.getState().addShape({
        id: 'sticky-1',
        type: 'note',
        x: 400,
        y: 0,
        w: 200,
        h: 200,
        props: { variant: 'sticky', content: 'Side note' },
      })
      useCanvasStore.getState().addShape({
        id: 'journal-1',
        type: 'document',
        pageId: HIDDEN_PAGE_ID,
        x: 0,
        y: 0,
        w: 300,
        h: 400,
        props: { title: 'Board journal', content: '' },
        meta: { a6Kind: JOURNAL_KIND },
      })
    })

    const valuesSpy = vi.spyOn(Object, 'values')

    act(() => root.render(createElement(Probe)))
    expect(latestTitle).toBeNull()
    expect(renderCount).toBe(1)
    expect(valuesSpy).not.toHaveBeenCalled()

    // Dragging/updating shapes while closed does not scan shapes or re-render.
    act(() => useCanvasStore.getState().updateShape('sticky-1', { x: 450 }))
    expect(latestTitle).toBeNull()
    expect(renderCount).toBe(1)
    expect(valuesSpy).not.toHaveBeenCalled()

    // Open on list also avoids scanning shapes.
    act(() => useNotesPane.setState({ open: true, target: 'list' }))
    expect(latestTitle).toBeNull()
    act(() => useCanvasStore.getState().updateShape('sticky-1', { x: 480 }))
    expect(valuesSpy).not.toHaveBeenCalled()

    // Open on a specific shape uses O(1) shapes[target] lookup.
    act(() => useNotesPane.setState({ open: true, target: 'doc-1' }))
    expect(latestTitle).toBe('Plan')
    const rendersOnDoc = renderCount
    valuesSpy.mockClear()

    act(() => useCanvasStore.getState().updateShape('sticky-1', { x: 520 }))
    expect(renderCount).toBe(rendersOnDoc)
    expect(valuesSpy).not.toHaveBeenCalled()

    act(() => useCanvasStore.getState().updateShape('doc-1', { props: { title: 'Updated Plan', content: '<p>Hi</p>' } }))
    expect(latestTitle).toBe('Updated Plan')
    expect(valuesSpy).not.toHaveBeenCalled()

    // Open on journal caches lastJournalId after initial find and uses O(1) lookup afterwards.
    act(() => useNotesPane.setState({ open: true, target: 'journal' }))
    expect(latestTitle).toBe('Board journal')
    const rendersOnJournal = renderCount
    valuesSpy.mockClear()

    act(() => useCanvasStore.getState().updateShape('sticky-1', { x: 560 }))
    expect(renderCount).toBe(rendersOnJournal)
    expect(valuesSpy).not.toHaveBeenCalled()

    // Falls back cleanly when a new board replaces the journal with a new id.
    act(() => {
      useCanvasStore.getState().loadSnapshot({
        version: 2,
        shapes: {
          'journal-2': {
            id: 'journal-2',
            type: 'document',
            pageId: HIDDEN_PAGE_ID,
            x: 0,
            y: 0,
            w: 300,
            h: 400,
            props: { title: 'Board journal', content: '<p>B2</p>' },
            meta: { a6Kind: JOURNAL_KIND },
          },
          'sticky-2': {
            id: 'sticky-2',
            type: 'note',
            x: 10,
            y: 10,
            w: 200,
            h: 200,
            props: { variant: 'sticky', content: 'Two' },
          },
        },
        pages: { 'page-1': { id: 'page-1', name: 'Board 2', index: 0 } },
        currentPageId: 'page-1',
        camera: { x: 0, y: 0, z: 1 },
      })
    })
    expect(latestTitle).toBe('Board journal')
    valuesSpy.mockClear()
    act(() => useCanvasStore.getState().updateShape('sticky-2', { x: 40 }))
    expect(valuesSpy).not.toHaveBeenCalled()
  })
})

describe('throttled conversation writes and debounced draft flushing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('throttles busy writeLocalConversation calls and flushes on idle, thread switch, or explicit flush', () => {
    const writes = []
    const writer = createThrottledConversationWriter({
      write: (thread, messages) => writes.push({ thread, count: messages.length }),
    })

    // First busy write for a thread commits immediately, then throttles for CONVERSATION_WRITE_THROTTLE_MS.
    writer.persist('board-1', [{ role: 'user', content: 'hi' }], { busy: true })
    expect(writes).toEqual([{ thread: 'board-1', count: 1 }])

    for (let i = 2; i <= 10; i += 1) {
      vi.advanceTimersByTime(50)
      writer.persist('board-1', Array.from({ length: i }, (_, idx) => ({ role: 'assistant', content: String(idx) })), { busy: true })
    }
    expect(writes).toHaveLength(1)

    vi.advanceTimersByTime(CONVERSATION_WRITE_THROTTLE_MS)
    expect(writes).toEqual([
      { thread: 'board-1', count: 1 },
      { thread: 'board-1', count: 10 },
    ])

    // Thread switch flushes previous pending busy write synchronously.
    writer.persist('board-1', [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], { busy: true })
    expect(writes).toHaveLength(2)
    writer.persist('board-2', [{ role: 'user', content: 'c' }], { busy: false })
    expect(writes).toEqual([
      { thread: 'board-1', count: 1 },
      { thread: 'board-1', count: 10 },
      { thread: 'board-1', count: 2 },
      { thread: 'board-2', count: 1 },
    ])

    // !busy flushes immediately without waiting for timer; flush() handles pending & empty states.
    writer.persist('board-2', [{ role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }], { busy: true })
    expect(writer.flush()).toBe(true)
    expect(writer.flush()).toBe(false)
    expect(writes.at(-1)).toEqual({ thread: 'board-2', count: 2 })
  })

  it('debounces draft writes by 250ms and flushes synchronously on switch, submit, or flush', () => {
    const writes = []
    const writer = createDebouncedDraftWriter({
      write: (thread, text) => writes.push({ thread, text }),
    })

    writer.schedule('board-1', 'h')
    vi.advanceTimersByTime(100)
    writer.schedule('board-1', 'he')
    vi.advanceTimersByTime(100)
    writer.schedule('board-1', 'hello')
    expect(writes).toEqual([])

    vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS - 1)
    expect(writes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(writes).toEqual([{ thread: 'board-1', text: 'hello' }])

    // Thread switch flushes pending draft immediately.
    writer.schedule('board-1', 'unsent')
    writer.schedule('board-2', 'other')
    expect(writes).toEqual([
      { thread: 'board-1', text: 'hello' },
      { thread: 'board-1', text: 'unsent' },
    ])

    // Submit clears immediately and cancels pending timer.
    writer.writeNow('board-2', '')
    expect(writes.at(-1)).toEqual({ thread: 'board-2', text: '' })
    vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS * 2)
    expect(writes).toHaveLength(3)

    // Explicit flush writes pending synchronously.
    writer.schedule('board-2', 'keep')
    expect(writer.flush()).toBe(true)
    expect(writer.flush()).toBe(false)
    expect(writes.at(-1)).toEqual({ thread: 'board-2', text: 'keep' })
  })
})
