import { describe, expect, it } from 'vitest'
import { applyLocalNowToUserMessage, describeLocalNow, machineTimeZone } from './local-now.js'

describe('local now line', () => {
  it('names the weekday, date, time and zone in the given time zone', () => {
    const at = new Date('2026-09-29T03:50:00Z') // 8:50 PM Monday in Los Angeles
    // ICU versions differ on the joiner (", " or " at "), so check the parts.
    expect(describeLocalNow(at, 'America/Los_Angeles'))
      .toMatch(/^\[Local time: Monday, September 28, 2026(,| at) 8:50\sPM \(America\/Los_Angeles\)\]$/)
  })

  it('falls back to UTC for an unknown zone', () => {
    const at = new Date('2026-09-29T03:50:00Z')
    expect(describeLocalNow(at, 'Not/AZone')).toContain('(UTC)')
  })

  it('uses the machine zone by default', () => {
    expect(describeLocalNow(new Date())).toContain(`(${machineTimeZone()})`)
  })

  it('goes ahead of the turn text', () => {
    expect(applyLocalNowToUserMessage('hi', '[Local time: x]')).toBe('[Local time: x]\nhi')
    expect(applyLocalNowToUserMessage('hi', '')).toBe('hi')
  })
})
