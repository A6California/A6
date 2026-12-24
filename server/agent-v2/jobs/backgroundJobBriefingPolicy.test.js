import { describe, expect, it } from 'vitest'
import { shouldIncludeBackgroundJobBriefing } from './backgroundJobBriefingPolicy.js'

describe('shouldIncludeBackgroundJobBriefing', () => {
  it('keeps watcher and recipe state out of the generic background prompt', () => {
    expect(shouldIncludeBackgroundJobBriefing({ jobType: 'watcher' })).toBe(false)
    expect(shouldIncludeBackgroundJobBriefing({ jobType: 'recipe' })).toBe(false)
  })

  it('keeps user-started research and image work eligible', () => {
    expect(shouldIncludeBackgroundJobBriefing({ jobType: 'research' })).toBe(true)
    expect(shouldIncludeBackgroundJobBriefing({ jobType: 'image' })).toBe(true)
    expect(shouldIncludeBackgroundJobBriefing(null)).toBe(false)
  })
})
