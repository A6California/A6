import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TEXT_HIGHLIGHT,
  TEXT_HIGHLIGHT_COLORS,
  highlightInkColor,
  isLegacyWhiteHighlight,
  resolveTextHighlightColor,
} from './textHighlightPalette.js'

describe('textHighlightPalette', () => {
  it('resolves named editorial colors, aliases, and valid hex values', () => {
    expect(resolveTextHighlightColor('yellow')).toBe(DEFAULT_TEXT_HIGHLIGHT)
    expect(resolveTextHighlightColor('blue')).toBe('#cfe8ff')
    expect(resolveTextHighlightColor('sky')).toBe('#cfe8ff')
    expect(resolveTextHighlightColor('pink')).toBe('#ffd4dc')
    expect(resolveTextHighlightColor('coral')).toBe('#ffd4dc')
    expect(resolveTextHighlightColor('green')).toBe('#c8f2d4')
    expect(resolveTextHighlightColor('black')).toBe('#18181b')
    expect(resolveTextHighlightColor('#ABCDEF')).toBe('#abcdef')
    expect(resolveTextHighlightColor('#abc')).toBe('#abc')
    expect(TEXT_HIGHLIGHT_COLORS.length).toBeGreaterThanOrEqual(6)
  })

  it('reverses ink to crisp white on dark highlights and keeps dark ink on light tints', () => {
    expect(highlightInkColor('#18181b')).toBe('#ffffff')
    expect(highlightInkColor('black')).toBe('#ffffff')
    expect(highlightInkColor('#000000')).toBe('#ffffff')
    expect(highlightInkColor('#1e3a8a')).toBe('#ffffff')
    expect(highlightInkColor('#f6d45a')).toBe('#1a1a1a')
    expect(highlightInkColor('#cfe8ff')).toBe('#1a1a1a')
    expect(highlightInkColor('#ffd4dc')).toBe('#1a1a1a')
  })

  it('rejects unknown or unsafe strings', () => {
    expect(resolveTextHighlightColor('')).toBeNull()
    expect(resolveTextHighlightColor('neon-rainbow')).toBeNull()
    expect(resolveTextHighlightColor('red; background:url(x)')).toBeNull()
    expect(resolveTextHighlightColor(null)).toBeNull()
  })

  it('detects legacy white highlight backgrounds', () => {
    expect(isLegacyWhiteHighlight('#ffffff')).toBe(true)
    expect(isLegacyWhiteHighlight('#FFF')).toBe(true)
    expect(isLegacyWhiteHighlight('white')).toBe(true)
    expect(isLegacyWhiteHighlight('rgb(255, 255, 255)')).toBe(true)
    expect(isLegacyWhiteHighlight('#cfe8ff')).toBe(false)
    expect(isLegacyWhiteHighlight('#f6d45a')).toBe(false)
  })
})
