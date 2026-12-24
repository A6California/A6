import { describe, it, expect } from 'vitest'
import { hexToOklch } from '../../utils/oklchColor'
import { DESIGNER_PALETTES } from '../../utils/palettes'
import {
  CANVAS_PAPER,
  contrastRatio,
  minimumContrastForPrimitiveLabel,
  placeholderColorForBackground,
  primitiveLabelColor,
  textColorForBackground,
} from './colorContrast'

const paletteColors = [...new Set(
  DESIGNER_PALETTES.flatMap(palette => palette.colors.map(color => color.hex))
)]

function hueDistance(a, b) {
  const delta = Math.abs(a - b) % 360
  return Math.min(delta, 360 - delta)
}

describe('primitive-only tonal labels', () => {
  it('does not leak tonal color into notes, documents, text, or mind nodes', () => {
    expect(textColorForBackground('#1877F2')).toBe('rgba(255,255,255,0.92)')
    expect(textColorForBackground('#F5CA49')).toBe('rgba(0,0,0,0.85)')
    expect(placeholderColorForBackground('#1877F2')).toBe('rgba(255,255,255,0.45)')
  })

  it('uses the approved 3:1 bar at 24px and 4.5:1 below it', () => {
    expect(minimumContrastForPrimitiveLabel(24, 500)).toBe(3)
    expect(minimumContrastForPrimitiveLabel(23.99, 500)).toBe(4.5)
    expect(minimumContrastForPrimitiveLabel(18.66, 700)).toBe(3)
  })

  it('keeps large filled labels tonal, same-hue, and above 3:1', () => {
    for (const fill of ['#1877F2', '#F5CA49', '#7B1FA2', '#22c55e']) {
      const label = primitiveLabelColor(fill, false, '#000000', { fontSize: 28 })
      const fillLch = hexToOklch(fill)
      const labelLch = hexToOklch(label)
      expect(label).toMatch(/^#[0-9a-f]{6}$/i)
      expect(label).not.toBe('#000000')
      expect(label).not.toBe('#ffffff')
      expect(contrastRatio(label, fill)).toBeGreaterThanOrEqual(3)
      expect(labelLch.c).toBeLessThanOrEqual(0.06)
      if (fillLch.c > 0.01 && labelLch.c > 0.005) {
        expect(hueDistance(labelLch.h, fillLch.h)).toBeLessThanOrEqual(15)
      }
    }
  })

  it('keeps every shipped small-label color above 4.5:1', () => {
    for (const fill of paletteColors) {
      const label = primitiveLabelColor(fill, false, '#000000', { fontSize: 16 })
      expect(contrastRatio(label, fill), `${fill} → ${label}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('can change polarity at the size threshold to keep saturated blue honest', () => {
    const large = primitiveLabelColor('#1877F2', false, '#000000', { fontSize: 28 })
    const small = primitiveLabelColor('#1877F2', false, '#000000', { fontSize: 16 })
    expect(large).not.toBe(small)
    expect(contrastRatio(large, '#1877F2')).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(small, '#1877F2')).toBeGreaterThanOrEqual(4.5)
  })

  it('supports rgb/rgba fills and composites translucent fills over paper', () => {
    const rgb = primitiveLabelColor('rgb(24, 119, 242)', false, '#000000', { fontSize: 28 })
    const translucent = primitiveLabelColor('rgba(24, 119, 242, 0.35)', false, '#000000', { fontSize: 16 })
    expect(rgb).toMatch(/^#[0-9a-f]{6}$/i)
    expect(translucent).toMatch(/^#[0-9a-f]{6}$/i)
    expect(contrastRatio(translucent, '#adcdf8')).toBeGreaterThanOrEqual(4.5)
  })

  it('uses an outline directly only when it clears the paper contrast bar', () => {
    expect(
      primitiveLabelColor('none', true, '#1877F2', { fontSize: 28 })
    ).toBe('#1877f2')

    const smallBlue = primitiveLabelColor('none', true, '#1877F2', { fontSize: 16 })
    const pale = primitiveLabelColor('none', true, '#F2F2F2', { fontSize: 16 })
    expect(smallBlue).not.toBe('#1877f2')
    expect(contrastRatio(smallBlue, CANVAS_PAPER)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(pale, CANVAS_PAPER)).toBeGreaterThanOrEqual(4.5)
  })

  it('falls back to neutral ink when an unfilled shape has no usable stroke', () => {
    expect(primitiveLabelColor('none', true, 'none', { fontSize: 28 })).toBe('rgba(0,0,0,0.85)')
    expect(primitiveLabelColor('transparent', false, undefined, { fontSize: 28 })).toBe('rgba(0,0,0,0.85)')
  })
})
