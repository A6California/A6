/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { areEmMilestoneChaptersEnabled, isEmLongRunEspenUser } from './longRunInteractionAccess.js'

describe('Em long-run interaction access', () => {
  it('fails closed without the authenticated Espen user', () => {
    expect(isEmLongRunEspenUser()).toBe(false)
    expect(isEmLongRunEspenUser({ userId: 'espen-1', espenUserId: '' })).toBe(false)
    expect(isEmLongRunEspenUser({ userId: 'other-founder', espenUserId: 'espen-1' })).toBe(false)
  })

  it('matches only the complete configured Espen user ID', () => {
    expect(isEmLongRunEspenUser({ userId: 'espen-1', espenUserId: ' espen-1 ' })).toBe(true)
    expect(isEmLongRunEspenUser({ userId: 'espen', espenUserId: 'espen-1' })).toBe(false)
  })

  it('reuses the existing trial audience only when it contains one user', () => {
    const previousEspenUserId = process.env.MUSE_LONG_RUN_ESPEN_USER_ID
    const previousTrialUserIds = process.env.MUSE_V2_TRIAL_MODEL_USER_IDS
    delete process.env.MUSE_LONG_RUN_ESPEN_USER_ID

    try {
      process.env.MUSE_V2_TRIAL_MODEL_USER_IDS = 'espen-1'
      expect(isEmLongRunEspenUser({ userId: 'espen-1' })).toBe(true)

      process.env.MUSE_V2_TRIAL_MODEL_USER_IDS = 'espen-1, other-founder'
      expect(isEmLongRunEspenUser({ userId: 'espen-1' })).toBe(false)
      expect(isEmLongRunEspenUser({ userId: 'other-founder' })).toBe(false)
    } finally {
      if (previousEspenUserId === undefined) delete process.env.MUSE_LONG_RUN_ESPEN_USER_ID
      else process.env.MUSE_LONG_RUN_ESPEN_USER_ID = previousEspenUserId
      if (previousTrialUserIds === undefined) delete process.env.MUSE_V2_TRIAL_MODEL_USER_IDS
      else process.env.MUSE_V2_TRIAL_MODEL_USER_IDS = previousTrialUserIds
    }
  })

  it('keeps inline milestone chapters off unless explicitly re-enabled', () => {
    const previous = process.env.MUSE_MILESTONE_CHAPTERS
    try {
      delete process.env.MUSE_MILESTONE_CHAPTERS
      expect(areEmMilestoneChaptersEnabled()).toBe(false)
      process.env.MUSE_MILESTONE_CHAPTERS = '0'
      expect(areEmMilestoneChaptersEnabled()).toBe(false)
      process.env.MUSE_MILESTONE_CHAPTERS = '1'
      expect(areEmMilestoneChaptersEnabled()).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.MUSE_MILESTONE_CHAPTERS
      else process.env.MUSE_MILESTONE_CHAPTERS = previous
    }
  })
})
