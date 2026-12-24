import { micErrorMessage } from '../dictation/capture.js'

const ICE_GATHER_TIMEOUT_MS = 2500
const DISCONNECT_GRACE_MS = 4000

/** Plain-words microphone error for Voice Em. */
export function voiceMicErrorMessage(error) {
  return micErrorMessage(error)
}

function createAbortError(message = 'Voice connection cancelled.') {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

/** Wait until WebRTC ICE gathering completes, aborts, or times out so SDP includes candidates. */
export function waitForIceGathering(pc, timeoutMs = ICE_GATHER_TIMEOUT_MS, signal = null) {
  if (!pc || pc.iceGatheringState === 'complete' || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      pc.removeEventListener?.('icegatheringstatechange', onChange)
      signal?.removeEventListener?.('abort', finish)
      resolve()
    }
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    pc.addEventListener?.('icegatheringstatechange', onChange)
    signal?.addEventListener?.('abort', finish, { once: true })
  })
}

function computeRms(data) {
  if (!data?.length) return 0
  let sum = 0
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i]
    sum += v * v
  }
  return Math.min(1, Math.sqrt(sum / data.length) * 3.2)
}

function openAnalyser(Ctx, stream) {
  try {
    const ctx = new Ctx()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    if (ctx.state === 'suspended') ctx.resume().catch(() => {})
    return { ctx, source, analyser }
  } catch {
    return null
  }
}

/**
 * Measure live RMS loudness (0..1) on a MediaStream via Web Audio AnalyserNode.
 * Safely degrades to a no-op when AudioContext is unavailable.
 */
export function createAudioLevelMeter(stream, onLevel, deps = {}) {
  const Ctx = deps.AudioContext || globalThis.AudioContext || globalThis.webkitAudioContext
  if (!Ctx || !stream || typeof onLevel !== 'function') return { stop: () => {} }
  const node = openAnalyser(Ctx, stream)
  if (!node) return { stop: () => {} }

  const samples = new Float32Array(node.analyser.fftSize)
  let smoothed = 0
  let rafId = null
  let stopped = false

  const tick = () => {
    if (stopped) return
    node.analyser.getFloatTimeDomainData(samples)
    smoothed = smoothed * 0.65 + computeRms(samples) * 0.35
    onLevel(smoothed < 0.008 ? 0 : smoothed)
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)

  return {
    stop() {
      if (stopped) return
      stopped = true
      if (rafId != null) cancelAnimationFrame(rafId)
      try { node.source?.disconnect() } catch { /* ignore */ }
      try { node.analyser?.disconnect() } catch { /* ignore */ }
      node.ctx?.close?.().catch(() => {})
      onLevel(0)
    },
  }
}

const ACTIVE_TRANSPORTS_KEY = '__a6ActiveVoiceTransports'
const VOICE_AUDIO_ATTR = 'data-a6-voice-audio'

function getActiveTransports() {
  if (!(globalThis[ACTIVE_TRANSPORTS_KEY] instanceof Set)) {
    globalThis[ACTIVE_TRANSPORTS_KEY] = new Set()
  }
  return globalThis[ACTIVE_TRANSPORTS_KEY]
}

function stopAudioElement(el) {
  if (!el) return
  try { el.pause?.() } catch { /* ignore */ }
  try { el.srcObject = null } catch { /* ignore */ }
  try { el.remove?.() } catch { /* ignore */ }
}

function sweepOrphanedVoiceAudio(doc = globalThis.document) {
  const nodes = doc?.querySelectorAll?.(`audio[${VOICE_AUDIO_ATTR}="true"]`)
  if (!nodes) return
  for (const el of Array.from(nodes)) stopAudioElement(el)
}

/** Force-close every registered WebRTC voice transport (survives HMR reloads) and purge orphan `<audio>` tags. */
export function closeAllActiveVoiceTransports(doc = globalThis.document) {
  const registry = getActiveTransports()
  const cleanups = Array.from(registry)
  registry.clear()
  for (const cleanup of cleanups) {
    try { cleanup() } catch { /* ignore */ }
  }
  sweepOrphanedVoiceAudio(doc)
}

function createRemoteAudioElement(doc = globalThis.document) {
  if (!doc?.createElement) return null
  const el = doc.createElement('audio')
  el.autoplay = true
  el.playsInline = true
  el.style.display = 'none'
  el.setAttribute?.(VOICE_AUDIO_ATTR, 'true')
  if (el.dataset) el.dataset.a6VoiceAudio = 'true'
  doc.body?.appendChild?.(el)
  return el
}

function stopTracks(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop() } catch { /* ignore */ }
  }
}

function disposeMediaResources(state) {
  state.userMeter?.stop?.()
  state.emMeter?.stop?.()
  try { state.dc?.close?.() } catch { /* ignore */ }
  try { state.pc?.close?.() } catch { /* ignore */ }
  stopTracks(state.stream)
  stopAudioElement(state.audioEl)
}

