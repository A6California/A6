import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { SPEECH_MODEL, VAD_MODEL } from './manifest.js'
import { modelPath } from './models.js'
import { SAMPLE_RATE, createVadSession } from './session.js'

const require = createRequire(import.meta.url)

export function recognizerConfig(dir, numThreads) {
  const file = (name) => modelPath(dir, SPEECH_MODEL, name)
  return {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx'), joiner: file('joiner.int8.onnx') },
      tokens: file('tokens.txt'),
      modelType: 'nemo_transducer',
      numThreads,
      provider: 'cpu',
      debug: 0,
    },
  }
}

export function vadConfig(dir) {
  return {
    sileroVad: {
      model: modelPath(dir, VAD_MODEL, 'silero_vad.onnx'),
      threshold: 0.5,
      minSpeechDuration: 0.25,
      // Long enough that a breath mid-sentence does not end the phrase.
      minSilenceDuration: 0.8,
      maxSpeechDuration: 20,
      windowSize: 512,
    },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    debug: 0,
  }
}

/**
 * Parakeet TDT 0.6B v3 with Silero VAD through sherpa-onnx. Loading and
 * decoding run on sherpa's native threads (createAsync / decodeAsync), so
 * HTTP and Em turns keep running while it reads. One read at a time across
 * every session. Never use external buffers: Electron's main process, where
 * the packaged app runs this server, refuses them.
 */
export async function createParakeetEngine({ dir, numThreads = Math.max(1, Math.min(4, availableParallelism() - 1)) }) {
  const sherpa = require('sherpa-onnx-node')
  const recognizer = await sherpa.OfflineRecognizer.createAsync(recognizerConfig(dir, numThreads))
  let chain = Promise.resolve()
  const transcribe = (samples) => {
    const run = chain.then(async () => {
      const stream = recognizer.createStream()
      stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
      const result = await recognizer.decodeAsync(stream)
      return String(result?.text || '').trim()
    })
    chain = run.catch(() => {})
    return run
  }
  return {
    name: 'parakeet',
    transcribe,
    createSession: () => createVadSession({ vad: new sherpa.Vad(vadConfig(dir), 60), transcribe }),
  }
}
