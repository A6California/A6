// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeAllActiveVoiceTransports, openVoiceWebRtcTransport } from '../src/services/emVoiceAudio.js'

function createFakeAudioEnv() {
  const createdPcs = []
  const createdTracks = []

  class FakeTrack {
    constructor() {
      this.kind = 'audio'
      this.enabled = true
      this.readyState = 'live'
      this.onended = null
      this.stop = vi.fn(() => { this.readyState = 'ended' })
      createdTracks.push(this)
    }
  }
  class FakeMediaStream {
    constructor() { this._tracks = [new FakeTrack()] }
    getTracks() { return this._tracks }
    getAudioTracks() { return this._tracks }
  }
  class FakeDataChannel {
    constructor() { this.readyState = 'open' }
    send() {}
    close() { this.readyState = 'closed' }
  }
  class FakePeerConnection {
    constructor() {
      this.iceGatheringState = 'complete'
      this.connectionState = 'connected'
      this.localDescription = null
      this.close = vi.fn(() => { this.connectionState = 'closed' })
      createdPcs.push(this)
    }
    addTrack() {}
    getSenders() { return [] }
    createDataChannel() { return new FakeDataChannel() }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' } }
    async setLocalDescription(desc) { this.localDescription = desc }
    async setRemoteDescription() {}
    addEventListener() {}
    removeEventListener() {}
  }

  return {
    createdPcs,
    createdTracks,
    deps: {
      RTCPeerConnection: FakePeerConnection,
      navigator: {
        mediaDevices: {
          getUserMedia: async () => new FakeMediaStream(),
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      },
      document,
      createAudioLevelMeter: () => ({ stop: () => {} }),
    },
  }
}

describe('emVoiceAudio singleton & orphan cleanup', () => {
  afterEach(() => {
    closeAllActiveVoiceTransports(document)
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('closes any previous WebRTC transport, stops tracks, pauses audio, and keeps a single audio element', async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const env = createFakeAudioEnv()

    await openVoiceWebRtcTransport({
      negotiateSdp: async () => ({ sdpAnswer: 'v=0\r\n' }),
      deps: env.deps,
    })
    expect(document.querySelectorAll('audio[data-a6-voice-audio="true"]')).toHaveLength(1)
    expect(env.createdPcs).toHaveLength(1)
    expect(env.createdTracks).toHaveLength(1)

    await openVoiceWebRtcTransport({
      negotiateSdp: async () => ({ sdpAnswer: 'v=0\r\n' }),
      deps: env.deps,
    })
    expect(env.createdPcs[0].close).toHaveBeenCalledTimes(1)
    expect(env.createdTracks[0].stop).toHaveBeenCalledTimes(1)
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(env.createdPcs[1].close).not.toHaveBeenCalled()
    expect(document.querySelectorAll('audio[data-a6-voice-audio="true"]')).toHaveLength(1)
  })

  it('pauses and removes orphaned voice audio elements even with no registered transport', () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const orphan = document.createElement('audio')
    orphan.setAttribute('data-a6-voice-audio', 'true')
    document.body.appendChild(orphan)

    const unrelated = document.createElement('audio')
    document.body.appendChild(unrelated)

    closeAllActiveVoiceTransports(document)
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('audio[data-a6-voice-audio="true"]')).toHaveLength(0)
    expect(document.body.contains(unrelated)).toBe(true)
  })
})