function parseChannelMessage(raw, onEvent, onError) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    onError?.(err)
    return
  }
  try {
    onEvent?.(parsed)
  } catch (err) {
    console.warn('Voice event handler threw:', err)
  }
}

async function openMicStream(nav) {
  if (!nav?.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is unavailable in this browser.')
  }
  return nav.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
}

function attachRemoteTrackHandler(state, { onEmLevel, levelMeter }) {
  state.pc.ontrack = (event) => {
    if (state.closed) return
    const remoteStream = event.streams?.[0]
    if (!remoteStream) return
    if (state.audioEl) {
      state.audioEl.srcObject = remoteStream
      state.audioEl.play?.().catch(() => {})
    }
    state.emMeter?.stop?.()
    state.emMeter = levelMeter(remoteStream, (lvl) => {
      if (!state.closed) onEmLevel?.(lvl)
    })
  }
}

function wireDataChannel(state, { onOpen, onClose, onEvent, onError }) {
  const dc = state.dc
  dc.onopen = () => { if (!state.closed) onOpen?.() }
  dc.onclose = () => { if (!state.closed) onClose?.('channel-closed') }
  dc.onerror = (event) => { if (!state.closed) onError?.(event?.error || new Error('Voice data channel error')) }
  dc.onmessage = (event) => {
    if (!state.closed) parseChannelMessage(event.data, onEvent, onError)
  }
}

function wireConnectionState(state, { onClose, graceMs }) {
  let disconnectTimer = null
  const clearGrace = () => {
    if (disconnectTimer == null) return
    clearTimeout(disconnectTimer)
    disconnectTimer = null
  }
  state.clearDisconnectTimer = clearGrace
  state.pc.onconnectionstatechange = () => {
    if (state.closed) return
    const conn = state.pc.connectionState
    if (conn === 'connected') {
      clearGrace()
      return
    }
    if (conn === 'disconnected') {
      if (disconnectTimer == null) {
        disconnectTimer = setTimeout(() => {
          disconnectTimer = null
          if (!state.closed && state.pc.connectionState === 'disconnected') onClose?.('disconnected')
        }, graceMs)
      }
      return
    }
    if (conn === 'failed' || conn === 'closed') {
      clearGrace()
      onClose?.(conn)
    }
  }
}

function findAudioSender(pc) {
  const senders = pc?.getSenders?.() || []
  return senders.find((sender) => sender?.track?.kind === 'audio') || null
}

function hasLiveAudioTrack(stream) {
  return (stream?.getAudioTracks?.() || []).some((t) => t.readyState === 'live')
}

async function replaceMicStreamOnce(state, { nav, levelMeter, onUserLevel, bindTrackEnded }) {
  const nextStream = await openMicStream(nav)
  if (state.closed) {
    stopTracks(nextStream)
    return
  }
  const nextTrack = nextStream.getAudioTracks?.()[0]
  if (!nextTrack) {
    stopTracks(nextStream)
    return
  }
  nextTrack.enabled = !state.muted
  const sender = findAudioSender(state.pc)
  if (sender?.replaceTrack) {
    try {
      await sender.replaceTrack(nextTrack)
    } catch (err) {
      stopTracks(nextStream)
      throw err
    }
  }
  if (state.closed) {
    stopTracks(nextStream)
    return
  }
  nextTrack.enabled = !state.muted
  stopTracks(state.stream)
  state.stream = nextStream
  state.userMeter?.stop?.()
  state.userMeter = levelMeter(nextStream, (lvl) => {
    if (!state.closed) onUserLevel?.(state.muted ? 0 : lvl)
  })
  bindTrackEnded(nextTrack)
}

function attachMicSwapHandlers(state, { nav, levelMeter, onUserLevel, onMicLost }) {
  let swapping = false
  let pendingRetry = false
  const bindTrackEnded = (track) => {
    if (!track) return
    track.onended = () => {
      if (!state.closed) rebindMic()
    }
  }
  const rebindMic = async () => {
    if (state.closed || !nav?.mediaDevices?.getUserMedia) return
    if (swapping) {
      pendingRetry = true
      return
    }
    swapping = true
    try {
      await replaceMicStreamOnce(state, { nav, levelMeter, onUserLevel, bindTrackEnded })
    } catch (err) {
      if (!state.closed && !hasLiveAudioTrack(state.stream)) onMicLost?.(err)
    } finally {
      swapping = false
      if (pendingRetry && !state.closed) {
        pendingRetry = false
        rebindMic()
      }
    }
  }

  for (const track of state.stream?.getAudioTracks?.() || []) bindTrackEnded(track)

  const onDeviceChange = () => {
    if (state.closed || hasLiveAudioTrack(state.stream)) return
    rebindMic()
  }
  nav?.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
  state.detachDevices = () => nav?.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
}

