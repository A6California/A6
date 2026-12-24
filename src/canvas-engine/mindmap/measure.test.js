import { describe, it, expect } from 'vitest'
import {
  NODE_W,
  NODE_H,
  NODE_MAX_W,
  measureNodeSize,
  measureTextWidth,
  estimateTextWidth,
} from './measure'

describe('measureTextWidth', () => {
  it('is zero for empty text and monotonic in length', () => {
    expect(measureTextWidth('')).toBe(0)
    const short = measureTextWidth('Plan')
    const long = measureTextWidth('Plan the launch')
    expect(short).toBeGreaterThan(0)
    expect(long).toBeGreaterThan(short)
  })

  it('estimator distinguishes narrow and wide glyphs', () => {
    expect(estimateTextWidth('iiii')).toBeLessThan(estimateTextWidth('mmmm'))
  })
})

describe('measureNodeSize', () => {
  it('returns the default box for empty / short labels', () => {
    expect(measureNodeSize('')).toEqual({ w: NODE_W, h: NODE_H })
    expect(measureNodeSize(null)).toEqual({ w: NODE_W, h: NODE_H })
    expect(measureNodeSize('Idea')).toEqual({ w: NODE_W, h: NODE_H })
  })

  it('widens single-line labels past the default width, up to the cap', () => {
    const { w, h } = measureNodeSize('Guided scoping questions for onboarding')
    expect(w).toBeGreaterThan(NODE_W)
    expect(w).toBeLessThanOrEqual(NODE_MAX_W)
    expect(h).toBeGreaterThanOrEqual(NODE_H)
  })

  it('wraps very long labels: width caps at NODE_MAX_W and height grows', () => {
    const label = 'Progressive Q&A that adapts to how much context the user has already provided in the conversation'
    const { w, h } = measureNodeSize(label)
    expect(w).toBe(NODE_MAX_W)
    expect(h).toBeGreaterThan(NODE_H)
  })

  it('is monotonic: longer labels never shrink the box', () => {
    const sizes = [
      'Plan',
      'Plan the launch',
      'Plan the launch with the whole team',
      'Plan the launch with the whole team across three quarters and two regions',
    ].map(measureNodeSize)
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i].w).toBeGreaterThanOrEqual(sizes[i - 1].w)
      expect(sizes[i].h).toBeGreaterThanOrEqual(sizes[i - 1].h)
    }
  })

  it('handles explicit newlines as separate lines', () => {
    const { h } = measureNodeSize('one\ntwo\nthree')
    expect(h).toBeGreaterThan(NODE_H)
  })

  it('is deterministic', () => {
    const label = 'Automation handoff checkpoints'
    expect(measureNodeSize(label)).toEqual(measureNodeSize(label))
  })
})
