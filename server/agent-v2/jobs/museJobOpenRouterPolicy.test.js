import { describe, it, expect } from 'vitest'
import { jobNeedsOpenRouterKey } from './museJobOpenRouterPolicy.js'

describe('jobNeedsOpenRouterKey', () => {
  it('exempts image and watcher jobs', () => {
    expect(jobNeedsOpenRouterKey({ jobType: 'image' })).toBe(false)
    expect(jobNeedsOpenRouterKey({ jobType: 'watcher' })).toBe(false)
  })

  it('requires key for research and default jobs', () => {
    expect(jobNeedsOpenRouterKey({ jobType: 'research' })).toBe(true)
    expect(jobNeedsOpenRouterKey({})).toBe(true)
  })
})