function createTransportHandle(state, { answer, onUserLevel }) {
  return {
    meta: answer,
    send(payload) {
      if (state.closed || !state.dc || state.dc.readyState !== 'open') return false
      state.dc.send(JSON.stringify(payload))
      return true
    },
    setMuted(next) {
      state.muted = Boolean(next)
      for (const track of state.stream?.getAudioTracks?.() || []) track.enabled = !state.muted
      if (state.muted) onUserLevel?.(0)
      return state.muted
    },
    isMuted: () => state.muted,
    connectionState: () => state.pc.connectionState || 'connected',
    close: state.cleanup,
  }
}

function createTransportState({ stream, audioEl, initialMuted, signal }) {
  const state = {
    stream,
    audioEl,
    pc: null,
    dc: null,
    userMeter: null,
    emMeter: null,
    muted: Boolean(initialMuted),
    closed: false,
    clearDisconnectTimer: () => {},
    detachDevices: () => {},
    detachAbort: () => {},
    cleanup: () => {},
  }
  state.cleanup = () => {
    if (state.closed) return
    state.closed = true
    getActiveTransports().delete(state.cleanup)
    state.detachAbort()
    state.clearDisconnectTimer()
    state.detachDevices()
    disposeMediaResources(state)
  }
  getActiveTransports().add(state.cleanup)
  if (signal) {
    const onAbort = () => state.cleanup()
    signal.addEventListener?.('abort', onAbort, { once: true })
    state.detachAbort = () => signal.removeEventListener?.('abort', onAbort)
  }
  return state
}

function applyStreamMute(stream, muted) {
  for (const track of stream?.getAudioTracks?.() || []) {
    track.enabled = !muted
  }
}

async function establishPeerOffer(state, { nav, levelMeter, callbacks, deps, signal }) {
  const { onEvent, onOpen, onClose, onError, onMicLost, onUserLevel, onEmLevel } = callbacks
  applyStreamMute(state.stream, state.muted)
  for (const track of state.stream.getTracks()) state.pc.addTrack(track, state.stream)
  state.userMeter = levelMeter(state.stream, (lvl) => {
    if (!state.closed) onUserLevel?.(state.muted ? 0 : lvl)
  })
  attachMicSwapHandlers(state, { nav, levelMeter, onUserLevel, onMicLost })
  attachRemoteTrackHandler(state, { onEmLevel, levelMeter })
  state.dc = state.pc.createDataChannel('oai-events', { ordered: true })
  wireDataChannel(state, { onOpen, onClose, onEvent, onError })
  wireConnectionState(state, { onClose, graceMs: deps.disconnectGraceMs ?? DISCONNECT_GRACE_MS })

  const offer = await state.pc.createOffer()
  await state.pc.setLocalDescription(offer)
  await waitForIceGathering(state.pc, deps.iceTimeoutMs, signal)
  return state.pc.localDescription?.sdp || offer.sdp
}

async function negotiateAndConnectPeer(state, { PeerConnection, nav, levelMeter, callbacks, negotiateSdp, deps, signal }) {
  state.pc = new PeerConnection()
  const localSdp = await establishPeerOffer(state, { nav, levelMeter, callbacks, deps, signal })
  if (state.closed || signal?.aborted) { state.cleanup(); return null }
  const answer = await negotiateSdp(localSdp, signal)
  if (state.closed || signal?.aborted) { state.cleanup(); return null }
  await state.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdpAnswer })
  return createTransportHandle(state, { answer, onUserLevel: callbacks.onUserLevel })
}

/**
 * Open a bidirectional OpenAI Realtime WebRTC transport (mic + remote speaker + `oai-events` data channel).
 */
export async function openVoiceWebRtcTransport({
  negotiateSdp,
  onEvent,
  onOpen,
  onClose,
  onError,
  onMicLost,
  onUserLevel,
  onEmLevel,
  initialMuted = false,
  signal = null,
  deps = {},
}) {
  if (signal?.aborted) throw createAbortError()
  const nav = deps.navigator || globalThis.navigator
  const PeerConnection = deps.RTCPeerConnection || globalThis.RTCPeerConnection
  if (!PeerConnection) throw new Error('WebRTC is unavailable in this environment.')

  const levelMeter = deps.createAudioLevelMeter || createAudioLevelMeter
  const doc = deps.document || globalThis.document
  if (deps.allowMultipleTransports !== true) closeAllActiveVoiceTransports(doc)
  const stream = await openMicStream(nav)
  if (signal?.aborted) {
    stopTracks(stream)
    return null
  }
  const audioEl = createRemoteAudioElement(doc)
  const state = createTransportState({ stream, audioEl, initialMuted, signal })

  try {
    const callbacks = { onEvent, onOpen, onClose, onError, onMicLost, onUserLevel, onEmLevel }
    return await negotiateAndConnectPeer(state, { PeerConnection, nav, levelMeter, callbacks, negotiateSdp, deps, signal })
  } catch (error) {
    state.cleanup()
    throw error
  }
}
