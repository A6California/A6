import { describe, expect, it } from 'vitest'
import {
  OPENING_PLAYED_KEY,
  ROMAN_FIVE,
  ROMAN_FOUR,
  ROMAN_SIX,
  readOpeningPlayed,
  romanFoldFrame,
  shouldPlayOpeningSplash,
  writeOpeningPlayed,
} from '../src/lib/roman-fold.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

describe('roman fold geometry', () => {
  it('starts on A4, folds horizontally to A5, then vertically to A6', () => {
    expect(romanFoldFrame(0)).toEqual({ kind: 'static', digit: ROMAN_FOUR })
    expect(romanFoldFrame(0.45)).toEqual({ kind: 'static', digit: ROMAN_FIVE })
    expect(romanFoldFrame(1)).toEqual({ kind: 'static', digit: ROMAN_SIX })

    const horizontal = romanFoldFrame(0.24)
    expect(horizontal.kind).toBe('turn')
    expect(horizontal.vertical).toBe(false)
    expect(horizontal.firstDigit).toBe(ROMAN_FIVE)
    expect(horizontal.secondDigit).toBe(ROMAN_FOUR)
    expect(horizontal.leafOpacity).toBeGreaterThan(0.47)
    expect(horizontal.leafOpacity).toBeLessThanOrEqual(1)

    const vertical = romanFoldFrame(0.66)
    expect(vertical.kind).toBe('turn')
    expect(vertical.vertical).toBe(true)
    expect(vertical.firstDigit).toBe(ROMAN_SIX)
    expect(vertical.secondDigit).toBe(ROMAN_FIVE)
  })
})

describe('opening splash gating', () => {
  it('plays once per session on product routes', () => {
    expect(shouldPlayOpeningSplash({ played: false, pathname: '/' })).toBe(true)
    expect(shouldPlayOpeningSplash({ played: false, pathname: '/project/welcome-to-a6' })).toBe(true)
    expect(shouldPlayOpeningSplash({ played: true, pathname: '/' })).toBe(false)
  })

  it('stays quiet on /canvas-bench, reduced motion, or automated runs unless opted in', () => {
    expect(shouldPlayOpeningSplash({ pathname: '/canvas-bench' })).toBe(false)
    expect(shouldPlayOpeningSplash({ pathname: '/', reducedMotion: true })).toBe(false)
    expect(shouldPlayOpeningSplash({ pathname: '/', automated: true })).toBe(false)
    expect(shouldPlayOpeningSplash({ pathname: '/', automated: true, allowAutomated: true })).toBe(true)
  })

  it('reads and writes the session played flag safely', () => {
    const store = memoryStorage()
    expect(readOpeningPlayed(store)).toBe(false)
    expect(writeOpeningPlayed(store)).toBe(true)
    expect(store.getItem(OPENING_PLAYED_KEY)).toBe('1')
    expect(readOpeningPlayed(store)).toBe(true)

    const broken = {
      getItem() { throw new Error('blocked') },
      setItem() { throw new Error('blocked') },
    }
    expect(readOpeningPlayed(broken)).toBe(false)
    expect(writeOpeningPlayed(broken)).toBe(false)
  })
})
