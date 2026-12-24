// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerPendingVoiceApproval,
  dismissVoiceSummary,
  notifyVoiceBoardChanged,
  notifyVoiceLocationChanged,
  setVoiceShellControls,
  startEmVoice,
  stopEmVoice,
  stopVoiceBoardWork,
  toggleVoiceCameraFollow,
  toggleVoiceCaptions,
  toggleVoiceMute,
  useEmVoice,
} from '../src/services/emVoiceSession.js'
import { readLocalConversation } from '../src/services/museConversationSession.js'

function createFakeTransportRig(meta = { model: 'gpt-realtime-2.1-mini', voice: 'marin', summaryEnabled: true }) {
  const sent = []
  let handlers = null
  let muted = false
  const transport = {
    meta,
    send: vi.fn((payload) => {
      sent.push(payload)
      return true
    }),
    setMuted: vi.fn((next) => { muted = next; return muted }),
    isMuted: () => muted,
    close: vi.fn(),
  }
  const openVoiceWebRtcTransport = vi.fn(async (opts) => {
    handlers = opts
    await opts.negotiateSdp('v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n')
    opts.onOpen?.()
    return transport
  })
  return {
    sent,
    transport,
    openVoiceWebRtcTransport,
    emit: (event) => handlers?.onEvent?.(event),
    emitUserLevel: (lvl) => handlers?.onUserLevel?.(lvl),
  }
}

function createFakeCanvasStore() {
  const state = {
    shapes: { n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { content: 'Sketch plan' } } },
    selectedIds: new Set(['n1']),
    camera: { x: 0, y: 0, z: 1 },
  }
  return { subscribe: () => () => {}, getState: () => state }
}

