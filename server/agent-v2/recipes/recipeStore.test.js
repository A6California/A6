import { describe, expect, it } from 'vitest'
import {
  parseSimpleCron,
  shouldRunEnrollment,
} from './recipeStore.js'

describe('recipeStore schedule helpers', () => {
  it('parses simple weekday cron expressions', () => {
    expect(parseSimpleCron('0 7 * * 1-5')).toMatchObject({
      minute: { values: new Set([0]) },
      hour: { values: new Set([7]) },
      dayOfWeek: { values: new Set([1, 2, 3, 4, 5]) },
    })
  })

  it('marks a weekday enrollment due after its local scheduled time', () => {
    const result = shouldRunEnrollment(
      {
        recipeId: 'morning-briefing',
        schedule: '0 7 * * 1-5',
        timezone: 'UTC',
        runs: {},
      },
      new Date('2026-05-18T07:02:00.000Z')
    )

    expect(result).toMatchObject({
      due: true,
      dayKey: '2026-05-18',
      runKey: 'morning-briefing:2026-05-18',
    })
  })

  it('does not run twice for the same local day', () => {
    const result = shouldRunEnrollment(
      {
        recipeId: 'morning-briefing',
        schedule: '0 7 * * 1-5',
        timezone: 'UTC',
        runs: {
          'morning-briefing:2026-05-18': { status: 'enqueued' },
        },
      },
      new Date('2026-05-18T08:00:00.000Z')
    )

    expect(result).toMatchObject({
      due: false,
      reason: 'already_enqueued',
    })
  })
})
