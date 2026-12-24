import { describe, expect, it } from 'vitest'
import { advanceWords, countWords, createTextPacer } from '../src/services/textPacer.js'

/** A hand-cranked clock: `run(ms)` fires every timer due in the next `ms`. */
function fakeSchedule() {
  let t = 0
  let timers = []
  let nextId = 1
  return {
    now: () => t,
    later: (fn, ms) => { const id = nextId++; timers.push({ id, at: t + ms, fn }); return id },
    cancel: (id) => { timers = timers.filter((x) => x.id !== id) },
    run(ms) {
      const end = t + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const due = timers[0]
        if (!due || due.at > end) break
        timers.shift()
        t = due.at
        due.fn()
      }
      t = end
    },
  }
}

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

describe('text pacer', () => {
  it('advances whole words and keeps trailing space with them', () => {
    expect(advanceWords('one two three', 0, 2)).toBe(7)
    expect(advanceWords('one two  \n', 0, 2)).toBe(10)
    expect(advanceWords('one', 0, 5)).toBe(3)
    expect(countWords(' a  b\nc ')).toBe(3)
  })

  it('shows a short reply at reading pace, not all at once', () => {
    const clock = fakeSchedule()
    const seen = []
    const pacer = createTextPacer({ onText: (t) => seen.push(t), schedule: clock })
    pacer.push(words(20))
    clock.run(100)
    expect(countWords(seen.at(-1))).toBeLessThan(10)
    clock.run(1000)
    expect(seen.at(-1)).toBe(words(20))
  })

  it('a 250-word block lands over about 5 s: quick while far behind, then reading pace', () => {
    const clock = fakeSchedule()
    let shown = ''
    const pacer = createTextPacer({ onText: (t) => { shown = t }, schedule: clock })
    pacer.push(words(250))
    clock.run(1000)
    const atOne = countWords(shown)
    expect(atOne).toBeGreaterThan(60)
    expect(atOne).toBeLessThan(200)
    clock.run(3500)
    expect(shown).not.toBe(words(250))
    clock.run(1500)
    expect(shown).toBe(words(250))
  })

  it('drain resolves once everything is shown; set and flush show it at once', async () => {
    const clock = fakeSchedule()
    let shown = ''
    const pacer = createTextPacer({ onText: (t) => { shown = t }, schedule: clock })
    pacer.push(words(30))
    let drained = false
    const done = pacer.drain().then(() => { drained = true })
    clock.run(200)
    await Promise.resolve()
    expect(drained).toBe(false)
    clock.run(5000)
    await done
    expect(drained).toBe(true)

    pacer.push(`${words(30)} more words here`)
    pacer.flush()
    expect(shown).toBe(`${words(30)} more words here`)
    pacer.set('Replaced.')
    expect(shown).toBe('Replaced.')
    await pacer.drain()
  })

  it('a push that does not extend what is shown replaces it at once', () => {
    const clock = fakeSchedule()
    let shown = ''
    const pacer = createTextPacer({ onText: (t) => { shown = t }, schedule: clock })
    pacer.push('first draft of the answer')
    clock.run(2000)
    pacer.push('Something else entirely.')
    expect(shown).toBe('Something else entirely.')
  })
})
