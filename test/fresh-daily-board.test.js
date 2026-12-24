import { describe, expect, it } from 'vitest'
import { DATES_PER_WORKER, dailyDateForSlot, freshDailyDate, resetFreshDailyDates } from '../tests/playwright/helpers/freshDaily.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/

describe('fresh daily boards', () => {
  it('maps slots onto real calendar days without repeating', () => {
    expect(dailyDateForSlot(0)).toBe('2100-01-01')
    expect(dailyDateForSlot(27)).toBe('2100-01-28')
    expect(dailyDateForSlot(28)).toBe('2100-02-01')
    expect(dailyDateForSlot(335)).toBe('2100-12-28')
    expect(dailyDateForSlot(336)).toBe('2101-01-01')

    const seen = new Set()
    for (let slot = 0; slot < DATES_PER_WORKER * 4; slot += 1) {
      const date = dailyDateForSlot(slot)
      expect(date).toMatch(DATE)
      const [, month, day] = date.split('-').map(Number)
      expect(month).toBeGreaterThanOrEqual(1)
      expect(month).toBeLessThanOrEqual(12)
      expect(day).toBeGreaterThanOrEqual(1)
      expect(day).toBeLessThanOrEqual(28)
      expect(seen.has(date)).toBe(false)
      seen.add(date)
    }
  })

  it('gives each worker a block the others do not use', () => {
    const worker0 = new Set(Array.from({ length: DATES_PER_WORKER }, (_, i) => dailyDateForSlot(i)))
    const worker1 = new Set(Array.from({ length: DATES_PER_WORKER }, (_, i) => dailyDateForSlot(DATES_PER_WORKER + i)))
    for (const date of worker1) expect(worker0.has(date)).toBe(false)
  })

  it('hands the next day to the worker that asks', () => {
    resetFreshDailyDates()
    expect(freshDailyDate({ workerIndex: 3 })).toBe(dailyDateForSlot(3 * DATES_PER_WORKER))
    expect(freshDailyDate({ workerIndex: 3 })).toBe(dailyDateForSlot(3 * DATES_PER_WORKER + 1))
    resetFreshDailyDates()
  })
})
