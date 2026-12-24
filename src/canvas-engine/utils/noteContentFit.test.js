import { describe, expect, it } from 'vitest'
import {
  applyNoteContentFit,
  fitNoteToContent,
  plainTextFromNoteContent,
  shouldAutoFitNote,
  NOTE_FIT_DEFAULTS,
} from './noteContentFit.js'
import { NOTE_SIZE_DEFAULTS } from './noteSizeDefaults.js'

describe('plainTextFromNoteContent', () => {
  it('strips tags and preserves line breaks', () => {
    expect(plainTextFromNoteContent('<p>Hello</p><p>World</p>')).toBe('Hello\nWorld')
  })
})

describe('fitNoteToContent', () => {
  it('matches the sticky editor side padding', () => {
    expect(NOTE_FIT_DEFAULTS.sticky.padX).toBe(62)
  })

  it('keeps a short sticky at the sticky type step (24px)', () => {
    const fit = fitNoteToContent({ text: 'CFO opener', variant: 'sticky' })
    expect(fit.fontSize).toBe(24)
    expect(fit.w).toBe(NOTE_SIZE_DEFAULTS.sticky.w)
    expect(fit.h).toBeGreaterThanOrEqual(NOTE_SIZE_DEFAULTS.sticky.h)
    expect(fit.overflow).toBe(false)
  })

  it('uses the shared card default when size is omitted (A6-366)', () => {
    const fit = fitNoteToContent({ text: '', variant: 'card' })
    expect(fit.w).toBe(NOTE_SIZE_DEFAULTS.card.w)
    expect(fit.h).toBe(NOTE_SIZE_DEFAULTS.card.h)
  })

  it('grows sticky height only for a longer sentence (A6-375)', () => {
    const text =
      'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire.'
    const fit = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 150,
      h: 150,
      fontSize: 36,
    })
    expect(fit.w).toBe(150)
    expect(fit.h).toBeGreaterThan(150)
    expect(fit.fontSize).toBeGreaterThanOrEqual(20)
    expect(fit.fontSize).toBeLessThan(36) // soft density (≥6 words) shrinks type
    expect(fit.overflow).toBe(false)
  })

  it('shrinks font for an 8-word sticky that used to clip at 36px (constellation)', () => {
    const text = 'Use the board for constellation rather than prose.'
    const fit = fitNoteToContent({
      text,
      variant: 'sticky',
      w: NOTE_SIZE_DEFAULTS.sticky.w,
      h: NOTE_SIZE_DEFAULTS.sticky.h,
      fontSize: 36,
    })
    expect(fit.words).toBe(8)
    expect(fit.w).toBe(NOTE_SIZE_DEFAULTS.sticky.w)
    expect(fit.fontSize).toBeLessThan(36)
    expect(fit.fontSize).toBeGreaterThanOrEqual(20)
    expect(fit.lines).toBeLessThanOrEqual(3)
    expect(fit.overflow).toBe(false)
    expect(fit.strategy).toBe('shrink-density')
  })

  it('honors an explicit 18pt request instead of flooring to sticky minFont', () => {
    const fit = fitNoteToContent({
      text: 'Read book',
      variant: 'sticky',
      w: 220,
      h: 220,
      fontSize: 18,
      fitPolicy: 'fixed',
    })
    expect(fit.fontSize).toBe(18)
    expect(fit.strategy).toBe('fixed')
  })

  it('does not keep the pre-shrink height tower after soft-density (empty sticky margins)', () => {
    const text = 'Previously how the full canvas looked when opening the day and report'
    const atPrefer = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 240,
      h: 240,
      fontSize: 36,
      fitPolicy: 'grow-box',
    })
    const fitted = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 240,
      h: 240,
      fontSize: 36,
      fitPolicy: 'grow-then-shrink',
    })
    expect(atPrefer.h).toBeGreaterThan(240)
    expect(fitted.fontSize).toBeLessThan(36)
    // Height must track the smaller type — not the tall 36px attempt.
    expect(fitted.h).toBeLessThan(atPrefer.h)
    expect(fitted.h).toBeLessThanOrEqual(NOTE_SIZE_DEFAULTS.sticky.h + 1)
  })

  it('grow-box keeps the starting font and only grows height', () => {
    const text = 'Previously how the full canvas looked when opening the day and report'
    const fit = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 240,
      h: 240,
      fontSize: 36,
      fitPolicy: 'grow-box',
    })
    expect(fit.fontSize).toBe(36)
    expect(fit.w).toBe(240)
    expect(fit.h).toBeGreaterThan(240)
  })

  it('shrinks font after the box hits sticky height caps (width stays put)', () => {
    const text = Array.from({ length: 12 }, (_, i) => `Point ${i + 1}: keep the board readable`).join('\n')
    const fit = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 150,
      h: 150,
      fitPolicy: 'grow-then-shrink',
    })
    expect(fit.w).toBe(150)
    expect(fit.h).toBeLessThanOrEqual(NOTE_FIT_DEFAULTS.sticky.maxH)
    expect(fit.fontSize).toBeLessThan(36)
    expect(fit.fontSize).toBeGreaterThanOrEqual(20)
  })

  it('does not widen a manually sized 250px sticky (A6-375)', () => {
    const text =
      'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire without slowing the launch.'
    const fit = fitNoteToContent({
      text,
      variant: 'sticky',
      w: 250,
      h: 200,
      fontSize: 36,
    })
    expect(fit.w).toBe(250)
    expect(fit.h).toBeGreaterThan(200)
  })

  it('respects fitPolicy fixed (grid cells)', () => {
    const fit = fitNoteToContent({
      text: 'A somewhat longer sticky label that will not fit a tiny cell at 36px',
      variant: 'sticky',
      w: 150,
      h: 150,
      fitPolicy: 'fixed',
    })
    expect(fit.w).toBe(150)
    expect(fit.h).toBe(150)
    expect(fit.fontSize).toBe(NOTE_FIT_DEFAULTS.sticky.preferFont)
    expect(fit.strategy).toBe('fixed')
  })

  it('shrink-font keeps height fixed while grow-then-shrink may grow it', () => {
    const text = Array.from({ length: 8 }, (_, i) => `Line ${i + 1} of dense card copy for the board`).join('\n')
    const grow = fitNoteToContent({
      text,
      variant: 'card',
      w: 280,
      h: 120,
      fitPolicy: 'grow-then-shrink',
    })
    const shrink = fitNoteToContent({
      text,
      variant: 'card',
      w: 280,
      h: 120,
      fitPolicy: 'shrink-font',
    })
    expect(grow.w).toBe(280)
    expect(shrink.w).toBe(280)
    expect(shrink.h).toBe(120)
    expect(grow.h).toBeGreaterThan(120)
  })

  it('sizes cards with denser 14px defaults — height only', () => {
    const fit = fitNoteToContent({
      text: Array.from(
        { length: 10 },
        (_, i) => `Finding ${i + 1}: customers stall when the CFO opener is buried under chat.`,
      ).join('\n'),
      variant: 'card',
      w: 200,
      h: 150,
    })
    expect(fit.fontSize).toBeLessThanOrEqual(14)
    expect(fit.w).toBe(200)
    expect(fit.h).toBeGreaterThan(150)
  })
})

