import { describe, expect, it } from 'vitest'
import { dayDividers, dayKeyOf, formatDayLabel, formatMessageTime } from '../src/services/museMessageTime.js'

const now = new Date(2026, 9, 4, 14, 30) // Sat Oct 4 2026, local time

describe('Em chat times', () => {
  it('labels today, yesterday, then the weekday and date', () => {
    expect(formatDayLabel(new Date(2026, 9, 4, 9).getTime(), now, 'en-US')).toBe('Today')
    expect(formatDayLabel(new Date(2026, 9, 3, 23).getTime(), now, 'en-US')).toBe('Yesterday')
    expect(formatDayLabel(new Date(2026, 9, 1, 8).getTime(), now, 'en-US')).toBe('Thu, Oct 1')
    expect(formatDayLabel(new Date(2025, 11, 30, 8).getTime(), now, 'en-US')).toBe('Tue, Dec 30, 2025')
  })

  it('formats the hover time and the day key', () => {
    const at = new Date(2026, 9, 4, 14, 5).getTime()
    expect(formatMessageTime(at, 'en-US')).toBe('2:05 PM')
    expect(dayKeyOf(at)).toBe('2026-10-04')
    expect(formatMessageTime(0)).toBe('')
  })

  it('puts a divider where the day changes; untimed rows never start or break a day', () => {
    const d1 = new Date(2026, 9, 3, 10).getTime()
    const d2 = new Date(2026, 9, 4, 10).getTime()
    const messages = [
      { role: 'user', content: 'old, saved before times' },
      { role: 'user', content: 'a', at: d1 },
      { role: 'assistant', content: 'b', at: d1 + 1000 },
      { role: 'user', content: 'c' },
      { role: 'user', content: 'd', at: d2 },
    ]
    expect([...dayDividers(messages, now, 'en-US')]).toEqual([[4, 'Today']])
  })

  it('skips the first divider when older untimed messages come before it', () => {
    const today = new Date(2026, 9, 4, 9, 0).getTime()
    const yesterday = new Date(2026, 9, 3, 9, 0).getTime()
    expect([...dayDividers([{ role: 'user' }, { role: 'assistant' }, { at: today }, { at: today }], now, 'en-US')]).toEqual([])
    expect([...dayDividers([{ role: 'user' }, { at: yesterday }, { at: today }], now, 'en-US')]).toEqual([[2, 'Today']])
  })
})
