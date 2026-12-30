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
    expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('FINISHED, NOTHING RUNNING NOW'))).toBe(true)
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

  it('strips round-1 preambles, keeps >220-char research replies with landedEdit status, shares ephemeral voiceContext while persisting substantive tasks to sidebar thread, and forwards workEvents on summary', async () => {
    const rig = createFakeTransportRig({ model: 'gpt-realtime-2.1-mini', voice: 'marin', summaryEnabled: true })
    const summaryRequests = []
    const workerCalls = []
    const threadUpdatedEvents = []
    const onThreadUpdated = (ev) => threadUpdatedEvents.push(ev.detail)
    window.addEventListener('a6:em-conversation-updated', onThreadUpdated)
    const streamEmMock = vi.fn((opts) => {
      workerCalls.push(opts)
      const callIdx = workerCalls.length
      return new Promise((resolve) => {
        setTimeout(() => {
          if (callIdx === 1) {
            opts.onEvent({ type: 'content', content: 'I’ll look for Katie Dill’s talks and writing first.' })
            opts.onEvent({ type: 'thinking', text: 'Searching the web…' })
            opts.onEvent({
              type: 'content',
              content: 'Found Katie Dill (Head of Design at Stripe). Key sources: '
                + '1. Lenny’s Podcast (https://www.lennysnewsletter.com/p/building-beautiful-products-with) — quality reviews, essential journeys, and removing interference. '
                + '2. Peter Yang interview (https://creatoreconomy.so/p/how-stripe-crafts-quality-products-katie-dill) — friction logs and minimum viable quality product. '
                + '3. Dive Club 2026 (https://rss.com/podcasts/diveclub/2571450/) — Protodash and AI-era craft.',
            })
            opts.onEvent({ type: 'done', toolsUsed: ['web_search', 'read_page'], landedEdit: false, conversationPersisted: true })
          } else if (callIdx === 2) {
            opts.onEvent({ type: 'content', content: 'Which existing note should I move?' })
            opts.onEvent({ type: 'done', toolsUsed: [], landedEdit: false, conversationPersisted: false })
          } else {
            opts.onEvent({ type: 'content', content: 'Placed Katie Dill research doc on the board.' })
            opts.onEvent({ type: 'done', toolsUsed: ['search_and_create_document'], landedEdit: true, conversationPersisted: true })
          }
          resolve()
        }, callIdx === 2 ? 400 : 120)
      })
    })
    const fetchMock = vi.fn(async (url, init) => {
      if (url === '/api/em/voice/session') {
        return new Response(JSON.stringify({ sdpAnswer: 'v=0', model: 'gpt-realtime-2.1-mini', voice: 'marin', summaryEnabled: true }), { status: 200 })
      }
      if (url === '/api/em/voice/summary') {
        summaryRequests.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ ok: true, title: 'Katie Dill', bullets: ['Sourced'], gist: 'Researched Katie Dill.', markdown: '### Katie Dill', source: 'fallback' }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    try {
      await startEmVoice({
        surfaceId: 'research-board',
        canvasId: 'research-board',
        deps: {
          fetch: fetchMock,
          openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
          canvasStore: createFakeCanvasStore(),
          streamEm: streamEmMock,
          cancelDictation: async () => {},
        },
      })

      vi.useFakeTimers()
      rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u_r1' })
      rig.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'u_r1' })
      rig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u_r1', transcript: 'Research Katie Dill at Stripe.' })
      rig.emit({ type: 'response.created', response: { id: 'r_r1' } })
      rig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_r1',
        call_id: 'c_r1',
        name: 'work_on_board',
        arguments: JSON.stringify({ instruction: 'Research Katie Dill at Stripe and add cited findings.', kind: 'research' }),
      })
      rig.emit({ type: 'response.done', response: { id: 'r_r1', status: 'completed' } })
      await vi.advanceTimersByTimeAsync(200)

      const doneNote1 = rig.sent.find((m) => m.item?.content?.[0]?.text?.includes('TEXT ONLY (NO BOARD CHANGES MADE)'))?.item?.content?.[0]?.text || ''
      expect(doneNote1).toContain('Katie Dill')
      expect(doneNote1).toContain('https://rss.com/podcasts/diveclub/2571450/')
      expect(doneNote1).not.toContain('I’ll look for Katie Dill’s talks and writing first.')
      expect(doneNote1).toContain('Own what you put down or found in first person')
      expect(workerCalls[0]).toMatchObject({ voiceWork: true, voiceWorkKind: 'research' })
      expect(workerCalls[0].chatHistory).toEqual([])
      expect(workerCalls[0].voiceContext.turns.some((t) => t.text === 'Research Katie Dill at Stripe.')).toBe(true)
      // Persisted research task synced as an Em-only sidebar row with quiet eyebrow (zero fake user bubble).
      const synced = readLocalConversation('research-board')
      expect(synced).toHaveLength(1)
      expect(synced[0]).toMatchObject({
        role: 'assistant',
        fromVoice: true,
        workLabel: 'From voice · Research',
        content: expect.stringContaining('Found Katie Dill (Head of Design at Stripe).'),
      })
      expect(threadUpdatedEvents).toEqual([{ surfaceId: 'research-board' }])

      // Second call (conversationPersisted:false quick_edit returning text-only clarification) must speak aloud,
      // receive ONLY durable board history in chatHistory, receive spoken turns + prior workOutputs in voiceContext,
      // and NOT append to readLocalConversation or emit a thread update.
      rig.emit({ type: 'response.created', response: { id: 'r_e1' } })
      rig.emit({ type: 'response.output_audio_transcript.done', response_id: 'r_e1', item_id: 'a_e1', transcript: 'I found three strong Katie Dill sources.' })
      rig.emit({ type: 'response.done', response: { id: 'r_e1', status: 'completed' } })
      rig.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u_r2' })
      rig.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'u_r2' })
      rig.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u_r2', transcript: 'Move the note.' })
      rig.emit({ type: 'response.created', response: { id: 'r_r2' } })
      rig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_r2',
        call_id: 'c_r2',
        name: 'work_on_board',
        arguments: JSON.stringify({ instruction: 'Move the note.', kind: 'quick_edit' }),
      })
      rig.emit({ type: 'response.done', response: { id: 'r_r2', status: 'completed' } })
      await vi.advanceTimersByTimeAsync(320)
      const responsesBefore = rig.sent.filter((m) => m.type === 'response.create').length
      await vi.advanceTimersByTimeAsync(150)
      expect(rig.sent.filter((m) => m.type === 'response.create').length).toBeGreaterThan(responsesBefore)
      expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('Which existing note should I move?'))).toBe(true)
      expect(workerCalls[1].voiceWorkKind).toBe('quick_edit')
      expect(workerCalls[1].chatHistory.some((m) => m.content === 'Move the note.')).toBe(false)
      expect(workerCalls[1].chatHistory.some((m) => m.content === 'I found three strong Katie Dill sources.')).toBe(false)
      expect(workerCalls[1].chatHistory.some((m) => m.content === 'Research Katie Dill at Stripe and add cited findings.')).toBe(false)
      expect(workerCalls[1].chatHistory.some((m) => m.content.includes('Found Katie Dill (Head of Design at Stripe).'))).toBe(true)
      expect(workerCalls[1].voiceContext.turns.some((t) => t.text === 'Move the note.')).toBe(true)
      expect(workerCalls[1].voiceContext.workOutputs[0]).toMatchObject({ kind: 'research', landedEdit: false })
      expect(readLocalConversation('research-board')).toHaveLength(1)
      expect(threadUpdatedEvents).toHaveLength(1)

      // Third call lands on board and persists -> emits LANDED ON BOARD and updates sidebar thread.
      rig.emit({ type: 'response.created', response: { id: 'r_r3' } })
      rig.emit({
        type: 'response.function_call_arguments.done',
        response_id: 'r_r3',
        call_id: 'c_r3',
        name: 'work_on_board',
        arguments: JSON.stringify({ instruction: 'Create the Katie Dill research document.', kind: 'build' }),
      })
      rig.emit({ type: 'response.done', response: { id: 'r_r3', status: 'completed' } })
      await vi.advanceTimersByTimeAsync(200)
      vi.useRealTimers()
      expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('LANDED ON BOARD'))).toBe(true)
      const afterThird = readLocalConversation('research-board')
      expect(afterThird).toHaveLength(2)
      expect(afterThird[1]).toMatchObject({
        role: 'assistant',
        fromVoice: true,
        workLabel: 'From voice · Board edit',
        content: 'Placed Katie Dill research doc on the board.',
      })
      expect(threadUpdatedEvents).toEqual([{ surfaceId: 'research-board' }, { surfaceId: 'research-board' }])

      await stopEmVoice()
      expect(summaryRequests).toHaveLength(1)
      expect(summaryRequests[0]).toMatchObject({
        model: 'gpt-realtime-2.1-mini',
        voice: 'marin',
      })
      expect(summaryRequests[0].workEvents).toHaveLength(3)
      expect(summaryRequests[0].workEvents[0]).toMatchObject({
        kind: 'research',
        landedEdit: false,
        toolsUsed: ['web_search', 'read_page'],
      })
      expect(summaryRequests[0].workEvents[2]).toMatchObject({
        kind: 'build',
        landedEdit: true,
        toolsUsed: ['search_and_create_document'],
      })
    } finally {
      window.removeEventListener('a6:em-conversation-updated', onThreadUpdated)
    }
  })

  it('sends tool follow-up response.create when audio finishes after read_board_items completes', async () => {
    const rig = createFakeTransportRig()
    const fetchMock = vi.fn(async (url) => {
      if (url === '/api/em/voice/session') return new Response(JSON.stringify({ sdpAnswer: 'v=0', summaryEnabled: false }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    await startEmVoice({
      surfaceId: 'board-read',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        getCanvasStore: createFakeCanvasStore,
        whenBoardOpen: async () => true,
        getEditor: () => ({}),
        toolOverrides: {
          collect: () => ({
            shapes: [{ id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, props: { content: 'Katie Dill notes' } }],
            selectedIds: [],
            selectedShapes: [],
            viewport: { x: 0, y: 0, width: 800, height: 600 },
          }),
        },
      },
    })

    rig.emit({ type: 'response.created', response: { id: 'resp_read' } })
    rig.emit({ type: 'output_audio_buffer.started', response_id: 'resp_read' })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_read',
      call_id: 'call_read',
      name: 'read_board_items',
      arguments: JSON.stringify({ scope: 'board' }),
    })
    rig.emit({ type: 'response.done', response: { id: 'resp_read', status: 'completed' } })
    await vi.waitFor(() => expect(useEmVoice.getState().toolActivity).toBe(''))

    expect(rig.sent.some((m) => m.type === 'conversation.item.create' && m.item?.call_id === 'call_read')).toBe(true)
    expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(0)

    rig.emit({ type: 'output_audio_buffer.stopped', response_id: 'resp_read' })
    expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(1)
    expect(useEmVoice.getState().phase).toBe('thinking')
  })

  it('leaves speaking phase for thinking when audio ends during an async tool and flushes on completion', async () => {
    const rig = createFakeTransportRig()
    let resolveGlance
    const fetchMock = vi.fn(async (url) => {
      if (url === '/api/em/voice/session') return new Response(JSON.stringify({ sdpAnswer: 'v=0', summaryEnabled: false }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    await startEmVoice({
      surfaceId: 'board-look',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        getCanvasStore: createFakeCanvasStore,
        whenBoardOpen: async () => true,
        getEditor: () => ({}),
        toolOverrides: {
          sendImage: vi.fn(async () => true),
          captureGlance: () => new Promise((resolve) => { resolveGlance = resolve }),
        },
      },
    })

    rig.emit({ type: 'response.created', response: { id: 'resp_look' } })
    rig.emit({ type: 'output_audio_buffer.started', response_id: 'resp_look' })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_look',
      call_id: 'call_look',
      name: 'look_at_board',
      arguments: JSON.stringify({ target: 'view' }),
    })
    rig.emit({ type: 'response.done', response: { id: 'resp_look', status: 'completed' } })
    await Promise.resolve()

    rig.emit({ type: 'output_audio_buffer.stopped', response_id: 'resp_look' })
    expect(useEmVoice.getState().phase).toBe('thinking')
    expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(0)

    resolveGlance({ ok: true, dataUrl: 'data:image/jpeg;base64,abc', legend: '[Glance]', shapeCount: 1 })
    await vi.waitFor(() => expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(1))
    expect(useEmVoice.getState().phase).toBe('thinking')
  })

  it('flushes deferred BOARD WORK DONE response.create once output audio finishes', async () => {
    vi.useFakeTimers()
    const rig = createFakeTransportRig()
    let finishWork
    const streamEmMock = vi.fn(({ onEvent }) => new Promise((resolve) => {
      finishWork = () => {
        onEvent({ type: 'content', content: 'Added the research note.' })
        onEvent({ type: 'done', toolsUsed: ['search_and_create_document'], landedEdit: true })
        resolve()
      }
    }))
    const fetchMock = vi.fn(async (url) => {
      if (url === '/api/em/voice/session') return new Response(JSON.stringify({ sdpAnswer: 'v=0', summaryEnabled: false }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    await startEmVoice({
      surfaceId: 'board-ctx',
      deps: {
        fetch: fetchMock,
        openVoiceWebRtcTransport: rig.openVoiceWebRtcTransport,
        getCanvasStore: createFakeCanvasStore,
        whenBoardOpen: async () => true,
        getEditor: () => ({}),
        streamEm: streamEmMock,
      },
    })

    rig.emit({ type: 'response.created', response: { id: 'resp_work' } })
    rig.emit({
      type: 'response.function_call_arguments.done',
      response_id: 'resp_work',
      call_id: 'call_work',
      name: 'work_on_board',
      arguments: JSON.stringify({ instruction: 'Research Katie Dill.', kind: 'research' }),
    })
    rig.emit({ type: 'response.done', response: { id: 'resp_work', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(100)
    const beforeCtx = rig.sent.filter((m) => m.type === 'response.create').length

    // Em is currently speaking a preamble while audioPlaying is true and responseActive is false.
    rig.emit({ type: 'response.created', response: { id: 'resp_chat' } })
    rig.emit({ type: 'output_audio_buffer.started', response_id: 'resp_chat' })
    rig.emit({ type: 'response.done', response: { id: 'resp_chat', status: 'completed' } })
    expect(useEmVoice.getState().phase).toBe('speaking')

    finishWork()
    await vi.advanceTimersByTimeAsync(20)
    expect(rig.sent.some((m) => m.item?.content?.[0]?.text?.includes('BOARD WORK DONE'))).toBe(true)
    expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(beforeCtx)

    rig.emit({ type: 'output_audio_buffer.stopped', response_id: 'resp_chat' })
    expect(rig.sent.filter((m) => m.type === 'response.create')).toHaveLength(beforeCtx + 1)
    expect(useEmVoice.getState().phase).toBe('thinking')
  })
})