describe('shouldAutoFitNote / applyNoteContentFit', () => {
  it('skips when fitPolicy is fixed', () => {
    expect(shouldAutoFitNote({ fitPolicy: 'fixed' })).toBe(false)
    expect(applyNoteContentFit(
      { w: 150, h: 150, props: { variant: 'sticky', content: 'Hello there friend' } },
      { fitPolicy: 'fixed' },
    )).toBeNull()
  })

  it('applies grow-then-shrink onto a draft shape (height only)', () => {
    const applied = applyNoteContentFit({
      w: 150,
      h: 150,
      props: {
        variant: 'sticky',
        content:
          'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire.',
      },
    })
    expect(applied).toBeTruthy()
    expect(applied.w).toBe(150)
    expect(applied.h).toBeGreaterThan(150)
    expect(applied.props.fontSize).toBeGreaterThanOrEqual(20)
  })

  it('does not let cleared htmlContent mask plain content for fit (A6-324)', () => {
    const applied = applyNoteContentFit({
      w: 150,
      h: 150,
      props: {
        variant: 'sticky',
        content:
          'Lead with the 3-week cost-avoidance window — pilot shows finance can defer the Q3 hire.',
        htmlContent: '',
      },
    })
    expect(applied).toBeTruthy()
    expect(applied.w * applied.h).toBeGreaterThan(150 * 150)
  })
})
