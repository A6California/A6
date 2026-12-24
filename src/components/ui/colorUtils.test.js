import { describe, expect, it } from 'vitest'
import {
  OKLCH_PAPER_GRID,
  hexToSafeOklch,
  nameForHex,
  normalizeHex,
  safeOklchToHex,
} from './colorUtils.js'

describe('colorUtils', () => {
  it('normalizes 3- and 6-digit hex strings', () => {
    expect(normalizeHex('f5ca49')).toBe('#F5CA49')
    expect(normalizeHex('#abc')).toBe('#AABBCC')
    expect(normalizeHex(' #1971c2 ')).toBe('#1971C2')
    expect(normalizeHex('not-a-hex')).toBeNull()
  })

  it('parses rgb() and rgba() strings into uppercase hex', () => {
    expect(normalizeHex('rgba(0, 0, 0, 0.85)')).toBe('#000000')
    expect(normalizeHex('rgb(25, 113, 194)')).toBe('#1971C2')
    expect(normalizeHex('rgb(245 202 73 / 80%)')).toBe('#F5CA49')
    expect(normalizeHex('rgb(300, 0, 12)')).toBe('#FF000C')
    expect(normalizeHex('rgba(0,0,0,)')).toBeNull()
    const blackLch = hexToSafeOklch('rgba(0, 0, 0, 0.85)')
    expect(blackLch.l).toBeLessThanOrEqual(15)
    expect(blackLch.c).toBe(0)
  })

  it('round-trips representative colors through OKLCH', () => {
    for (const hex of ['#F5CA49', '#7BB3D6', '#A8D5BA', '#E9CEE5', '#1971C2', '#2A2928']) {
      const lch = hexToSafeOklch(hex)
      const back = safeOklchToHex(lch)
      for (const offset of [1, 3, 5]) {
        const a = parseInt(hex.slice(offset, offset + 2), 16)
        const b = parseInt(back.slice(offset, offset + 2), 16)
        expect(Math.abs(a - b)).toBeLessThanOrEqual(8)
      }
    }
  })

  it('includes core A6 palette tones in the 32-tile OKLCH Paper Grid', () => {
    expect(OKLCH_PAPER_GRID).toHaveLength(32)
    expect(nameForHex('#F5CA49')).toBe('A6 Yellow')
    expect(nameForHex('#7BB3D6')).toBe('A6 Blue')
    expect(nameForHex('#E9CEE5')).toBe('Soft Violet')
    expect(nameForHex('#A8D5BA')).toBe('Sage')
    expect(nameForHex('#123456')).toBe('Custom')
  })
})