describe('emVoiceSession', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(async () => {
    await stopEmVoice({ abortWork: true })
    dismissVoiceSummary()
    setVoiceShellControls({})
    vi.useRealTimers()
  })

  it('keeps voice turns ephemeral, tracks ordered async ASR, computes cost, and builds default call summary', async () => {
    const rig = createFakeTransportRig()
    const summaryRequests = []
    const fetchMock = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body)
      if (url === '/api/em/voice/session') {
        return new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini', voice: 'marin', summaryEnabled: true }), { status: 200 })
      }
      if (url === '/api/em/voice/summary') {
        summaryRequests.push(body)
        return new Response(JSON.stringify({
          ok: true,
          title: 'Full canvas talk',
          bullets: ['Gave the board full room'],
          gist: 'Switched to full canvas view.',
          markdown: '### Full canvas talk\n- Gave the board full room',
          source: 'llm',
        }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    const setEmOpen = vi.fn()
    setVoiceShellControls({ setEmOpen, setSidebarVisible: vi.fn(), openSettings: vi.fn(), isEmOpen: () => false })

    await startEmVoice({
      surfaceId: 'home',
      canvasId: 'home',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        collectCanvasContext: () => ({ shapes: [{ id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { content: 'Sketch plan' } }], selectedIds: ['n1'] }),
        cancelDictation: async () => {},
      },
    })

    // User speaks; ASR completes AFTER Em already responds -> order stays user, then assistant!
    rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
    rig.emit({ type: 'response.created', response: { id: 'resp_1' } })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_1',
      call_id: 'call_1',
      name: 'set_canvas_layout',
      arguments: JSON.stringify({ view: 'full_canvas' }),
    })
    rig.emit({
      type: 'response.done',
      response: {
        id: 'resp_1',
        status: 'completed',
        usage: {
          input_token_details: { text_tokens: 500, audio_tokens: 1000, cached_tokens_details: { text_tokens: 400, audio_tokens: 800 } },
          output_token_details: { text_tokens: 100, audio_tokens: 400 },
        },
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(setEmOpen).toHaveBeenCalledWith(false)
    expect(useEmVoice.getState().sessionCostUsd).toBeGreaterThan(0)

    rig.emit({ type: 'response.created', response: { id: 'resp_2' } })
    rig.emit({ type: 'output_audio_buffer.started' })
    rig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'resp_2', delta: 'Giving you room.' })
    rig.emit({ type: 'response.output_audio_transcript.done', response_id: 'resp_2', item_id: 'a1', transcript: 'Giving you room.' })
    rig.emit({ type: 'output_audio_buffer.stopped' })
    rig.emit({ type: 'response.done', response: { id: 'resp_2', status: 'completed' } })

    // Late async user transcript fills slot u1 BEFORE Em turn a1.
    rig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Open the full canvas' })
    expect(useEmVoice.getState().sessionTurns.map((t) => [t.role, t.text])).toEqual([
      ['user', 'Open the full canvas'],
      ['assistant', 'Giving you room.'],
    ])

    // Nothing persisted to chat sidebar localStorage or /api/em/voice/turns.
    expect(readLocalConversation('home')).toEqual([])
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/em/voice/turns')).toBe(false)

    // Toggles
    expect(toggleVoiceMute()).toBe(true)
    expect(toggleVoiceCameraFollow()).toBe(false)
    expect(toggleVoiceCaptions()).toBe(false)

    // Board switch appends silent system note without session.update
    notifyVoiceBoardChanged('project-alpha', 'project-alpha')
    expect(rig.sent.some((msg) => msg.item?.content?.[0]?.text?.includes('[BOARD SWITCHED]'))).toBe(true)

    await stopEmVoice()
    expect(useEmVoice.getState().phase).toBe('idle')
    expect(summaryRequests).toHaveLength(1)
    expect(useEmVoice.getState().summary).toMatchObject({
      status: 'ready',
      surfaceId: 'project-alpha',
      title: 'Full canvas talk',
      savedToNotes: false,
    })
  })

  it('guards barge-in transcripts by response_id and flushes pending selection on speech_started', async () => {
    const rig = createFakeTransportRig()
    const flushPendingSelection = vi.fn(() => true)
    await startEmVoice({
      surfaceId: 'home',
      canvasId: 'home',
      deps: {
        fetch: async () => new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini', voice: 'marin' }), { status: 200 }),
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        startVoiceContextSync: () => ({ stop: vi.fn(), resetBaseline: vi.fn(), flushPendingSelection }),
        collectCanvasContext: () => ({ shapes: [], selectedIds: [] }),
        cancelDictation: async () => {},
      },
    })

    rig.emit({ type: 'response.created', response: { id: 'resp_old' } })
    rig.emit({ type: 'output_audio_buffer.started' })
    rig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'resp_old', delta: 'First few words' })

    // User barges in mid-sentence -> selection flushes and spoken-so-far text locks in.
    rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u_barge' })
    expect(flushPendingSelection).toHaveBeenCalledTimes(1)
    rig.emit({ type: 'output_audio_buffer.cleared' })
    rig.emit({ type: 'response.done', response: { id: 'resp_old', status: 'cancelled' } })
    // Late unspoken overshoot transcript for cancelled resp_old must NOT clobber caption.
    rig.emit({ type: 'response.output_audio_transcript.done', response_id: 'resp_old', item_id: 'a_old', transcript: 'First few words and lots of unspoken text.' })

    expect(useEmVoice.getState().lastCaption).toMatchObject({ role: 'assistant', text: 'First few words', interrupted: true })
    expect(useEmVoice.getState().sessionTurns[0]).toMatchObject({ role: 'assistant', text: 'First few words', interrupted: true })
  })

  it('forwards notesForEm, voiceWork:true, and cross-board approval metadata to streamEm', async () => {
    const rig = createFakeTransportRig()
    const answerApprovalMock = vi.fn(async () => ({ ok: true }))
    const streamEmMock = vi.fn(({ onEvent }) => new Promise((resolve) => {
      onEvent({
        type: 'approval_request',
        approvalId: 'app-other',
        description: 'Delete 2 items?',
        count: 2,
        board: { id: 'project-beta', title: 'Beta Launch' },
      })
      setTimeout(() => {
        onEvent({ type: 'content', content: 'Updated.' })
        resolve()
      }, 2000)
    }))

    await startEmVoice({
      surfaceId: 'home',
      canvasId: 'home',
      deps: {
        fetch: async () => new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini', voice: 'marin' }), { status: 200 }),
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        collectCanvasContext: () => ({ shapes: [], selectedIds: [] }),
        notesForEm: () => ({ open: true, openId: 'doc1', journalId: 'j1' }),
        streamEm: streamEmMock,
        answerApproval: answerApprovalMock,
        cancelDictation: async () => {},
      },
    })

    vi.useFakeTimers()
    rig.emit({ type: 'response.created', response: { id: 'resp_work' } })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_work',
      call_id: 'call_work',
      name: 'work_on_board',
      arguments: JSON.stringify({ instruction: 'Clean up Beta Launch.' }),
    })
    rig.emit({ type: 'response.done', response: { id: 'resp_work', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1650)

    expect(streamEmMock).toHaveBeenCalledWith(expect.objectContaining({
      voiceWork: true,
      notes: { open: true, openId: 'doc1', journalId: 'j1' },
    }))
    expect(useEmVoice.getState().boardWork?.approval).toMatchObject({
      approvalId: 'app-other',
      board: { id: 'project-beta', title: 'Beta Launch' },
    })
    expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('Beta Launch'))).toBe(true)
    expect(await answerPendingVoiceApproval(true)).toEqual({ ok: true, approved: true })
    expect(answerApprovalMock).toHaveBeenCalledWith('app-other', true)

    await vi.advanceTimersByTimeAsync(500)
    vi.useRealTimers()
    expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('WORKER STOPPED, NOTHING RUNNING NOW'))).toBe(true)
  })

  it('auto-pauses mic when idle, detects echo, and sends tail [NOW VIEWING] notes without session.update', async () => {
    vi.useFakeTimers()
    const rig = createFakeTransportRig()
    const syncStop = vi.fn()
    const syncReset = vi.fn()
    const startVoiceContextSync = vi.fn(() => ({ stop: syncStop, resetBaseline: syncReset, flushPendingSelection: vi.fn() }))

    await startEmVoice({
      pathname: '/',
      deps: {
        idlePauseMs: 5000,
        fetch: async (url, init) => {
          if (String(url) === '/api/em/voice/context') {
            const parsed = JSON.parse(init.body)
            return new Response(JSON.stringify({
              ok: true,
              boardTitle: 'Today',
              locationSnapshot: `### Live board\nOpen board: "${parsed.surfaceId || 'Home Desk'}"`,
            }), { status: 200 })
          }
          return new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini', voice: 'marin' }), { status: 200 })
        },
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        collectCanvasContext: () => ({ shapes: [{ id: 's1' }], selectedIds: [] }),
        startVoiceContextSync,
        whenBoardOpen: vi.fn(async () => true),
        cancelDictation: async () => {},
      },
    })

    // Navigate Desk -> Board: MUST send [NOW VIEWING] system note and ZERO session.update!
    notifyVoiceLocationChanged({ pathname: '/canvas/2026-12-24', surfaceId: 'daily-2026-12-24', canvasId: 'daily-2026-12-24' })
    await vi.advanceTimersByTimeAsync(50)
    expect(rig.sent.some((m) => m.type === 'session.update')).toBe(false)
    expect(rig.sent.some((m) => m.item?.role === 'system' && m.item?.content?.[0]?.text?.includes('[NOW VIEWING]'))).toBe(true)

    // Repeated speaker echo while speaking triggers one-time echoWarning.
    rig.emit({ type: 'output_audio_buffer.started' })
    rig.emitUserLevel(0.4)
    await vi.advanceTimersByTimeAsync(1000)
    rig.emitUserLevel(0.4)
    await vi.advanceTimersByTimeAsync(1000)
    rig.emitUserLevel(0.4)
    expect(useEmVoice.getState().echoWarning).toBe(true)
    rig.emit({ type: 'output_audio_buffer.stopped' })

    // Idle auto-pause mutes mic cleanly.
    await vi.advanceTimersByTimeAsync(5100)
    expect(useEmVoice.getState().muted).toBe(true)
    expect(useEmVoice.getState().idlePaused).toBe(true)
  })

  it('applies mute toggled while connecting and aborts connect when stopped early', async () => {
    let resolveSdp
    const sdpPending = new Promise((resolve) => { resolveSdp = resolve })
    const rig = createFakeTransportRig()
    const openTransport = vi.fn(async (opts) => {
      await sdpPending
      expect(opts.initialMuted).toBe(true)
      return rig.transport
    })
    const startPromise = startEmVoice({
      surfaceId: 'home',
      deps: {
        fetch: async () => new Response(JSON.stringify({ sdpAnswer: 'v=0' }), { status: 200 }),
        openVoiceWebRtcTransport: openTransport,
        canvasStore: createFakeCanvasStore(),
        cancelDictation: async () => {},
      },
    })
    expect(useEmVoice.getState().phase).toBe('connecting')
    expect(toggleVoiceMute()).toBe(true)
    resolveSdp()
    await startPromise
    expect(rig.transport.setMuted).toHaveBeenCalledWith(true)
    await stopEmVoice()

    let receivedSignal = null
    const hangupOpen = vi.fn(async (opts) => {
      receivedSignal = opts.signal
      return new Promise((resolve) => {
        opts.signal.addEventListener('abort', () => resolve(null), { once: true })
      })
    })
    const pendingStart = startEmVoice({
      surfaceId: 'home',
      deps: {
        fetch: async () => new Response(JSON.stringify({ sdpAnswer: 'v=0' }), { status: 200 }),
        openVoiceWebRtcTransport: hangupOpen,
        canvasStore: createFakeCanvasStore(),
        cancelDictation: async () => {},
      },
    })
    await Promise.resolve()
    await stopEmVoice()
    await pendingStart
    expect(receivedSignal?.aborted).toBe(true)
    expect(useEmVoice.getState().phase).toBe('idle')
  })

  it('discards cancelled tool calls, orders barge-in turns cleanly, and gates responses while user speaks', async () => {
    const rig = createFakeTransportRig()
    const streamEmMock = vi.fn(() => new Promise(() => {}))
    await startEmVoice({
      surfaceId: 'home',
      deps: {
        fetch: async () => new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini' }), { status: 200 }),
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        streamEm: streamEmMock,
        cancelDictation: async () => {},
      },
    })

    // Cancelled response must NEVER execute buffered tool calls.
    rig.emit({ type: 'response.created', response: { id: 'resp_cancel' } })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_cancel',
      call_id: 'call_drop',
      name: 'work_on_board',
      arguments: JSON.stringify({ instruction: 'Delete everything.' }),
    })
    rig.emit({ type: 'response.done', response: { id: 'resp_cancel', status: 'cancelled' } })
    await Promise.resolve()
    expect(streamEmMock).not.toHaveBeenCalled()

    // Barge-in AFTER transcript.done while audio is still playing marks turn interrupted BEFORE user slot.
    rig.emit({ type: 'response.created', response: { id: 'resp_em' } })
    rig.emit({ type: 'output_audio_buffer.started', response_id: 'resp_em' })
    rig.emit({ type: 'response.output_audio_transcript.delta', response_id: 'resp_em', delta: 'Long answer here.' })
    rig.emit({ type: 'response.output_audio_transcript.done', response_id: 'resp_em', item_id: 'a_em', transcript: 'Long answer here.' })
    rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u_after' })
    rig.emit({ type: 'output_audio_buffer.stopped', response_id: 'resp_em' })
    rig.emit({ type: 'response.done', response: { id: 'resp_em', status: 'cancelled' } })
    rig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u_after', transcript: 'Hold on.' })

    expect(useEmVoice.getState().sessionTurns.map((t) => [t.role, t.text, Boolean(t.interrupted)])).toEqual([
      ['assistant', 'Long answer here.', true],
      ['user', 'Hold on.', false],
    ])
  })

  it('targets originSurfaceId on stop, preserves replacement work, summarizes dropped calls, and ignores dismissed summaries', async () => {
    const rig = createFakeTransportRig()
    const stopEmTurnMock = vi.fn(async () => ({ ok: true }))
    let resolveFirst
    let callCount = 0
    const streamEmMock = vi.fn(({ signal, onEvent }) => new Promise((resolve) => {
      callCount += 1
      if (callCount === 1) {
        resolveFirst = resolve
        signal.addEventListener('abort', () => {
          onEvent({ type: 'done', stopped: true })
        })
      }
    }))
    let resolveSummary
    const fetchMock = vi.fn(async (url) => {
      if (url === '/api/em/voice/session') return new Response(JSON.stringify({ sdpAnswer: 'v=0', summaryEnabled: true }), { status: 200 })
      if (url === '/api/em/voice/summary') return new Promise((resolve) => { resolveSummary = resolve })
      return new Response('{}', { status: 200 })
    })

    await startEmVoice({
      surfaceId: 'board-a',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        streamEm: streamEmMock,
        stopEmTurn: stopEmTurnMock,
        whenBoardOpen: vi.fn(async () => true),
        cancelDictation: async () => {},
      },
    })

    vi.useFakeTimers()
    rig.emit({ type: 'response.created', response: { id: 'r_w1' } })
    rig.emit({ type: 'response.function_call_arguments.done', response_id: 'r_w1', call_id: 'c_w1', name: 'work_on_board', arguments: JSON.stringify({ instruction: 'Work A.' }) })
    rig.emit({ type: 'response.done', response: { id: 'r_w1', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1650)

    // Switch to board-b and start replacement work; aborted run 1 must not clear boardWork!
    notifyVoiceLocationChanged({ pathname: '/project/b', surfaceId: 'project-b', canvasId: 'project-b' })
    rig.emit({ type: 'response.created', response: { id: 'r_w2' } })
    rig.emit({ type: 'response.function_call_arguments.done', response_id: 'r_w2', call_id: 'c_w2', name: 'work_on_board', arguments: JSON.stringify({ instruction: 'Work B.' }) })
    rig.emit({ type: 'response.done', response: { id: 'r_w2', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1650)
    resolveFirst()
    await Promise.resolve()
    await Promise.resolve()
    expect(useEmVoice.getState().boardWork?.instruction).toBe('Work B.')

    // Now stop work after switching to board-c -> must stop project-b (origin), NOT project-c!
    notifyVoiceLocationChanged({ pathname: '/project/c', surfaceId: 'project-c', canvasId: 'project-c' })
    rig.emit({ type: 'response.created', response: { id: 'r_stop' } })
    rig.emit({ type: 'response.function_call_arguments.done', response_id: 'r_stop', call_id: 'c_stop', name: 'stop_board_work', arguments: '{}' })
    rig.emit({ type: 'response.done', response: { id: 'r_stop', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(20)
    vi.useRealTimers()
    expect(stopEmTurnMock).toHaveBeenCalledWith('project-b')

    // Dropped call with >=2 turns still triggers summary & preserves disconnectError; dismissing drops late result.
    rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
    rig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' })
    rig.emit({ type: 'response.created', response: { id: 'r_hi' } })
    rig.emit({ type: 'response.output_audio_transcript.done', response_id: 'r_hi', item_id: 'a_hi', transcript: 'Hey there.' })
    const stopPromise = stopEmVoice({ error: 'Connection lost' })
    expect(useEmVoice.getState().summary).toMatchObject({ status: 'loading', disconnectError: 'Connection lost' })
    dismissVoiceSummary()
    resolveSummary(new Response(JSON.stringify({ ok: true, title: 'Late', bullets: ['x'], gist: 'x', markdown: 'x' }), { status: 200 }))
    await stopPromise
    expect(useEmVoice.getState().summary).toBeNull()
  })

  it('keeps in-flight board work alive when voice ends, adopts it on restart, and stops only on explicit stopVoiceBoardWork', async () => {
    const rig1 = createFakeTransportRig()
    const rig2 = createFakeTransportRig()
    const stopEmTurnMock = vi.fn(async () => ({ ok: true }))
    let resolveWork
    let workSignal = null
    let streamOnEvent = null
    const streamEmMock = vi.fn(({ signal, onEvent }) => {
      workSignal = signal
      streamOnEvent = onEvent
      return new Promise((resolve) => { resolveWork = resolve })
    })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sdpAnswer: 'v=0', summaryEnabled: false }), { status: 200 }))

    await startEmVoice({
      surfaceId: 'project-research',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig1.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        streamEm: streamEmMock,
        stopEmTurn: stopEmTurnMock,
        cancelDictation: async () => {},
      },
    })

    vi.useFakeTimers()
    rig1.emit({ type: 'response.created', response: { id: 'r_res1' } })
    rig1.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'r_res1',
      call_id: 'c_res1',
      name: 'work_on_board',
      arguments: JSON.stringify({ instruction: 'Deep dive Claude Shannon talks.', kind: 'research' }),
    })
    rig1.emit({ type: 'response.done', response: { id: 'r_res1', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1650)

    expect(workSignal?.aborted).toBe(false)
    expect(useEmVoice.getState().boardWork?.instruction).toBe('Deep dive Claude Shannon talks.')

    // Ending the voice call detaches work WITHOUT aborting it or clearing boardWork.
    await stopEmVoice()
    expect(useEmVoice.getState().phase).toBe('idle')
    expect(workSignal?.aborted).toBe(false)
    expect(stopEmTurnMock).not.toHaveBeenCalled()
    expect(useEmVoice.getState().boardWork?.instruction).toBe('Deep dive Claude Shannon talks.')

    // Restarting Voice Em adopts the running work and sends [BOARD WORK IN PROGRESS].
    await startEmVoice({
      surfaceId: 'project-research',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig2.openVoiceWebRtcTransport,
        canvasStore: createFakeCanvasStore(),
        streamEm: streamEmMock,
        stopEmTurn: stopEmTurnMock,
        cancelDictation: async () => {},
      },
    })
    expect(rig2.sent.some((m) => m.item?.content?.[0]?.text?.includes('[BOARD WORK IN PROGRESS]'))).toBe(true)

    // Completing the adopted work notifies the restarted session cleanly.
    streamOnEvent({ type: 'content', content: 'Added Shannon notes.' })
    resolveWork()
    await Promise.resolve()
    await Promise.resolve()
    expect(rig2.sent.some((m) => m.item?.content?.[0]?.text?.includes('[BOARD WORK DONE'))).toBe(true)
    expect(useEmVoice.getState().boardWork).toBeNull()

    // Explicit stopVoiceBoardWork aborts a second task on its origin board.
    rig2.emit({ type: 'response.created', response: { id: 'r_res2' } })
    rig2.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'r_res2',
      call_id: 'c_res2',
      name: 'work_on_board',
      arguments: JSON.stringify({ instruction: 'Second research pass.', kind: 'research' }),
    })
    rig2.emit({ type: 'response.done', response: { id: 'r_res2', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1650)
    vi.useRealTimers()
    expect(stopVoiceBoardWork()).toBe(true)
    expect(workSignal?.aborted).toBe(true)
    expect(stopEmTurnMock).toHaveBeenCalledWith('project-research')
    expect(useEmVoice.getState().boardWork).toBeNull()
  })
})
