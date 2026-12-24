import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CANVAS_CARD_SHADOW,
  CANVAS_CARD_SHADOW_EDITING,
  canvasCardShadow,
  canvasNoteElevationShadow,
} from './canvasElevationShadow.js'

const TOKENS_CSS = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8')

function cssToken(name) {
  const match = TOKENS_CSS.match(new RegExp(`${name}:\\s*([^;]+);`))
  return match ? match[1].replace(/\s+/g, ' ').trim() : null
}

describe('canvas card shadow', () => {
  it.each([
    ['resting', CANVAS_CARD_SHADOW],
    ['editing', CANVAS_CARD_SHADOW_EDITING],
  ])('%s shadow shows no blur above the top edge', (_, spec) => {
    expect(spec.offsetY - spec.spread).toBeGreaterThanOrEqual(spec.blur)
  })

  it('is a single drop shadow', () => {
    expect(canvasCardShadow('#F4F3EE')).toBe(
      '0 12px 24px -12px rgba(59, 73, 79, 0.22)',
    )
    expect(canvasNoteElevationShadow('#F4F3EE')).toBe(canvasCardShadow('#F4F3EE'))
  })

  it('falls back to neutral black for missing or non-hex colors', () => {
    expect(canvasCardShadow()).toBe(canvasCardShadow('#000000'))
    expect(canvasCardShadow('yellow')).toBe(canvasCardShadow('#000000'))
  })

  it('CSS tokens match the JS shadow', () => {
    expect(cssToken('--shadow-canvas-note')).toBe(canvasCardShadow())
    expect(cssToken('--nce-canvas-shape-shadow-editing')).toBe(
      canvasCardShadow(null, CANVAS_CARD_SHADOW_EDITING),
    )
  })
})
