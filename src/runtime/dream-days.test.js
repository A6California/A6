import { describe, expect, it } from 'vitest'
import {
  closedDays,
  completeWeeks,
  dueDays,
  dueWeeks,
  isoWeekKey,
  latestClosedDay,
  needsDream,
  weekDays,
} from './dream-days.js'

const OSLO = 'Europe/Oslo' // UTC+2 in late September
const LA = 'America/Los_Angeles' // UTC-7

describe('dream day selection', () => {
  it('closes a day at 04:00 local time, not before', () => {
    // 03:59 Oslo on Mon Sep 28 = 01:59Z
    expect(latestClosedDay(new Date('2026-09-28T01:59:00Z'), OSLO)).toBe('2026-09-26')
    // 04:01 Oslo
    expect(latestClosedDay(new Date('2026-09-28T02:01:00Z'), OSLO)).toBe('2026-09-27')
  })

  it('uses the machine time zone, not UTC', () => {
    const at = new Date('2026-09-28T02:01:00Z')
    expect(latestClosedDay(at, OSLO)).toBe('2026-09-27') // 04:01 Mon in Oslo
    expect(latestClosedDay(at, LA)).toBe('2026-09-26') // 19:01 Sun in LA: Sunday is still open
    expect(latestClosedDay(new Date('2026-09-28T11:01:00Z'), LA)).toBe('2026-09-27') // 04:01 Mon in LA
  })

  it('catches up at most 7 closed days, oldest first', () => {
    const days = closedDays(new Date('2026-09-28T08:00:00Z'), OSLO)
    expect(days).toEqual(['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27'])
    // Even after a month away, only the last 7.
    const due = dueDays({ now: new Date('2026-10-30T08:00:00Z'), timeZone: OSLO })
    expect(due).toHaveLength(7)
    expect(due[0]).toBe('2026-10-23')
  })

  it('never dreams a day twice: a note in the vault, or ok / empty / kept, is done', () => {
    const now = new Date('2026-09-28T08:00:00Z')
    const due = dueDays({
      now,
      timeZone: OSLO,
      existingNotes: new Set(['2026-09-27']),
      state: { days: { '2026-09-26': { status: 'ok' }, '2026-09-25': { status: 'empty' }, '2026-09-24': { status: 'kept' } } },
    })
    expect(due).toEqual(['2026-09-21', '2026-09-22', '2026-09-23'])
  })

  it('retries a failed day once, on a later launch', () => {
    expect(needsDream({ status: 'failed', failures: 1, launchId: 'a' }, { launchId: 'a' })).toBe(false)
    expect(needsDream({ status: 'failed', failures: 1, launchId: 'a' }, { launchId: 'b' })).toBe(true)
    expect(needsDream({ status: 'failed', failures: 2, launchId: 'a' }, { launchId: 'c' })).toBe(false)
    expect(needsDream(undefined, { noteExists: true })).toBe(false)
    // Done with failure after the retry: nothing waits on it.
    expect(needsDream({ status: 'gave-up', failures: 2, launchId: 'a' }, { launchId: 'z' })).toBe(false)
  })
})

describe('dream week selection', () => {
  it('uses ISO weeks, Monday to Sunday', () => {
    expect(isoWeekKey('2026-09-27')).toBe('2026-W39')
    expect(isoWeekKey('2026-09-28')).toBe('2026-W40')
    expect(weekDays('2026-W39')).toEqual(['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27'])
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53')
  })

  it('rolls a week up from Monday 04:00', () => {
    // Monday Sep 28, 03:59 Oslo: Sunday is still open, so W39 is not complete.
    expect(completeWeeks(new Date('2026-09-28T01:59:00Z'), OSLO)).toEqual(['2026-W37', '2026-W38'])
    // Monday 04:01: W39 is complete.
    expect(completeWeeks(new Date('2026-09-28T02:01:00Z'), OSLO)).toEqual(['2026-W38', '2026-W39'])
    // Wednesday: still W39 is the latest complete week.
    expect(completeWeeks(new Date('2026-09-30T08:00:00Z'), OSLO)).toEqual(['2026-W38', '2026-W39'])
  })

  it('skips weeks already rolled up', () => {
    const due = dueWeeks({
      now: new Date('2026-09-28T08:00:00Z'),
      timeZone: OSLO,
      existingNotes: new Set(['2026-W38']),
    })
    expect(due).toEqual(['2026-W39'])
  })
})
