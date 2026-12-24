/**
 * Shows Em's words at a reading pace instead of as they arrive.
 *
 * A reasoning model thinks quietly, then sends 250 words in a second, and a
 * held answer arrives in one piece. Shown as it arrives, either reads as a
 * block of text landing at once. The pacer releases words at a steady rate
 * and speeds up so it is never more than `maxLagMs` behind what arrived.
 *
 * `push(text)` when more text arrived (the new text extends the old),
 * `set(text)` to show a replacement at once, `drain()` resolves once all is
 * shown, `flush()` shows everything now (Stop, errors).
 */
export const PACE_WORDS_PER_SECOND = 40
export const PACE_MAX_LAG_MS = 2500
const TICK_MS = 33

const defaultSchedule = {
  now: () => (globalThis.performance?.now?.() ?? Date.now()),
  later: (fn, ms) => setTimeout(fn, ms),
  cancel: (id) => clearTimeout(id),
}

/** Where the next `count` words end in `text`, from `from`; whitespace rides with the word before it. */
export function advanceWords(text, from, count) {
  const re = /\s*\S+/g
  re.lastIndex = from
  let end = from
  for (let i = 0; i < count; i += 1) {
    const match = re.exec(text)
    if (!match) return text.length
    end = re.lastIndex
  }
  // Keep trailing spaces and line breaks with the words already shown.
  const tail = /^\s+$/.test(text.slice(end)) ? text.length : end
  return tail
}

export function countWords(text) {
  return (String(text).match(/\S+/g) || []).length
}

export function createTextPacer({
  onText,
  wordsPerSecond = PACE_WORDS_PER_SECOND,
  maxLagMs = PACE_MAX_LAG_MS,
  schedule = defaultSchedule,
} = {}) {
  let target = ''
  let shown = 0
  let timer = null
  let lastTick = null
  let credit = 0
  let waiters = []

  function emit() {
    onText(target.slice(0, shown))
  }

  function settle() {
    if (shown < target.length) return
    const done = waiters
    waiters = []
    done.forEach((resolve) => resolve())
  }

  function stopTimer() {
    if (timer != null) schedule.cancel(timer)
    timer = null
    lastTick = null
  }

  function tick() {
    timer = null
    const now = schedule.now()
    const elapsed = lastTick == null ? TICK_MS : now - lastTick
    lastTick = now
    const backlog = countWords(target.slice(shown))
    // Never more than maxLagMs behind: a big backlog drains faster.
    const rate = Math.max(wordsPerSecond, backlog / (maxLagMs / 1000))
    credit += (rate * elapsed) / 1000
    const step = Math.floor(credit)
    if (step > 0) {
      credit -= step
      shown = advanceWords(target, shown, step)
      emit()
    }
    if (shown < target.length) timer = schedule.later(tick, TICK_MS)
    else {
      lastTick = null
      credit = 0
      settle()
    }
  }

  function start() {
    if (timer == null && shown < target.length) timer = schedule.later(tick, 0)
  }

  return {
    push(text) {
      const next = String(text || '')
      if (!next.startsWith(target.slice(0, shown))) return this.set(next)
      target = next
      start()
    },
    set(text) {
      stopTimer()
      target = String(text || '')
      shown = target.length
      credit = 0
      emit()
      settle()
    },
    flush() {
      if (shown === target.length) return
      stopTimer()
      shown = target.length
      emit()
      settle()
    },
    drain() {
      if (shown >= target.length) return Promise.resolve()
      return new Promise((resolve) => { waiters.push(resolve) })
    },
    stop() {
      stopTimer()
      shown = target.length
      settle()
    },
    shownText: () => target.slice(0, shown),
  }
}
