import { describe, expect, it } from 'vitest'
import { normalizeSchedule } from './schedule.js'

describe('recipe schedule normalization', () => {
  it('normalizes weekday schedules into cron plus human text', () => {
    const result = normalizeSchedule({
      type: 'weekdays',
      time: '07:00',
      timezone: 'America/Los_Angeles',
    })

    expect(result.ok).toBe(true)
    expect(result.schedule).toMatchObject({
      type: 'weekdays',
      time: '07:00',
      timezone: 'America/Los_Angeles',
      cron: '0 7 * * 1,2,3,4,5',
      human: 'Weekdays at 07:00 America/Los_Angeles',
    })
  })

  it('rejects vague or invalid schedule values', () => {
    const result = normalizeSchedule({
      type: 'weekly',
      time: 'morning',
      timezone: 'Mars/Base',
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(
      expect.arrayContaining([
        'Schedule time must be HH:mm in 24-hour local time.',
        'Invalid timezone: Mars/Base',
        'Weekly schedules need at least one dayOfWeek.',
      ])
    )
  })
})
