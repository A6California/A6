import { describe, expect, it } from 'vitest'
import { trigramSimilarity } from './trigramSimilarity.js'

describe('trigramSimilarity (shared recall + dedup)', () => {
  it('is 1 for the same string, ignoring case', () => {
    expect(trigramSimilarity('Solo founder', 'solo founder')).toBe(1)
  })

  it('is 0 for empty input', () => {
    expect(trigramSimilarity('', 'hello')).toBe(0)
    expect(trigramSimilarity('hello', '')).toBe(0)
  })

  it('scores near-duplicates above the consolidator dedup threshold', () => {
    const score = trigramSimilarity(
      'User is a solo founder building a SaaS product',
      'User is a solo founder building a SaaS product for HR',
    )
    expect(score).toBeGreaterThan(0.85)
  })

  it('scores unrelated strings low', () => {
    expect(trigramSimilarity('User likes dark mode', 'Prefers oat milk')).toBeLessThan(0.4)
  })
})
