/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { analyzeTextFit, fitTextContent, plainTextFromContent } from './contentFit.js'

const rect = { x: 0, y: 0, w: 240, h: 96 }
const typography = { fontSize: 14, lineHeight: 1.25 }
const densityGoal = { min: 0.35, ideal: 0.72, max: 0.9 }

describe('content fit analysis', () => {
  it('normalizes HTML into measurable plain text', () => {
    expect(plainTextFromContent('<p>Hello <strong>world</strong>.</p><h3>Next</h3>')).toBe('Hello world. Next')
  })

  it('labels sparse, ideal, and overflow content', () => {
    const sparse = analyzeTextFit({ raw: 'Tiny', rect, typography, densityGoal })
    expect(sparse.label).toBe('sparse')
    expect(sparse.recommendations).toContain('choose-expanded-variant')
    expect(analyzeTextFit({
      raw: 'This card has enough focused copy to feel intentionally filled without becoming cramped.',
      rect,
      typography,
      densityGoal,
    }).label).toBe('ideal')
    const overflow = analyzeTextFit({
      raw: 'This is intentionally far too long for the available box. '.repeat(20),
      rect,
      typography,
      densityGoal,
    })
    expect(overflow.label).toBe('overflow')
    expect(overflow.recommendations).toContain('choose-compact-variant')
  })

  it('clamps overflowing content for no-scroll policies', () => {
    const result = fitTextContent({
      raw: '<p>' + 'This sentence is intentionally too long for the slot. '.repeat(20) + '</p>',
      rect,
      typography,
      densityGoal,
      policy: 'no-scroll',
    })

    expect(result.changed).toBe(true)
    expect(result.content).toContain('…')
    expect(result.analysis.applied).toBe('clamp')
    expect(result.warning).toContain('clamped')
  })

  it('asks the model to tighten dense copy without deterministically rewriting it', () => {
    const raw = 'This decision note is readable, but it carries a little too much setup for the card.'
    const result = fitTextContent({
      raw,
      rect,
      typography,
      densityGoal: { min: 0.2, ideal: 0.45, max: 0.5 },
      policy: 'no-scroll',
    })

    expect(result.changed).toBe(false)
    expect(result.content).toBe(raw)
    expect(result.analysis.label).toBe('dense')
    expect(result.analysis.recommendations).toContain('tighten-copy')
    expect(result.warning).toBeNull()
  })
})

