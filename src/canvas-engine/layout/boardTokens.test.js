import { describe, expect, it } from 'vitest'
import { CATEGORY, EDITORIAL_ACCENTS, EDITORIAL_TONAL_RAMP, EMPHASIS, EMPHASIS_TINT, NEUTRALS, RADIUS, SPACE, STROKE, TYPE } from './boardTokens.js'
import { contrastRatio } from '../utils/colorContrast.js'

describe('boardTokens (A6-587)', () => {
  it('spacing is the 8px scale the layout tree words name', () => {
    expect(SPACE).toEqual({ none: 0, xs: 8, s: 16, m: 24, l: 40, xl: 80 })
  })

  it('radii and strokes', () => {
    expect(RADIUS).toEqual({ none: 0, s: 8, m: 16, device: 44, pill: 999 })
    expect(STROKE).toEqual({ hairline: 1, regular: 2, bold: 3 })
  })

  it('neutral text passes AA on every neutral fill it is meant for', () => {
    for (const fill of [NEUTRALS.paper, NEUTRALS.surface, NEUTRALS.white]) {
      expect(contrastRatio(NEUTRALS.ink, fill)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(NEUTRALS.muted, fill)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrastRatio(NEUTRALS.white, NEUTRALS.ink)).toBeGreaterThanOrEqual(4.5)
  })

  it('surface is visibly not paper', () => {
    expect(NEUTRALS.surface).not.toBe(NEUTRALS.paper)
  })

  it('is frozen, so no caller can drift it', () => {
    expect([SPACE, NEUTRALS, RADIUS, STROKE, EDITORIAL_TONAL_RAMP, EDITORIAL_ACCENTS, CATEGORY, TYPE, ...Object.values(TYPE)].every(Object.isFrozen)).toBe(true)
  })

  it('tonal ramp leads with brick followed by warm ink-to-stone steps', () => {
    expect(EDITORIAL_TONAL_RAMP[0]).toBe(EMPHASIS)
    expect(EDITORIAL_TONAL_RAMP.length).toBeGreaterThanOrEqual(6)
    for (const hex of EDITORIAL_TONAL_RAMP) expect(hex).toMatch(/^#[0-9A-F]{6}$/i)
  })

  it('editorial accents lead with brick and hold AA contrast for print roles', () => {
    expect(EDITORIAL_ACCENTS.brick).toBe(EMPHASIS)
    expect(EDITORIAL_ACCENTS.brickTint).toBe(EMPHASIS_TINT)
    for (const inkAccent of [EDITORIAL_ACCENTS.brick, EDITORIAL_ACCENTS.petrol, EDITORIAL_ACCENTS.pine]) {
      expect(contrastRatio(inkAccent, NEUTRALS.paper)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(NEUTRALS.white, inkAccent)).toBeGreaterThanOrEqual(4.5)
    }
    for (const tint of [
      EDITORIAL_ACCENTS.brickTint,
      EDITORIAL_ACCENTS.petrolTint,
      EDITORIAL_ACCENTS.pineTint,
      EDITORIAL_ACCENTS.brassTint,
      EDITORIAL_ACCENTS.taupeTint,
    ]) {
      expect(contrastRatio(NEUTRALS.ink, tint)).toBeGreaterThanOrEqual(11)
    }
  })

  it('emphasis is brick, and white and paper both read on it and it on paper', () => {
    expect(EMPHASIS).toBe('#B4361C')
    expect(contrastRatio(NEUTRALS.white, EMPHASIS)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(EMPHASIS, NEUTRALS.paper)).toBeGreaterThanOrEqual(4.5)
  })

  it('category colours are the soft set, ink text only', () => {
    expect(CATEGORY).toEqual({
      yellow: '#FFE299', orange: '#FFD3A8', red: '#FFB8A8', pink: '#FFA8DB', violet: '#D3BDFF',
      blue: '#A8DAFF', teal: '#B3F4EF', green: '#B3EFBD', gray: '#E6E6E6',
    })
    for (const fill of Object.values(CATEGORY)) expect(contrastRatio(NEUTRALS.ink, fill)).toBeGreaterThanOrEqual(9.9)
  })

  it('type: serif for the user\'s words, sans for the interface', () => {
    const face = Object.fromEntries(Object.entries(TYPE).map(([k, t]) => [k, [t.fontFamily, t.fontSize, t.lineHeight, t.fontWeight]]))
    expect(face).toEqual({
      meta: ['sans', 12, 16, 500],
      label: ['sans', 14, 18, 600],
      body: ['serif', 18, 26, 400],
      heading: ['sans', 24, 30, 600],
      section: ['serif', 32, 38, 500],
      title: ['serif', 40, 44, 500],
      display: ['serif', 56, 60, 500],
    })
    expect(TYPE.label).toMatchObject({ textTransform: 'uppercase', letterSpacing: 0.06 })
  })
})
