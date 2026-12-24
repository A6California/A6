import { describe, expect, it } from 'vitest'
import {
  normalizeDash,
  normalizeOpacity,
  normalizeRotation,
  normalizeTextAlign,
  normalizeVerticalAlign,
} from './shapeLook.js'

describe('shape look values', () => {
  it('normalizes the words the style bar uses', () => {
    expect(normalizeVerticalAlign('center')).toBe('middle')
    expect(normalizeVerticalAlign('bottom')).toBe('bottom')
    expect(normalizeTextAlign('middle')).toBe('center')
    expect(normalizeDash('dot')).toBe('dotted')
    expect(normalizeOpacity(40)).toBe(0.4)
    expect(normalizeOpacity(0.25)).toBe(0.25)
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(360)).toBe(0)
  })

  it('reads a missing opacity as not set, never as fully transparent', () => {
    expect(normalizeOpacity(undefined)).toBeUndefined()
    expect(normalizeOpacity(null)).toBeUndefined()
    expect(normalizeOpacity('')).toBeUndefined()
    expect(normalizeOpacity('  ')).toBeUndefined()
    // An explicit zero is still a real request.
    expect(normalizeOpacity(0)).toBe(0)
    expect(normalizeOpacity('0')).toBe(0)
  })
})
