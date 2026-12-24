import { describe, expect, it } from 'vitest'
import { answerSpanMs, createQuietMeter } from '../src/runtime/turn-quiet.js'

function clockAt() {
  let t = 1000
  return { now: () => t, set: (ms) => { t = 1000 + ms } }
}

describe('quiet meter', () => {
  it('keeps the longest stretch with no new words, and when the last words came', () => {
    const clock = clockAt()
    const quiet = createQuietMeter({ startedAt: 1000, now: clock.now })
    clock.set(1100); quiet.observe({ type: 'content', content: 'Okay, mulling this over.' })
    clock.set(5000); quiet.observe({ type: 'thinking', text: 'Still on it (4s).' })
    clock.set(21000); quiet.observe({ type: 'content', content: '\n\nMessaging changes' })
    clock.set(21400); quiet.observe({ type: 'content', content: ' the center of gravity.' })
    expect(quiet.summary()).toEqual({ longestQuietMs: 19900, lastContentMs: 21400 })
  })

  it('counts a replaced answer as words, ignores blanks, and is null with no words', () => {
    const clock = clockAt()
    const quiet = createQuietMeter({ startedAt: 1000, now: clock.now })
    expect(quiet.summary()).toEqual({ longestQuietMs: null, lastContentMs: null })
    clock.set(300); quiet.observe({ type: 'content', content: '   ' })
    clock.set(2000); quiet.observe({ type: 'content_set', content: 'Done.' })
    expect(quiet.summary()).toEqual({ longestQuietMs: 2000, lastContentMs: 2000 })
  })

  it('measures the answer from Em\'s own first word, else the first word', () => {
    expect(answerSpanMs({ firstRealTextMs: 20000, firstContentMs: 1100, lastContentMs: 21400 })).toBe(1400)
    expect(answerSpanMs({ firstContentMs: 1100, lastContentMs: 6100 })).toBe(5000)
    expect(answerSpanMs({ firstContentMs: 1100 })).toBeNull()
  })
})
