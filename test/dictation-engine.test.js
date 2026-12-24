import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dictationModelsDir, modelsReady } from '../src/runtime/dictation/models.js'
import { PASSAGE_MAX, createVadSession, int16ToFloat32, joinPhrases, passagesOf, readPassages } from '../src/runtime/dictation/session.js'

// JFK, 1961 inaugural address (public domain): the Parakeet repo's test_wavs/en.wav at 16 kHz, with silence around it.
const WAV = new URL('./fixtures/dictation/ask-not.wav', import.meta.url)
const dir = dictationModelsDir(process.env)
const haveModel = modelsReady(dir)

/** 16 kHz mono 16-bit PCM after a 44-byte header. */
function wavSamples() {
  const bytes = readFileSync(WAV)
  expect(bytes.readUInt32LE(24)).toBe(16000)
  return int16ToFloat32(bytes.subarray(44))
}

const words = (text) => text.toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean)

/** Word error rate: word-level edit distance over the reference length. */
function wer(reference, hypothesis) {
  const ref = words(reference)
  const hyp = words(hypothesis)
  let row = Array.from({ length: hyp.length + 1 }, (_, j) => j)
  for (let i = 1; i <= ref.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= hyp.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[hyp.length] / ref.length
}

/** Posts the clip the way the notes mic does: 100 ms chunks, a bit faster than real time. */
async function dictate(session, samples, { chunk = 1600, pauseMs = 25 } = {}) {
  const lives = []
  for (let at = 0; at < samples.length; at += chunk) {
    session.push(samples.subarray(at, at + chunk))
    const { partial } = session.snapshot()
    if (partial) lives.push(partial)
    await new Promise((resolve) => setTimeout(resolve, pauseMs))
  }
  return lives
}

describe('dictation session', () => {
  it('turns little-endian 16-bit PCM into floats', () => {
    const pcm = Buffer.alloc(6)
    pcm.writeInt16LE(16384, 0)
    pcm.writeInt16LE(-32768, 2)
    pcm.writeInt16LE(0, 4)
    expect([...int16ToFloat32(pcm)]).toEqual([0.5, -1, 0])
  })

  it('scores word error rate', () => {
    expect(wer('ask not what your country', 'Ask not, what your country.')).toBe(0)
    expect(wer('ask not what your country', 'ask not transport')).toBe(0.6)
  })

  it('joins phrases with one space and drops empty reads', () => {
    expect(joinPhrases([' Hello there.', '', 'Second phrase. '])).toBe('Hello there. Second phrase.')
  })

  function stubVad() {
    const vad = {
      segments: [],
      speaking: false,
      acceptWaveform() {},
      isDetected: () => vad.speaking,
      isEmpty: () => vad.segments.length === 0,
      front: () => vad.segments[0],
      pop: () => vad.segments.shift(),
      flush() {},
    }
    return vad
  }
  const tick = () => new Promise((r) => setTimeout(r, 5))

  it('reads a phrase once the VAD closes it, and live text while it is open', async () => {
    const vad = stubVad()
    const session = createVadSession({ vad, liveEveryMs: 0, transcribe: async (audio) => `read ${audio.length}` })
    vad.speaking = true
    session.push(new Float32Array(8000))
    await tick()
    expect(session.snapshot().partial).toBe('read 8000')
    vad.speaking = false
    vad.segments.push({ start: 0, samples: new Float32Array(6000) })
    session.push(new Float32Array(1600))
    expect((await session.stop()).text).toBe('read 6000')
    expect(session.snapshot().partial).toBe('')
  })

  it('reads phrases with a short pause between them as one, so the pause is not a full stop', async () => {
    const vad = stubVad()
    // One word per started second of audio, so word counts track length.
    const transcribe = async (audio) => Array(Math.ceil(audio.length / 16000)).fill('w').join(' ')
    const session = createVadSession({ vad, liveEveryMs: 0, transcribe })
    session.push(new Float32Array(16000 * 40))
    vad.segments.push({ start: 0, samples: new Float32Array(16000) })
    vad.segments.push({ start: 16000 * 2, samples: new Float32Array(16000) })
    vad.segments.push({ start: 16000 * 10, samples: new Float32Array(16000) })
    session.push(new Float32Array(1600))
    await tick()
    // Live: a 1.5 s pause joins a group; the long pause starts a new one.
    expect(session.snapshot().text).toBe('w w w w')
    // Stop: both groups are read again as one passage (3 s + 0.4 s gap + 1 s).
    expect((await session.stop()).text).toBe('w w w w w')
  })

  it('groups phrases into passages of at most 30 s, breaking only between groups', () => {
    const g = (seconds) => ({ audio: new Float32Array(seconds * 16000) })
    const sizes = (groups) => passagesOf(groups).map((p) => p.groups.length)
    expect(sizes([g(5), g(5), g(5)])).toEqual([3])
    expect(sizes([g(14), g(14), g(14)])).toEqual([2, 1])
    expect(sizes([g(40), g(2)])).toEqual([1, 1])
    expect(PASSAGE_MAX).toBe(30 * 16000)
  })

  it('rereads chopped groups as one passage, so a pause is not a full stop', async () => {
    const groups = [
      { audio: new Float32Array(16000), text: 'So.' },
      { audio: new Float32Array(16000), text: 'The thing is.' },
      { audio: new Float32Array(16000), text: 'We need to ship it.' },
    ]
    const text = await readPassages(groups, async () => 'So the thing is, we need to ship it.')
    expect(text).toBe('So the thing is, we need to ship it.')
  })

  it('keeps the group reads when the passage read fails or loses words', async () => {
    const groups = [
      { audio: new Float32Array(16000), text: 'One two three.' },
      { audio: new Float32Array(16000), text: 'Four five six.' },
    ]
    expect(await readPassages(groups, async () => { throw new Error('boom') })).toBe('One two three. Four five six.')
    expect(await readPassages(groups, async () => 'One.')).toBe('One two three. Four five six.')
    // A single group was already read whole: no second read.
    let calls = 0
    expect(await readPassages(groups.slice(0, 1), async () => { calls += 1; return 'x' })).toBe('One two three.')
    expect(calls).toBe(0)
  })

  it('shows the open group inside the live text, not twice', async () => {
    const vad = stubVad()
    const session = createVadSession({ vad, liveEveryMs: 0, transcribe: async (audio) => `read ${audio.length}` })
    session.push(new Float32Array(16000))
    vad.segments.push({ start: 0, samples: new Float32Array(16000) })
    session.push(new Float32Array(1600))
    await tick()
    expect(session.snapshot()).toMatchObject({ text: 'read 16000', partial: '' })
    vad.speaking = true
    session.push(new Float32Array(8000))
    await tick()
    expect(session.snapshot()).toMatchObject({ text: '', partial: `read ${16000 + 1600 + 8000}` })
  })
})

describe.skipIf(!haveModel)('Parakeet on a WAV fixture', () => {
  it('hears the clip, shows live text while it plays, and lands the final text', async () => {
    const { createParakeetEngine } = await import('../src/runtime/dictation/engine.js')
    const engine = await createParakeetEngine({ dir })
    const session = engine.createSession()
    const lives = await dictate(session, wavSamples())
    const { text } = await session.stop()
    // A word error rate, not an exact string: on cloud VMs with Intel AMX, a
    // preempted int8 read now and then comes back with a wrong word (about
    // 1 in 10 reads with another process on the same core; never on its own core).
    expect(wer('Ask not what your country can do for you, ask what you can do for your country.', text)).toBeLessThan(0.25)
    expect(text).toMatch(/[.!?]$/)
    expect(lives.length).toBeGreaterThan(0)
    expect(lives.some((live) => /ask not/i.test(live))).toBe(true)
  }, 120_000)

  it('reads a sentence split by a long thinking pause as one passage', async () => {
    const { createParakeetEngine } = await import('../src/runtime/dictation/engine.js')
    const engine = await createParakeetEngine({ dir })
    const clip = wavSamples()
    // 2.5 s of silence at the quiet point after "…can do for you": longer than
    // the group gap, so the live reads see two groups.
    const cut = Math.round(2.5 * 16000)
    const paused = new Float32Array(clip.length + 2.5 * 16000)
    paused.set(clip.subarray(0, cut))
    paused.set(clip.subarray(cut), cut + 2.5 * 16000)
    const session = engine.createSession()
    await dictate(session, paused)
    const { text } = await session.stop()
    expect(wer('Ask not what your country can do for you, ask what you can do for your country.', text)).toBeLessThan(0.25)
    expect(text).toMatch(/[.!?]$/)
  }, 120_000)

  it('hears nothing in silence', async () => {
    const { createParakeetEngine } = await import('../src/runtime/dictation/engine.js')
    const engine = await createParakeetEngine({ dir })
    const session = engine.createSession()
    await dictate(session, new Float32Array(16000 * 2), { pauseMs: 0 })
    expect((await session.stop()).text).toBe('')
  }, 120_000)
})

if (!haveModel) {
  console.warn(`Parakeet test skipped: no speech model in ${dir}. Run: node bin/a6.js dictation download`)
}
