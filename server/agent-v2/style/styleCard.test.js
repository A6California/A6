import { describe, expect, it } from 'vitest'
import {
  STYLE_CARD_FORMAT,
  describeStyleCard,
  familyFromWords,
  normalizeStyleCard,
  slugifyStyleName,
  tokensFromStyleCard,
  trackingEm,
} from './styleCard.js'
import quietEditorial from './fixtures/quiet-editorial.json' with { type: 'json' }

describe('style card', () => {
  it('fills a usable card from nothing and says what it guessed', () => {
    const card = normalizeStyleCard(null)
    expect(card.format).toBe(STYLE_CARD_FORMAT)
    expect(card.id).toBe('untitled-style')
    expect(card.type.display.family).toBe('serif')
    expect(card.notes).toContain('palette not seen; using A6 defaults')
    expect(card.notes.some(note => note.startsWith('type.display'))).toBe(true)
  })

  it('a blank card takes the board tokens, so panels and rules show (A6-587)', () => {
    const { palette } = normalizeStyleCard(null)
    expect(palette.surface).toBe('#F3ECE7')
    expect(palette.surface).not.toBe(palette.paper)
    expect(palette.rule).toBe('#BDB5AF')
    expect(palette.rule).not.toBe(palette.ink)
    expect(palette.muted).toBe('#5E5955')
  })

  it('a card that names its own colours keeps every one of them', () => {
    const { palette } = normalizeStyleCard({ palette: { paper: '#FFFFFF', ink: '#000000', muted: '#777777', surface: '#EEEEEE', rule: '#222222' } })
    expect(palette).toMatchObject({ paper: '#FFFFFF', ink: '#000000', muted: '#777777', surface: '#EEEEEE', rule: '#222222' })
  })

  it('a dark paper with no surface keeps its paper, not a glaring light panel', () => {
    const { palette } = normalizeStyleCard({ palette: { paper: '#111111', ink: '#F5F5F5' } })
    expect(palette.surface).toBe('#111111')
    const light = normalizeStyleCard({ palette: { paper: '#FFFFFF' } }).palette
    expect(light.surface).toBe('#F3ECE7')
  })

  it('rejects bad values instead of trusting them', () => {
    const card = normalizeStyleCard({
      name: 'Odd',
      palette: { paper: 'beige', ink: '#abc', accents: ['#FF0000', 'red', '#00ff00'] },
      type: { display: { family: 'Didone', weight: 9999, scale: 40, case: 'shouty' } },
      grid: { columns: 40, margin: -1 },
      line: { character: 'wobbly' },
      diagrams: { preferred: ['pyramid', 'spaghetti', 'pyramid', 'loop'] },
    })
    expect(card.palette.paper).toBe('#FBF8F4')
    expect(card.palette.ink).toBe('#AABBCC')
    expect(card.palette.accents).toEqual(['#FF0000', '#00FF00'])
    expect(card.type.display).toMatchObject({ family: 'serif', weight: 900, scale: 8, case: 'title' })
    expect(card.grid).toMatchObject({ columns: 12, margin: 0 })
    expect(card.line.character).toBe('clean')
    expect(card.diagrams.preferred).toEqual(['pyramid', 'loop'])
  })

  it('maps type character words onto the three canvas families', () => {
    expect(familyFromWords('clean typewriter-like monospace')).toBe('mono')
    expect(familyFromWords('geometric grotesk')).toBe('sans')
    expect(familyFromWords('high-contrast transitional serif')).toBe('serif')
    expect(familyFromWords('hand lettering')).toBe('sans')
  })

  it('makes filesystem-safe ids', () => {
    expect(slugifyStyleName('Quiet Editorial / v2!')).toBe('quiet-editorial-v2')
    expect(slugifyStyleName('Bokmål søt')).toBe('bokmal-s-t')
    expect(slugifyStyleName('')).toBe('style')
  })

  it('round-trips a real card read from references without change', () => {
    const again = normalizeStyleCard(quietEditorial)
    const { notes: _a, ...left } = again
    const { notes: _b, ...right } = quietEditorial
    expect(left).toEqual(right)
  })

  it('compiles a card into the editorial token shape the layout compiler uses', () => {
    const tokens = tokensFromStyleCard(quietEditorial)
    expect(tokens.styleId).toBe('quiet-editorial')
    expect(tokens.PALETTE.paper).toBe(quietEditorial.palette.paper)
    expect(tokens.PALETTE.ink).toBe(quietEditorial.palette.ink)
    expect(tokens.TYPOGRAPHY.display.fontFamily).toBe('serif')
    expect(tokens.TYPOGRAPHY.body.fontFamily).toBe('mono')
    expect(tokens.TYPOGRAPHY.quote.fontStyle).toBe('italic')
    expect(tokens.TYPOGRAPHY.display.fontSize).toBeGreaterThan(tokens.TYPOGRAPHY.body.fontSize * 3)
    expect(tokens.SURFACES.card.strokeWidth).toBe(1)
    for (const key of ['display', 'body', 'caption', 'quote', 'footer', 'overlay']) {
      expect(tokens.TYPOGRAPHY[key]).toBeTruthy()
    }
  })

  it('keeps measured tracking as a number and draws it as letter spacing', () => {
    const card = normalizeStyleCard({
      ...quietEditorial,
      type: {
        ...quietEditorial.type,
        display: { ...quietEditorial.type.display, tracking: -0.037 },
        label: { ...quietEditorial.type.label, tracking: 'wide', case: 'upper' },
        body: { ...quietEditorial.type.body, tracking: '0.9' },
      },
    })
    expect(card.type.display.tracking).toBe(-0.035)
    expect(card.type.label.tracking).toBe('wide')
    expect(card.type.body.tracking).toBe(0.4)
    expect(trackingEm(card.type.display.tracking)).toBe(-0.035)
    expect(trackingEm('wide')).toBe(0.08)
    expect(trackingEm('normal')).toBe(0)
    const tokens = tokensFromStyleCard(card)
    expect(tokens.TYPOGRAPHY.display.letterSpacing).toBe(-0.035)
    expect(tokens.TYPOGRAPHY.caption).toMatchObject({ letterSpacing: 0.08, textTransform: 'uppercase' })
  })

  it('describes a card in plain sentences', () => {
    const text = describeStyleCard(quietEditorial)
    expect(text).toMatch(/^Quiet Editorial:/)
    expect(text).toContain('Type:')
    expect(text).toContain(quietEditorial.palette.paper)
  })

  it('sets a role in the tone the reference uses', () => {
    const card = normalizeStyleCard({ ...quietEditorial, type: { ...quietEditorial.type, display: { ...quietEditorial.type.display, tone: 'muted' }, body: { ...quietEditorial.type.body, tone: 'purple' } } })
    expect(card.type.display.tone).toBe('muted')
    expect(card.type.body.tone).toBeUndefined()
    const t = tokensFromStyleCard(card).TYPOGRAPHY
    expect(t.display.color).toBe(card.palette.muted)
    expect(t.body.color).toBe(card.palette.ink)
  })
})
