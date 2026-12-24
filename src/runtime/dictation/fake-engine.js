import { SAMPLE_RATE } from './session.js'

// What Parakeet returns for a casual sentence: fillers, a stutter, its own commas.
export const FAKE_TRANSCRIPT = 'Um, so I think we should, uh, ship the the journal on Friday.'
const SPEECH_RMS = 0.01

/**
 * Tests and Playwright only (A6_DICTATION_ENGINE=fake). Hears speech by
 * loudness, reveals the transcript word by word as speech arrives, and
 * returns the whole transcript once it heard at least a third of a second.
 */
export function createFakeEngine({ transcript = FAKE_TRANSCRIPT } = {}) {
  const words = transcript.split(' ')
  return {
    name: 'fake',
    createSession() {
      let heard = 0
      let speaking = false
      let stopped = false
      return {
        push(samples) {
          if (stopped) return
          let sum = 0
          for (const s of samples) sum += s * s
          speaking = Math.sqrt(sum / Math.max(1, samples.length)) > SPEECH_RMS
          if (speaking) heard += samples.length
        },
        snapshot() {
          const shown = Math.min(words.length, Math.ceil((heard / SAMPLE_RATE) * 3))
          return { text: '', partial: words.slice(0, shown).join(' '), speaking: !stopped && speaking }
        },
        async stop() {
          stopped = true
          return { text: heard >= SAMPLE_RATE / 3 ? transcript : '' }
        },
        cancel() { stopped = true },
      }
    },
  }
}

/** A model store for the fake engine: missing until asked, then about two seconds of progress. */
export function createFakeModelStore({ totalBytes = 672_286_294, steps = 16, stepMs = 150 } = {}) {
  let received = 0
  let timer = null
  const status = () => ({
    state: timer ? 'downloading' : received >= totalBytes ? 'ready' : 'missing',
    receivedBytes: received,
    totalBytes,
    error: '',
    source: 'Hugging Face',
    models: ['Fake speech model'],
    dir: '',
  })
  return {
    status,
    download() {
      if (timer || received >= totalBytes) return status()
      timer = setInterval(() => {
        received = Math.min(totalBytes, received + Math.ceil(totalBytes / steps))
        if (received >= totalBytes) {
          clearInterval(timer)
          timer = null
        }
      }, stepMs)
      timer.unref?.()
      return status()
    },
    async cancel() {
      clearInterval(timer)
      timer = null
      return status()
    },
    async remove() {
      clearInterval(timer)
      timer = null
      received = 0
      return status()
    },
    wait: () => new Promise((resolve) => {
      const tick = () => (timer ? setTimeout(tick, 20) : resolve())
      tick()
    }),
  }
}
