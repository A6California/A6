export const SAMPLE_RATE = 16000
const CHUNK_SAMPLES = SAMPLE_RATE / 10

const WORKLET = `
class A6Capture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) this.port.postMessage(channel.slice(0))
    return true
  }
}
registerProcessor('a6-capture', A6Capture)
`

/** Plain-words reason the mic did not open. */
export function micErrorMessage(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'A6 can’t use the microphone. Turn it on in System Settings → Privacy & Security → Microphone → A6.'
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'No microphone found. Plug one in and try again.'
  if (error?.name === 'NotReadableError') return 'Another app is holding the microphone. Close it and try again.'
  return `The microphone did not start: ${error?.message || error}`
}

function downsample(input, fromRate) {
  if (fromRate === SAMPLE_RATE) return input
  const ratio = fromRate / SAMPLE_RATE
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j += 1) sum += input[j]
    out[i] = sum / Math.max(1, end - start)
  }
  return out
}

function toInt16(samples) {
  const out = new Int16Array(samples.length)
  let energy = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    energy += s * s
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return { pcm: out, level: Math.sqrt(energy / Math.max(1, samples.length)) }
}

function createAudioContext() {
  try {
    return new AudioContext({ sampleRate: SAMPLE_RATE })
  } catch {
    return new AudioContext()
  }
}

async function releaseCapture(stream, context, source, node) {
  if (node) {
    if (node.port) node.port.onmessage = null
    try { node.disconnect() } catch {}
  }
  if (source) {
    try { source.disconnect() } catch {}
  }
  for (const track of stream.getTracks()) track.stop()
  if (context) {
    try { await context.close() } catch {}
  }
}

/**
 * Opens the mic and hands back 16 kHz mono 16-bit chunks of about 100 ms with
 * a loudness level (0–1). `stop()` flushes the last partial chunk.
 */
export async function startCapture({ onChunk }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  let context
  let source
  let node
  try {
    context = createAudioContext()
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
    try {
      await context.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    source = context.createMediaStreamSource(stream)
    node = new AudioWorkletNode(context, 'a6-capture')
    let pending = []
    let size = 0
    const flush = () => {
      if (!size) return
      const joined = new Float32Array(size)
      let at = 0
      for (const part of pending) { joined.set(part, at); at += part.length }
      pending = []
      size = 0
      const { pcm, level } = toInt16(joined)
      onChunk(pcm, level)
    }
    node.port.onmessage = (event) => {
      const part = downsample(event.data, context.sampleRate)
      pending.push(part)
      size += part.length
      if (size >= CHUNK_SAMPLES) flush()
    }
    source.connect(node)
    // The node writes no output; joining the graph keeps Chromium pulling it.
    node.connect(context.destination)
    if (context.state === 'suspended') await context.resume()
    return {
      async stop() {
        node.port.onmessage = null
        flush()
        await releaseCapture(stream, context, source, node)
      },
    }
  } catch (err) {
    await releaseCapture(stream, context, source, node)
    throw err
  }
}
