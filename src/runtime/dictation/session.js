export const SAMPLE_RATE = 16000
const VAD_WINDOW = 512
// Silero reports speech about this long after it starts, so a live read
// starts a little earlier than the moment speech was detected.
const SPEECH_LEAD = Math.round(0.6 * SAMPLE_RATE)
// Phrases this close together are read again as one, so a pause mid-sentence
// does not become a full stop. A group stays short enough to read fast.
const GROUP_GAP = Math.round(1.5 * SAMPLE_RATE)
const GROUP_MAX = 15 * SAMPLE_RATE
// On stop, neighbouring groups are read again together, up to this much
// speech, so a thinking pause does not end a sentence. Parakeet reads 30 s
// in one pass comfortably; a passage only ever breaks between groups.
export const PASSAGE_MAX = 30 * SAMPLE_RATE
// Silence put between groups in a passage: reads as a pause, not a stop.
const PASSAGE_GAP = Math.round(0.4 * SAMPLE_RATE)

/** Little-endian 16-bit PCM (what the notes mic posts) → Float32 in [-1, 1]. */
export function int16ToFloat32(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength - (bytes.byteLength % 2))
  const out = new Float32Array(view.byteLength / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

export function joinPhrases(phrases) {
  return phrases.map((text) => String(text || '').trim()).filter(Boolean).join(' ')
}

const wordCount = (text) => (String(text || '').match(/[\p{L}\p{N}']+/gu) || []).length

/**
 * Splits groups (each with `audio`) into passages of at most `max` samples of
 * speech plus the gaps between them. A group longer than `max` is its own passage.
 */
export function passagesOf(groups, max = PASSAGE_MAX, gap = PASSAGE_GAP) {
  const passages = []
  let current = null
  for (const group of groups) {
    const size = group.audio?.length || 0
    if (current && current.size + gap + size <= max) {
      current.groups.push(group)
      current.size += gap + size
    } else {
      current = { groups: [group], size }
      passages.push(current)
    }
  }
  return passages
}

function joinAudio(groups, gap) {
  const out = new Float32Array(groups.reduce((n, g, i) => n + g.audio.length + (i ? gap : 0), 0))
  let at = 0
  groups.forEach((group, i) => {
    if (i) at += gap
    out.set(group.audio, at)
    at += group.audio.length
  })
  return out
}

/**
 * The final pass. Each passage of two or more groups is read again as one,
 * so the model punctuates whole thoughts instead of closing every group with
 * a full stop. A read that fails, or comes back with clearly fewer words than
 * the group reads, keeps the group reads.
 */
export async function readPassages(groups, transcribe, { max = PASSAGE_MAX, gap = PASSAGE_GAP } = {}) {
  const texts = []
  for (const passage of passagesOf(groups, max, gap)) {
    const before = joinPhrases(passage.groups.map((group) => group.text))
    if (passage.groups.length < 2 || !before) {
      texts.push(before)
      continue
    }
    let after = ''
    try {
      after = String(await transcribe(joinAudio(passage.groups, gap)) || '').trim()
    } catch {
      after = ''
    }
    texts.push(wordCount(after) >= wordCount(before) * 0.8 ? after : before)
  }
  return joinPhrases(texts)
}

/**
 * One dictation over a VAD and an offline recognizer.
 *
 * The VAD cuts speech at pauses. Phrases that follow each other closely form
 * a group, and the whole group is read again each time a phrase in it ends.
 * While someone is still speaking, the open group plus the speech so far is
 * re-read about every `liveEveryMs`; that read is the live (grey) text.
 * Reads run one at a time. A live read is skipped while another read runs,
 * so slow hardware gets fewer live updates, never a backlog.
 * On stop, neighbouring groups are read once more as passages of up to 30 s
 * (readPassages), so a thinking pause does not chop a sentence in two.
 */
export function createVadSession({ vad, transcribe, liveEveryMs = 500 }) {
  const groups = []
  let open = null
  let live = ''
  let liveCoversOpen = false
  let leftover = new Float32Array(0)
  let chunks = []
  let keptFrom = 0
  let total = 0
  let speechStart = null
  let lastLiveAt = 0
  let liveBusy = false
  let token = 0
  let queue = Promise.resolve()
  let stopped = false
  let failure = null

  const enqueue = (job) => {
    const run = queue.then(job)
    queue = run.catch((error) => { failure = failure || error })
    return run
  }

  function audioBetween(from, to) {
    const out = new Float32Array(Math.max(0, to - from))
    let at = keptFrom
    for (const chunk of chunks) {
      const end = at + chunk.length
      if (end > from && at < to) out.set(chunk.subarray(Math.max(from, at) - at, Math.min(to, end) - at), Math.max(from, at) - from)
      at = end
    }
    return out
  }

  function dropBefore(index) {
    while (chunks.length && keptFrom + chunks[0].length <= index) {
      keptFrom += chunks[0].length
      chunks.shift()
    }
  }

  function feedVad(samples) {
    const all = new Float32Array(leftover.length + samples.length)
    all.set(leftover)
    all.set(samples, leftover.length)
    let at = 0
    for (; at + VAD_WINDOW <= all.length; at += VAD_WINDOW) vad.acceptWaveform(all.subarray(at, at + VAD_WINDOW))
    leftover = all.slice(at)
  }

  const joinsOpen = (start, end) => Boolean(open && start - open.end <= GROUP_GAP && end - open.start <= GROUP_MAX)

  function takePhrases() {
    while (!vad.isEmpty()) {
      const segment = vad.front(false)
      vad.pop()
      const start = segment.start
      const end = segment.start + segment.samples.length
      if (joinsOpen(start, end)) {
        open.end = end
      } else {
        open = { start, end, text: '' }
        groups.push(open)
      }
      token += 1
      speechStart = null
      live = ''
      liveCoversOpen = false
      lastLiveAt = total
      dropBefore(open.start)
      const group = open
      const audio = audioBetween(group.start, group.end)
      group.audio = audio
      enqueue(async () => { group.text = await transcribe(audio) })
    }
  }

  function maybeReadLive() {
    if (stopped || !vad.isDetected()) return
    if (speechStart == null) speechStart = Math.max(keptFrom, total - SPEECH_LEAD)
    if (liveBusy || total - lastLiveAt < (liveEveryMs / 1000) * SAMPLE_RATE) return
    lastLiveAt = total
    liveBusy = true
    const withOpen = joinsOpen(speechStart, total)
    const from = withOpen ? open.start : Math.max(speechStart, total - GROUP_MAX)
    const mine = token
    const audio = audioBetween(from, total)
    enqueue(async () => {
      const text = await transcribe(audio)
      if (mine === token && !stopped) {
        live = text
        liveCoversOpen = withOpen
      }
    }).catch(() => {}).finally(() => { liveBusy = false })
  }

  return {
    push(samples) {
      if (stopped || !samples.length) return
      chunks.push(samples)
      total += samples.length
      feedVad(samples)
      takePhrases()
      maybeReadLive()
    },
    snapshot() {
      const shown = live && liveCoversOpen ? groups.filter((group) => group !== open) : groups
      return { text: joinPhrases(shown.map((group) => group.text)), partial: live, speaking: !stopped && vad.isDetected() }
    },
    async stop() {
      if (!stopped) {
        stopped = true
        if (leftover.length) {
          const padded = new Float32Array(VAD_WINDOW)
          padded.set(leftover)
          vad.acceptWaveform(padded)
          leftover = new Float32Array(0)
        }
        vad.flush()
        takePhrases()
      }
      await queue
      live = ''
      chunks = []
      if (failure) throw failure
      const text = await readPassages(groups, transcribe)
      for (const group of groups) group.audio = null
      return { text }
    },
    cancel() {
      stopped = true
      chunks = []
      for (const group of groups) group.audio = null
    },
  }
}
