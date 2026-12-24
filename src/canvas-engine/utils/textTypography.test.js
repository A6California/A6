import { describe, expect, it } from 'vitest'
import { letterSpacingCss, textTransformCss } from './textTypography.js'

describe('text typography', () => {
  it('turns letter spacing numbers into em and keeps em/px strings', () => {
    expect(letterSpacingCss(-0.03)).toBe('-0.03em')
    expect(letterSpacingCss(0.12)).toBe('0.12em')
    expect(letterSpacingCss('2px')).toBe('2px')
    expect(letterSpacingCss('-0.02em')).toBe('-0.02em')
  })

  it('draws nothing for zero, normal or unsafe values, and clamps extremes', () => {
    expect(letterSpacingCss(0)).toBeUndefined()
    expect(letterSpacingCss('normal')).toBeUndefined()
    expect(letterSpacingCss('1em; color: red')).toBeUndefined()
    expect(letterSpacingCss(NaN)).toBeUndefined()
    expect(letterSpacingCss(3)).toBe('0.5em')
  })

  it('accepts only the CSS case keywords', () => {
    expect(textTransformCss('uppercase')).toBe('uppercase')
    expect(textTransformCss('Lowercase')).toBe('lowercase')
    expect(textTransformCss('none')).toBeUndefined()
    expect(textTransformCss('shout')).toBeUndefined()
  })
})
